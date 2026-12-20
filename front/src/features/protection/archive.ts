import { recoverOffice } from "@/features/office/api";

import { openKeys, protectKeys } from "./crypto";
import type { ProtectionProfile } from "./profile";

const MAX_ARCHIVE = 100 * 1024 ** 2;
const MAX_FILES = 20;
const MEMBER = /^(document-(?!000)[0-9]{3})\.(docx|xlsx|yaml)$/;
const INVALID = "Комплект повреждён или содержит неподдерживаемые файлы.";

type Pair = {
    document: Uint8Array<ArrayBuffer>;
    keys: Uint8Array<ArrayBuffer>;
    extension: "docx" | "xlsx";
};

async function readPair(blob: Blob): Promise<Pair> {
    if (!blob.size || blob.size > MAX_ARCHIVE) throw new Error(INVALID);
    const { default: JSZip } = await import("jszip");
    const archive = await JSZip.loadAsync(await blob.arrayBuffer());
    const files = Object.values(archive.files);
    if (files.length !== 2 || files.some((file) => file.dir || !MEMBER.test(file.name)))
        throw new Error(INVALID);
    const doc = files.find((file) => /\.(docx|xlsx)$/.test(file.name));
    const keys = files.find((file) => file.name.endsWith(".yaml"));
    if (!doc || !keys || !doc.name.startsWith("document-001.") || keys.name !== "document-001.yaml")
        throw new Error(INVALID);
    const [document, capsule] = await Promise.all([
        doc.async("uint8array"),
        keys.async("uint8array"),
    ]);
    if (!document.length || !capsule.length || document.length + capsule.length > MAX_ARCHIVE)
        throw new Error(INVALID);
    return {
        document: new Uint8Array(document),
        keys: new Uint8Array(capsule),
        extension: doc.name.endsWith(".xlsx") ? "xlsx" : "docx",
    };
}

/** Package current, already bound pairs; passwords never leave the browser. */
export async function makePairsArchive(
    pairs: Blob[],
    password: string | null,
    minimum = 8,
    signal?: AbortSignal,
    encryptArchive = password !== null,
) {
    if (!pairs.length || pairs.length > MAX_FILES)
        throw new Error("Выберите от 1 до 20 документов.");
    if (password !== null && Array.from(password).length < minimum)
        throw new Error("Пароль слишком короткий.");
    const { ZipWriter, BlobWriter, BlobReader, Uint8ArrayReader } = await import("@zip.js/zip.js");
    const writer = new ZipWriter(new BlobWriter("application/zip"), {
        ...(password !== null && encryptArchive
            ? { password, encryptionStrength: 3 as const }
            : {}),
        level: 0,
        useWebWorkers: false,
    });
    let total = 0;
    try {
        for (const [index, raw] of pairs.entries()) {
            signal?.throwIfAborted();
            const pair = await readPair(raw);
            const keys =
                password === null
                    ? new Blob([pair.keys], { type: "application/yaml" })
                    : await protectKeys(new Blob([pair.keys]), password, minimum);
            total += pair.document.length + keys.size;
            if (total > MAX_ARCHIVE) throw new Error("Размер комплекта превышает 100 МиБ.");
            const name = `document-${String(index + 1).padStart(3, "0")}`;
            await writer.add(`${name}.${pair.extension}`, new Uint8ArrayReader(pair.document));
            await writer.add(`${name}.yaml`, new BlobReader(keys));
        }
        const output = await writer.close();
        signal?.throwIfAborted();
        if (output.size > MAX_ARCHIVE) throw new Error("Размер комплекта превышает 100 МиБ.");
        return output;
    } catch (error) {
        await writer.close().catch(() => {});
        throw error;
    }
}

/** Recover every numbered pair before constructing any downloadable ZIP. */
export async function recoverPairsArchive(
    archiveFile: File,
    askPassword: () => Promise<string>,
    signal?: AbortSignal,
    progress?: (done: number, total: number) => void,
    protection: ProtectionProfile = "basic",
    onJob?: (id: string | null) => void,
) {
    if (!archiveFile.size || archiveFile.size > MAX_ARCHIVE)
        throw new Error("Размер комплекта превышает 100 МиБ.");
    const { ZipReader, BlobReader } = await import("@zip.js/zip.js");
    const reader = new ZipReader(new BlobReader(archiveFile), { useWebWorkers: false });
    try {
        const entries = await reader.getEntries();
        if (!entries.length || entries.length > MAX_FILES * 2 || entries.length % 2)
            throw new Error(INVALID);
        const files = new Map<string, (typeof entries)[number]>();
        let declared = 0;
        for (const entry of entries) {
            if (
                entry.directory ||
                !MEMBER.test(entry.filename) ||
                files.has(entry.filename) ||
                !Number.isSafeInteger(entry.uncompressedSize) ||
                entry.uncompressedSize < 0
            )
                throw new Error(INVALID);
            if (entry.encrypted && entry.extraFieldAES?.strength !== 3) throw new Error(INVALID);
            declared += entry.uncompressedSize;
            if (declared > MAX_ARCHIVE) throw new Error(INVALID);
            files.set(entry.filename, entry);
        }
        const encrypted = entries.some((entry) => entry.encrypted);
        if (encrypted && entries.some((entry) => !entry.encrypted)) throw new Error(INVALID);
        const labels = new Map<string, { doc?: string; keys?: string }>();
        for (const name of files.keys()) {
            const match = MEMBER.exec(name);
            const label = match?.[1];
            const extension = match?.[2];
            if (!label || !extension) throw new Error(INVALID);
            const pair = labels.get(label) ?? {};
            if (extension === "yaml") {
                if (pair.keys) throw new Error(INVALID);
                pair.keys = name;
            } else {
                if (pair.doc) throw new Error(INVALID);
                pair.doc = name;
            }
            labels.set(label, pair);
        }
        if ([...labels.values()].some((pair) => !pair.doc || !pair.keys)) throw new Error(INVALID);
        let remembered = encrypted ? await askPassword() : undefined;
        async function read(name: string) {
            signal?.throwIfAborted();
            const entry = files.get(name);
            if (!entry || entry.directory) throw new Error(INVALID);
            const output = new Uint8Array(entry.uncompressedSize);
            let offset = 0;
            await entry.getData(
                new WritableStream<Uint8Array>({
                    write(chunk) {
                        if (offset + chunk.length > output.length) throw new Error(INVALID);
                        output.set(chunk, offset);
                        offset += chunk.length;
                    },
                }),
                {
                    ...(remembered && entry.encrypted ? { password: remembered } : {}),
                    checkSignature: true,
                },
            );
            if (offset !== output.length) throw new Error(INVALID);
            return output;
        }
        const { default: JSZip } = await import("jszip");
        const restored = new JSZip();
        let total = 0;
        let completed = 0;
        for (const [label, pair] of [...labels.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            signal?.throwIfAborted();
            if (!pair.doc || !pair.keys) throw new Error(INVALID);
            const document = await read(pair.doc);
            const keyBytes = await read(pair.keys);
            const keyFile = new File([keyBytes], pair.keys, { type: "application/yaml" });
            let keys: File;
            try {
                keys = await openKeys(keyFile, async () => {
                    remembered ??= await askPassword();
                    return remembered;
                });
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") throw error;
                remembered = await askPassword();
                keys = await openKeys(keyFile, async () => remembered ?? "");
            }
            if (
                protection === "strict" &&
                !window.confirm(
                    "Для восстановления следующей пары будет использован одноразовый обработчик. Продолжить?",
                )
            )
                throw new DOMException("Отменено", "AbortError");
            const result = await recoverOffice(
                new File([document], pair.doc),
                await keys.text(),
                signal,
                protection,
                onJob,
            );
            signal?.throwIfAborted();
            total += result.blob.size;
            if (total > MAX_ARCHIVE)
                throw new Error("Размер восстановленных файлов превышает 100 МиБ.");
            const extension = result.name.split(".").at(-1);
            if (!extension || !["docx", "rtf", "xlsx", "xlsm"].includes(extension))
                throw new Error(INVALID);
            restored.file(
                `original-${label.slice(-3)}.${extension}`,
                await result.blob.arrayBuffer(),
            );
            completed += 1;
            progress?.(completed, labels.size);
        }
        const blob = await restored.generateAsync({ type: "blob", compression: "STORE" });
        signal?.throwIfAborted();
        return blob;
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        throw new Error(
            "Не удалось восстановить комплект. Проверьте пароль и все пары документов и ключей.",
        );
    } finally {
        await reader.close();
    }
}
