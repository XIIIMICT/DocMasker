import { protectKeys } from "./crypto";

export const batchMember = /^(document-(?!000)[0-9]{3})\.(docx|xlsx|yaml)$/;

export async function protectArchive(
    blob: Blob,
    password: string,
    encryptZip: boolean,
    batch = false,
) {
    const { default: JSZip } = await import("jszip");
    const source = await JSZip.loadAsync(await blob.arrayBuffer());
    const files = Object.values(source.files).filter((f) => !f.dir);
    if (batch) {
        if (!files.length || files.length > 40 || files.length % 2)
            throw new Error("Недопустимое число файлов в пакете.");
        const pairs = new Map<string, Set<string>>();
        for (const file of files) {
            const [, label, extension] = batchMember.exec(file.name) ?? [];
            if (!label || !extension) throw new Error("Недопустимый файл в пакете.");
            const type = extension === "yaml" ? "key" : "document";
            const pair = pairs.get(label) ?? new Set<string>();
            if (pair.has(type)) throw new Error("Пакет содержит неоднозначную пару.");
            pair.add(type);
            pairs.set(label, pair);
        }
        if ([...pairs.values()].some((pair) => pair.size !== 2))
            throw new Error("В пакете есть неполная пара.");
        const { ZipWriter, BlobWriter, BlobReader, Uint8ArrayReader } =
            await import("@zip.js/zip.js");
        const writer = new ZipWriter(new BlobWriter("application/zip"), {
            ...(encryptZip ? { password, encryptionStrength: 3 as const } : {}),
            level: 0,
            useWebWorkers: false,
        });
        for (const file of files) {
            const data = new Uint8Array(await file.async("uint8array"));
            const reader = file.name.endsWith(".yaml")
                ? new BlobReader(await protectKeys(new Blob([data]), password))
                : new Uint8ArrayReader(data);
            await writer.add(file.name, reader);
        }
        return writer.close();
    }
    const keys = files.filter((f) => /\.ya?ml$/i.test(f.name));
    const docs = files.filter((f) => /\.(docx|xlsx|pdf|txt)$/i.test(f.name));
    if (keys.length !== 1 || docs.length !== 1) throw new Error("Нужны документ и один YAML.");
    const doc = docs[0]!;
    const content = await doc.async("uint8array");
    const yaml = await protectKeys(
        new Blob([new Uint8Array(await keys[0]!.async("uint8array"))]),
        password,
    );
    const name = "masked." + doc.name.split(".").pop()!.toLowerCase();
    if (!encryptZip) {
        const archive = new JSZip();
        archive.file(name, content);
        archive.file("keys.yaml", await yaml.arrayBuffer());
        return archive.generateAsync({ type: "blob" });
    }
    const { ZipWriter, BlobWriter, BlobReader, Uint8ArrayReader } = await import("@zip.js/zip.js");
    const writer = new ZipWriter(new BlobWriter("application/zip"), {
        password,
        encryptionStrength: 3,
        level: 0,
        useWebWorkers: false,
    });
    await writer.add(name, new Uint8ArrayReader(content));
    await writer.add("keys.yaml", new BlobReader(yaml));
    return writer.close();
}

export async function readEncrypted(
    blob: Blob,
    members: { name: string; size: number }[],
    password: string,
) {
    const { ZipReader, BlobReader } = await import("@zip.js/zip.js");
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    const result = new Map<string, Uint8Array>();
    try {
        for await (const entry of reader.getEntriesGenerator()) {
            const member = members.find((m) => m.name === entry.filename);
            if (
                !member ||
                result.has(entry.filename) ||
                entry.directory ||
                !entry.encrypted ||
                entry.extraFieldAES?.strength !== 3 ||
                entry.uncompressedSize !== member.size ||
                entry.compressionMethod !== 0
            )
                throw new Error();
            const data = new Uint8Array(member.size);
            let offset = 0;
            await entry.getData(
                new WritableStream<Uint8Array>({
                    write(chunk) {
                        if (offset + chunk.length > data.length) throw new Error();
                        data.set(chunk, offset);
                        offset += chunk.length;
                    },
                }),
                { password, checkSignature: true },
            );
            if (offset !== member.size) throw new Error();
            result.set(member.name, data);
        }
        if (result.size !== members.length) throw new Error();
        return result;
    } catch {
        throw new Error("Неверный пароль или ZIP-комплект повреждён.");
    } finally {
        await reader.close();
    }
}
