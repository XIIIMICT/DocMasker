import { afterEach, describe, expect, it, mock } from "bun:test";

import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js";
import JSZip from "jszip";

import { makePairsArchive, recoverPairsArchive } from "./archive";
import { openKeys } from "./crypto";

const originalFetch = globalThis.fetch;
const job = "12345678-1234-4234-8234-123456789abc";

async function pair(document = "synthetic-document") {
    const zip = new JSZip();
    zip.file("document-001.docx", document);
    zip.file("document-001.yaml", "synthetic-keys");
    return zip.generateAsync({ type: "blob", compression: "STORE" });
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("protected pair archives", () => {
    it("keeps enhanced documents readable while protecting the keys", async () => {
        const archive = await makePairsArchive(
            [await pair()],
            "synthetic-password",
            8,
            undefined,
            false,
        );
        const reader = new ZipReader(new BlobReader(archive), { useWebWorkers: false });
        try {
            const entries = await reader.getEntries();
            expect(entries).toHaveLength(2);
            expect(entries.every((entry) => !entry.encrypted)).toBe(true);
            const document = entries.find((entry) => entry.filename.endsWith(".docx"));
            const keys = entries.find((entry) => entry.filename.endsWith(".yaml"));
            if (!document || document.directory || !keys || keys.directory)
                throw new Error("Missing pair");
            expect(await document.getData(new TextWriter())).toBe("synthetic-document");
            const encrypted = await keys.getData(new TextWriter());
            expect(encrypted).not.toContain("synthetic-keys");
            expect(
                await (
                    await openKeys(
                        new File([encrypted], "keys.yaml"),
                        async () => "synthetic-password",
                    )
                ).text(),
            ).toBe("synthetic-keys");
        } finally {
            await reader.close();
        }
    });

    it("requires a password for every strict ZIP member", async () => {
        const archive = await makePairsArchive(
            [await pair()],
            "synthetic-password",
            12,
            undefined,
            true,
        );
        const reader = new ZipReader(new BlobReader(archive), { useWebWorkers: false });
        try {
            const entries = await reader.getEntries();
            expect(entries.every((entry) => entry.encrypted)).toBe(true);
            const document = entries.find((entry) => entry.filename.endsWith(".docx"));
            if (!document || document.directory) throw new Error("Missing document");
            await expect(
                document.getData(new TextWriter(), { password: "wrong-password" }),
            ).rejects.toThrow();
            expect(
                await document.getData(new TextWriter(), { password: "synthetic-password" }),
            ).toBe("synthetic-document");
        } finally {
            await reader.close();
        }
    });

    it("does not return a partial originals ZIP if a later pair fails", async () => {
        const archive = await makePairsArchive([await pair("one"), await pair("two")], null);
        let submissions = 0;
        globalThis.fetch = mock(async (url: RequestInfo | URL) => {
            const path = String(url);
            if (path === "/api/office/recover") {
                submissions += 1;
                if (submissions === 2)
                    return Response.json(
                        { code: "invalid_keys", detail: "Ошибка." },
                        { status: 422 },
                    );
                return Response.json({ job_id: job }, { status: 202 });
            }
            if (path === `/api/jobs/${job}`)
                return Response.json({ status: "succeeded", progress: 100 });
            return new Response("first-original", {
                headers: { "Content-Disposition": 'attachment; filename="original.docx"' },
            });
        }) as unknown as typeof fetch;
        await expect(
            recoverPairsArchive(new File([archive], "pairs.zip"), async () => "unused"),
        ).rejects.toThrow("Не удалось восстановить комплект.");
        expect(submissions).toBe(2);
    });
});
