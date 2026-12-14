import { expect, test } from "bun:test";

import JSZip from "jszip";

import { admitRecoveryFiles } from "../masking/recovery-upload";
import { protectArchive } from "./archive";
import { protectKeys, openKeys, generatePassword } from "./crypto";

const password = "Тестовый 2026!";
const yaml = "Организации:\n  - Учебная организация\n";
const keys = new File([yaml], "keys.yaml");
const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0]);
test("encrypted YAML authenticates all bytes and rejects noncanonical cost before asking", async () => {
    const blob = await protectKeys(keys, password);
    const file = new File([blob], "key.yaml");
    expect(await file.text()).not.toContain("Учебная");
    expect(await (await openKeys(file, async () => password)).text()).toBe(yaml);
    await expect(openKeys(file, async () => "wrong")).rejects.toThrow("пароль");
    const envelope = JSON.parse(await file.text());
    envelope.memoryKiB = 2 ** 31;
    let asked = false;
    await expect(
        openKeys(new File([JSON.stringify(envelope)], "bad.yaml"), async () => {
            asked = true;
            return password;
        }),
    ).rejects.toThrow();
    expect(asked).toBe(false);
    expect(generatePassword()).toHaveLength(24);
});
test("batch protection refuses keys or documents without their exact numbered counterpart", async () => {
    const archive = new JSZip().file("document-001.docx", bytes).file("document-002.yaml", yaml);
    const blob = new Blob([await archive.generateAsync({ type: "arraybuffer" })]);
    await expect(protectArchive(blob, password, false, true)).rejects.toThrow("неполная пара");
});

for (const encrypted of [true, false]) {
    test("protected batch opens both indexed pairs with one password " + encrypted, async () => {
        const input = new JSZip();
        for (const [index, kind] of ["docx", "xlsm"].entries()) {
            const name = `document-00${index + 1}`;
            input.file(name + (kind === "xlsm" ? ".xlsx" : ".docx"), bytes);
            input.file(
                name + ".yaml",
                JSON.stringify({
                    header: {
                        format: "kashtanka-original-recovery",
                        version: 2,
                        kind,
                        cipher: "aes-256-gcm",
                        kdf: "hkdf-sha256-office",
                        result_sha256: "a".repeat(64),
                    },
                    ciphertext: "fixture",
                    share: "fixture",
                }),
            );
        }
        const protectedBatch = new File(
            [
                await protectArchive(
                    new Blob([await input.generateAsync({ type: "arraybuffer" })]),
                    password,
                    encrypted,
                    true,
                ),
            ],
            "office-batch.zip",
        );
        let prompts = 0;
        const admitted = await admitRecoveryFiles([protectedBatch], async () => {
            prompts++;
            return password;
        });
        expect(admitted.kind).toBe("batch");
        expect(prompts).toBe(1);
        await expect(admitRecoveryFiles([protectedBatch], async () => "wrong")).rejects.toThrow();
    });
    test(
        "protected archive requires one password and preserves the exact pair " + encrypted,
        async () => {
            const input = new JSZip();
            input.file("sample.docx", bytes);
            input.file("keys.yaml", yaml);
            const blob = await protectArchive(
                new Blob([await input.generateAsync({ type: "arraybuffer" })]),
                password,
                encrypted,
            );
            const zip = new File([blob], "bundle.zip");
            let count = 0;
            const result = await admitRecoveryFiles([zip], async () => {
                count++;
                return password;
            });
            expect(count).toBe(1);
            expect(result.kind).toBe("complete");
            if (result.kind === "complete") {
                expect(result.archive).toBeNull();
                expect(result.keys).toBe(yaml);
                expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(bytes);
            }
            await expect(admitRecoveryFiles([zip], async () => "wrong")).rejects.toThrow();
        },
    );
}

for (const extension of ["pdf", "xlsx", "txt"]) {
    test("password protected archive is unpacked before routing " + extension, async () => {
        const zip = new JSZip();
        const data =
            extension === "pdf"
                ? new TextEncoder().encode("%PDF-synthetic")
                : extension === "txt"
                  ? new TextEncoder().encode("synthetic")
                  : bytes;
        const map =
            extension === "pdf"
                ? JSON.stringify({
                      format: "kashtanka-pdf-pixel-patches",
                      version: 1,
                      masked_sha256: "a".repeat(64),
                      pages: [],
                      patches: [],
                  })
                : yaml;
        zip.file("masked." + extension, data);
        zip.file("keys.yaml", map);
        const archive = await protectArchive(
            new Blob([await zip.generateAsync({ type: "arraybuffer" })]),
            password,
            false,
        );
        const result = await admitRecoveryFiles(
            [new File([archive], "pair.zip")],
            async () => password,
        );
        expect(result.kind).toBe("complete");
        if (result.kind === "complete") {
            expect(result.keys).toBe(map);
            expect(result.archive).toBeNull();
            expect(result.format).toBe(
                extension === "pdf" ? "pdf" : extension === "txt" ? "text" : "office",
            );
            expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(data);
        }
    });
}
