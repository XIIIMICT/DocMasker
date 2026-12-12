import JSZip from "jszip";

import { validateKeysYaml } from "@/shared/api/mask";

export const RECOVERY_LIMITS = {
    archive: 128 * 1024 ** 2,
    expanded: 145 * 1024 ** 2,
    entries: 8,
    office: 25 * 1024 ** 2,
    officeKeys: 1024 ** 2,
    pdf: 128 * 1024 ** 2,
    pdfKeys: 16 * 1024 ** 2,
    originalKeys: 40 * 1024 ** 2,
} as const;
export type RecoveryFormat = "office" | "pdf" | "text";
export type RecoveryKeys = {
    keys: string;
    keysFile: File;
    keysFormat: "office" | "pdf" | "original";
};
export type RecoveryDocument = { file: File; format: RecoveryFormat };
export type RecoveryAdmission =
    | ({ kind: "complete"; archive: File | null } & RecoveryDocument & RecoveryKeys)
    | ({ kind: "document" } & RecoveryDocument)
    | ({ kind: "keys" } & RecoveryKeys);

const invalidArchive = () =>
    new Error("ZIP-комплект повреждён или имеет неподдерживаемую структуру.");
const missing = () => new Error("Выберите один документ и его YAML вместе либо один ZIP-комплект.");
const unsafeArchive = () =>
    new Error("ZIP-комплект содержит небезопасные пути, лишние или неоднозначные файлы.");

function documentFormat(name: string): RecoveryFormat | null {
    if (/\.(docx|xlsx)$/i.test(name)) return "office";
    if (/\.pdf$/i.test(name)) return "pdf";
    if (/\.txt$/i.test(name)) return "text";
    return null;
}

/** Inspect only the bounded envelope; the PDF server owns pixel-patch validation. */
export function recoveryKeysFormat(keys: string): "office" | "pdf" | "original" {
    try {
        const value = JSON.parse(keys);
        if (value?.header?.format === "kashtanka-original-recovery") {
            if (
                value.header.version !== 1 ||
                value.header.cipher !== "aes-256-gcm" ||
                !["docx", "xlsx", "rtf", "xlsm", "pdf"].includes(value.header.kind) ||
                !/^[a-f0-9]{64}$/.test(value.header.result_sha256) ||
                typeof value.ciphertext !== "string"
            )
                throw new Error("Неподдерживаемые ключи точного оригинала.");
            return "original";
        }
        if (value?.format === "kashtanka-pdf-pixel-patches") {
            if (
                value.version !== 1 ||
                !/^[a-f0-9]{64}$/.test(value.masked_sha256) ||
                !Array.isArray(value.pages) ||
                !Array.isArray(value.patches)
            ) {
                throw new Error("Неподдерживаемые пиксельные ключи PDF.");
            }
            return "pdf";
        }
    } catch (error) {
        if (
            error instanceof Error &&
            (error.message === "Неподдерживаемые пиксельные ключи PDF." ||
                error.message === "Неподдерживаемые ключи точного оригинала.")
        )
            throw error;
    }
    const error = validateKeysYaml(keys);
    if (error) throw new Error(error);
    return "office";
}

async function readKeys(file: File): Promise<RecoveryKeys> {
    if (!file.size || file.size > RECOVERY_LIMITS.originalKeys) {
        throw new Error("YAML пуст или превышает допустимый размер: Office — 1 МиБ, PDF — 16 МиБ.");
    }
    const keys = await file.text().catch(() => {
        throw new Error("Не удалось прочитать YAML.");
    });
    const keysFormat = recoveryKeysFormat(keys);
    if (keysFormat === "pdf" && file.size > RECOVERY_LIMITS.pdfKeys)
        throw new Error("YAML пиксельного PDF больше 16 МиБ.");
    if (keysFormat === "office" && file.size > RECOVERY_LIMITS.officeKeys) {
        throw new Error("YAML для Word, Excel или текста должен быть не больше 1 МиБ.");
    }
    return { keys, keysFile: file, keysFormat };
}

async function readDocument(file: File): Promise<RecoveryDocument> {
    const format = documentFormat(file.name);
    if (!format) throw missing();
    const limit = format === "pdf" ? RECOVERY_LIMITS.pdf : RECOVERY_LIMITS.office;
    if (!file.size || file.size > limit)
        throw new Error(
            "Документ пуст или превышает допустимый размер: Office — 25 МиБ, PDF — 128 МиБ.",
        );
    const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (format === "pdf" && new TextDecoder().decode(header) !== "%PDF-")
        throw new Error("Не удалось прочитать формат PDF.");
    if (
        format === "office" &&
        (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 3 || header[3] !== 4)
    ) {
        throw new Error(
            "Выбранный файл не является документом Word или Excel в формате Office Open XML.",
        );
    }
    return { file, format };
}

export function matchRecoveryPair(document: RecoveryDocument, keys: RecoveryKeys): void {
    if (keys.keysFormat === "original") {
        if (document.format === "text" || document.file.size > RECOVERY_LIMITS.office)
            throw new Error("Ключ точного оригинала требует соответствующий документ до 25 МиБ.");
        return;
    }
    if ((document.format === "pdf") !== (keys.keysFormat === "pdf")) {
        throw new Error(
            "Для этого PDF нужны совместимые пиксельные ключи; ключи Word/Excel не восстанавливают исходный скан.",
        );
    }
}

type Member = { name: string; size: number; crc: number };

/** Bound untrusted metadata before JSZip normalizes paths or inflates any member. */
function inspectDirectory(bytes: Uint8Array): Member[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
        if (
            view.getUint32(at, true) === 0x06054b50 &&
            at + 22 + view.getUint16(at + 20, true) === bytes.length
        ) {
            end = at;
            break;
        }
    }
    if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true))
        throw invalidArchive();
    const count = view.getUint16(end + 10, true);
    const size = view.getUint32(end + 12, true);
    const start = view.getUint32(end + 16, true);
    if (
        !count ||
        count > RECOVERY_LIMITS.entries ||
        count !== view.getUint16(end + 8, true) ||
        start + size !== end
    )
        throw invalidArchive();
    const result: Member[] = [];
    const names = new Set<string>();
    const ranges: [number, number][] = [];
    let at = start;
    let expanded = 0;
    for (let index = 0; index < count; index++) {
        if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) throw invalidArchive();
        const flags = view.getUint16(at + 8, true);
        const method = view.getUint16(at + 10, true);
        const crc = view.getUint32(at + 16, true);
        const compressed = view.getUint32(at + 20, true);
        const length = view.getUint32(at + 24, true);
        const nameLength = view.getUint16(at + 28, true);
        const next =
            at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
        const local = view.getUint32(at + 42, true);
        const unixType = (view.getUint32(at + 38, true) >>> 16) & 0xf000;
        if (
            next > end ||
            flags & 1 ||
            ![0, 8].includes(method) ||
            view.getUint16(at + 34, true) ||
            unixType === 0xa000 ||
            !length ||
            length > RECOVERY_LIMITS.pdf ||
            compressed > RECOVERY_LIMITS.archive
        )
            throw invalidArchive();
        const rawName = bytes.subarray(at + 46, at + 46 + nameLength);
        const name = new TextDecoder("utf-8", { fatal: true }).decode(rawName);
        if (
            !name ||
            /[\\/:]/.test(name) ||
            [...name].some((character) => character.charCodeAt(0) < 32) ||
            name === "." ||
            name === ".." ||
            names.has(name.toLowerCase())
        )
            throw unsafeArchive();
        names.add(name.toLowerCase());
        if (!documentFormat(name) && !/\.ya?ml$/i.test(name) && name !== "manifest.json")
            throw unsafeArchive();
        if (name === "manifest.json" && length > RECOVERY_LIMITS.officeKeys) throw invalidArchive();
        if (/\.ya?ml$/i.test(name) && length > RECOVERY_LIMITS.originalKeys) throw invalidArchive();
        expanded += length;
        if (
            expanded > RECOVERY_LIMITS.expanded ||
            local + 30 > start ||
            view.getUint32(local, true) !== 0x04034b50
        )
            throw invalidArchive();
        const localNameLength = view.getUint16(local + 26, true);
        const payload = local + 30 + localNameLength + view.getUint16(local + 28, true);
        if (
            localNameLength !== nameLength ||
            payload + compressed > start ||
            view.getUint16(local + 6, true) !== flags ||
            view.getUint16(local + 8, true) !== method ||
            rawName.some((value, i) => value !== bytes[local + 30 + i])
        )
            throw invalidArchive();
        if (ranges.some(([from, to]) => local < to && from < payload + compressed))
            throw invalidArchive();
        ranges.push([local, payload + compressed]);
        result.push({ name, size: length, crc });
        at = next;
    }
    if (at !== end) throw invalidArchive();
    return result;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});

/** Stop a dishonest compressed stream before it can exceed its declared bound. */
async function boundedMember(entry: JSZip.JSZipObject, member: Member): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        let length = 0;
        let crc = 0xffffffff;
        let failed = false;
        // JSZip 3.10.2 implements this stream API but omits it from JSZipObject declarations.
        const stream = (
            entry as JSZip.JSZipObject & {
                internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
            }
        ).internalStream("uint8array");
        stream
            .on("data", (chunk: Uint8Array) => {
                if (failed) return;
                length += chunk.length;
                if (length > member.size) {
                    failed = true;
                    stream.pause();
                    reject(invalidArchive());
                    return;
                }
                for (const byte of chunk) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
                chunks.push(chunk);
            })
            .on("error", () => {
                failed = true;
                reject(invalidArchive());
            })
            .on("end", () => {
                if (failed) return;
                if (length !== member.size || (crc ^ 0xffffffff) >>> 0 !== member.crc) {
                    reject(invalidArchive());
                    return;
                }
                const bytes = new Uint8Array(length);
                let at = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, at);
                    at += chunk.length;
                }
                resolve(bytes);
            })
            .resume();
    });
}

async function readArchive(archive: File): Promise<RecoveryAdmission> {
    if (!archive.size || archive.size > RECOVERY_LIMITS.archive)
        throw new Error("ZIP-комплект пуст или больше 128 МиБ.");
    try {
        const bytes = new Uint8Array(await archive.arrayBuffer());
        const members = inspectDirectory(bytes);
        const documents = members.filter((member) => documentFormat(member.name));
        const keys = members.filter((member) => /\.ya?ml$/i.test(member.name));
        if (documents.length !== 1 || keys.length !== 1) throw unsafeArchive();
        const zip = await JSZip.loadAsync(bytes);
        if (Object.keys(zip.files).length !== members.length) throw unsafeArchive();
        const extracted = new Map<string, Uint8Array>();
        for (const member of members) {
            const entry = zip.file(member.name);
            if (
                !entry ||
                entry.dir ||
                (entry.unsafeOriginalName && entry.unsafeOriginalName !== member.name)
            )
                throw unsafeArchive();
            extracted.set(member.name, await boundedMember(entry, member));
        }
        const document = documents[0]!;
        const key = keys[0]!;
        const admitted = await admitRecoveryFiles([
            new File([extracted.get(document.name)! as Uint8Array<ArrayBuffer>], document.name),
            new File([extracted.get(key.name)! as Uint8Array<ArrayBuffer>], key.name),
        ]);
        if (admitted.kind !== "complete") throw missing();
        return { ...admitted, archive };
    } catch (error) {
        if (
            error instanceof Error &&
            /^(ZIP-комплект|Выберите|Для этого PDF|YAML|Документ|Выбранный файл|Не удалось|Файл ключей|Ключи|Неподдерживаемые)/.test(
                error.message,
            )
        )
            throw error;
        throw invalidArchive();
    }
}

/** One admission path for picker and pane-wide drop; never infer identity from names. */
export async function admitRecoveryFiles(files: File[]): Promise<RecoveryAdmission> {
    if (files.length === 1 && /\.zip$/i.test(files[0]!.name)) return readArchive(files[0]!);
    if (
        !files.length ||
        files.length > 2 ||
        files.some((file) => !documentFormat(file.name) && !/\.ya?ml$/i.test(file.name))
    )
        throw missing();
    const documents = files.filter((file) => documentFormat(file.name));
    const keys = files.filter((file) => /\.ya?ml$/i.test(file.name));
    if (documents.length > 1 || keys.length > 1) throw missing();
    const document = documents.length ? await readDocument(documents[0]!) : null;
    const key = keys.length ? await readKeys(keys[0]!) : null;
    if (document && key) {
        matchRecoveryPair(document, key);
        return { kind: "complete", ...document, ...key, archive: null };
    }
    if (document) return { kind: "document", ...document };
    if (key) return { kind: "keys", ...key };
    throw missing();
}
