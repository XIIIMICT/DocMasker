import { expect, test } from "bun:test";

import JSZip from "jszip";

import { admitRecoveryFiles, RECOVERY_LIMITS, recoveryKeysFormat } from "../recovery-upload";

const yaml = "Организации:\n  - Учебная организация\n";
const pdfKeys = JSON.stringify({
    format: "kashtanka-pdf-pixel-patches",
    version: 1,
    masked_sha256: "a".repeat(64),
    pages: [],
    patches: [],
});
const office = (name = "different.docx") => new File([new Uint8Array([0x50, 0x4b, 3, 4, 0])], name);
const keys = (value = yaml, name = "unrelated.yaml") => new File([value], name);

async function archive(
    entries: Record<string, string | Uint8Array | undefined>,
    compression: "STORE" | "DEFLATE" = "DEFLATE",
) {
    const zip = new JSZip();
    for (const [name, value] of Object.entries(entries))
        if (value !== undefined) zip.file(name, value);
    return new File(
        [
            (await zip.generateAsync({ type: "uint8array", compression })).slice()
                .buffer as ArrayBuffer,
        ],
        "synthetic.zip",
    );
}
const docBytes = new Uint8Array([0x50, 0x4b, 3, 4, 0]);

function originalKeys(kind: string) {
    return JSON.stringify({
        header: {
            format: "kashtanka-original-recovery",
            version: 2,
            kind,
            cipher: "aes-256-gcm",
            kdf: "hkdf-sha256-office",
            result_sha256: "a".repeat(64),
        },
        share: "synthetic",
        ciphertext: "synthetic",
    });
}

test("indexed package previews original RTF and XLSM in the common picker", async () => {
    const zip = await archive({
        "document-001.docx": docBytes,
        "document-001.yaml": originalKeys("rtf"),
        "document-002.xlsx": docBytes,
        "document-002.yaml": originalKeys("xlsm"),
    });
    const result = await admitRecoveryFiles([zip]);
    expect(result.kind).toBe("batch");
    if (result.kind === "batch")
        expect(result.documents).toEqual([
            { name: "document-001.docx", kind: "rtf" },
            { name: "document-002.xlsx", kind: "xlsm" },
        ]);
});

test("one damaged package pair identifies the affected member", async () => {
    const zip = await archive({
        "document-001.docx": docBytes,
        "document-001.yaml": originalKeys("docx"),
        "document-002.xlsx": docBytes,
        "document-002.yaml": "damaged",
    });
    await expect(admitRecoveryFiles([zip])).rejects.toThrow("document-002.xlsx");
});

test("an indexed document name alone does not reroute a legacy single pair", async () => {
    const zip = await archive({ "document-001.docx": docBytes, "other.yaml": yaml });
    expect((await admitRecoveryFiles([zip])).kind).toBe("complete");
});

for (const extension of ["docx", "xlsx"]) {
    test(`${extension} pair accepts different basenames and keeps Office files out of outer ZIP routing`, async () => {
        const document = office(`source.${extension}`);
        const admitted = await admitRecoveryFiles([keys(), document]);
        expect(admitted.kind).toBe("complete");
        expect("file" in admitted && admitted.file).toBe(document);
        expect("archive" in admitted && admitted.archive).toBeNull();
        expect("format" in admitted && admitted.format).toBe("office");
    });
    test(`${extension} app download ZIP works without requiring a manifest`, async () => {
        const file = await archive({ [`source.${extension}`]: docBytes, "other.yml": yaml });
        const admitted = await admitRecoveryFiles([file]);
        expect(admitted.kind).toBe("complete");
        expect("archive" in admitted && admitted.archive).toBe(file);
        expect("keys" in admitted && admitted.keys).toBe(yaml);
    });
}

test("PDF discriminates only the supported envelope; Office YAML cannot restore a scan", async () => {
    expect(recoveryKeysFormat(pdfKeys)).toBe("pdf");
    const pdf = new File(["%PDF-1.7\nsynthetic"], "different.pdf");
    const admitted = await admitRecoveryFiles([pdf, keys(pdfKeys)]);
    expect("format" in admitted && admitted.format).toBe("pdf");
    await expect(admitRecoveryFiles([pdf, keys()])).rejects.toThrow("совместимые пиксельные ключи");
    await expect(admitRecoveryFiles([office(), keys(pdfKeys)])).rejects.toThrow(
        "совместимые пиксельные ключи",
    );
    expect(() => recoveryKeysFormat(pdfKeys.replace('"version":1', '"version":2'))).toThrow(
        "Неподдерживаемые",
    );
});

test("PDF outer ZIP preserves original archive for authoritative server dispatch", async () => {
    const zip = await archive({ "source.pdf": "%PDF-1.7\nsynthetic", "pixel.yml": pdfKeys });
    const admitted = await admitRecoveryFiles([zip]);
    expect(admitted.kind).toBe("complete");
    expect("format" in admitted && admitted.format).toBe("pdf");
    expect("archive" in admitted && admitted.archive).toBe(zip);
});

test("single counterpart stages explicitly; pasted text and TXT YAML retain their route", async () => {
    expect((await admitRecoveryFiles([office()])).kind).toBe("document");
    expect((await admitRecoveryFiles([keys()])).kind).toBe("keys");
    const admitted = await admitRecoveryFiles([
        new File(["[ORGANIZATION_1]"], "source.txt"),
        keys(),
    ]);
    expect("format" in admitted && admitted.format).toBe("text");
});

test("ambiguous selection and invalid/empty counterparts fail before replacement", async () => {
    for (const files of [
        [],
        [office(), office("second.xlsx")],
        [keys(), keys(yaml, "second.yml")],
        [office(), keys(), office("third.docx")],
        [new File(["synthetic"], "unsafe.exe")],
        [office(), keys("broken")],
        [new File([], "empty.docx"), keys()],
    ]) {
        await expect(admitRecoveryFiles(files)).rejects.toBeInstanceOf(Error);
    }
});

for (const name of [
    "../source.docx",
    "/source.docx",
    "C:source.docx",
    "folder/source.docx",
    "folder\\source.docx",
]) {
    test(`ZIP rejects unsafe member path ${JSON.stringify(name)}`, async () => {
        await expect(
            admitRecoveryFiles([await archive({ [name]: docBytes, "keys.yaml": yaml })]),
        ).rejects.toThrow("ZIP-комплект");
    });
}

test("ZIP rejects missing, ambiguous and unsupported members and bounded member counts", async () => {
    for (const entries of [
        {},
        { "source.docx": docBytes },
        { "keys.yaml": yaml },
        { "one.docx": docBytes, "two.xlsx": docBytes, "keys.yaml": yaml },
        { "source.docx": docBytes, "one.yaml": yaml, "two.yml": yaml },
        { "source.docx": docBytes, "keys.yaml": yaml, "script.js": "synthetic" },
        Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`file${i}.txt`, "synthetic"])),
    ])
        await expect(admitRecoveryFiles([await archive(entries)])).rejects.toThrow("ZIP-комплект");
});

test("invalid ZIP, encryption, oversized metadata, CRC corruption and dishonest inflation fail boundedly", async () => {
    await expect(admitRecoveryFiles([new File(["not ZIP"], "synthetic.zip")])).rejects.toThrow(
        "ZIP-комплект",
    );
    const original = new Uint8Array(
        await (
            await archive({ "source.docx": docBytes, "keys.yaml": yaml }, "STORE")
        ).arrayBuffer(),
    );
    const central = original.findIndex(
        (byte, i) =>
            byte === 0x50 &&
            original[i + 1] === 0x4b &&
            original[i + 2] === 1 &&
            original[i + 3] === 2,
    );
    for (const mutate of [
        (v: DataView) => v.setUint16(central + 8, 1, true),
        (v: DataView) => v.setUint32(central + 24, RECOVERY_LIMITS.pdf + 1, true),
        (v: DataView) => v.setUint32(central + 16, 0, true),
        (v: DataView) => v.setUint32(central + 24, 1, true),
        (v: DataView) => v.setUint32(central + 42, 0xffffffff, true),
    ]) {
        const bytes = original.slice();
        mutate(new DataView(bytes.buffer));
        await expect(admitRecoveryFiles([new File([bytes], "synthetic.zip")])).rejects.toThrow(
            "ZIP-комплект",
        );
    }
});

test("direct and archive file-size ceilings apply before reading attacker-sized bodies", async () => {
    for (const [name, size] of [
        ["source.docx", RECOVERY_LIMITS.office + 1],
        ["source.pdf", RECOVERY_LIMITS.pdf + 1],
        ["keys.yaml", RECOVERY_LIMITS.pdfKeys + 1],
        ["bundle.zip", RECOVERY_LIMITS.archive + 1],
    ] as const) {
        const file = new File(["synthetic"], name);
        Object.defineProperty(file, "size", { value: size });
        await expect(admitRecoveryFiles([file])).rejects.toBeInstanceOf(Error);
    }
});
