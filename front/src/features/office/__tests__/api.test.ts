import { afterEach, describe, expect, it, mock } from "bun:test";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";

import {
    confirmOffice,
    deleteOffice,
    getOffice,
    isOfficeCapsule,
    officeArtifact,
    officeFeatures,
    recoverOffice,
    saveOffice,
    uploadOffice,
    type OfficeDocument,
} from "../api";

const ORIGINAL_FETCH = globalThis.fetch;
const ID = "12345678-1234-4234-8234-123456789abc";

const snapshot: ProfileSnapshot = {
    attribute_ids: ["person"],
    engine_version: "test-engine",
    format: "docx",
    profile_id: "public",
    profile_version: 1,
    registry_version: 1,
    schema_version: 1,
    snapshot_id: "a".repeat(64),
};

function document(overrides: Partial<OfficeDocument> = {}): OfficeDocument {
    return {
        id: ID,
        kind: "docx",
        state: "ready",
        revision: 1,
        review: { blocks: [], proposals: [] },
        decisions: [],
        error_code: null,
        error_detail: null,
        processing: null,
        processing_profile: "basic",
        profile_snapshot: snapshot,
        ...overrides,
    };
}

function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
});

describe("office API", () => {
    it("sends the file and validated snapshot as multipart and returns the review state", async () => {
        const fetchMock = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
            expect(String(url)).toBe("/api/office/documents");
            expect(init?.method).toBe("POST");
            const body = init?.body as FormData;
            expect(body.get("file")).toBeInstanceOf(File);
            expect(JSON.parse(String(body.get("profile_snapshot")))).toEqual(snapshot);
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            return json(document(), 202);
        });
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const value = await uploadOffice(
            new File(["x"], "sample.docx"),
            snapshot,
            new AbortController().signal,
        );
        expect(value.id).toBe(ID);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reads GET, PATCH, POST, DELETE and artifact routes with the right bodies", async () => {
        const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
        globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
            calls.push({ url: String(url), init });
            if (String(url).endsWith("/artifacts/keys"))
                return new Response("keys", {
                    headers: { "Content-Disposition": 'attachment; filename="keys.yaml"' },
                });
            if (String(url).endsWith("/features"))
                return json({
                    docx: true,
                    rtf: false,
                    xlsx: true,
                    xlsm: true,
                    basic: true,
                    enhanced: false,
                    strict: false,
                });
            if (String(url) === "/api/office/recover")
                return json({ job_id: ID, status_url: `/api/jobs/${ID}` }, 202);
            if (String(url) === `/api/jobs/${ID}`) return json({ status: "succeeded" });
            if (String(url) === `/api/office/recover/${ID}`)
                return new Response("original", {
                    headers: { "Content-Disposition": 'attachment; filename="original.xlsm"' },
                });
            return json(document({ state: "confirmed" }));
        }) as unknown as typeof fetch;

        await getOffice(ID);
        await saveOffice(ID, 3, [{ id: "p1", accepted: true }]);
        await confirmOffice(ID, 3, true);
        await deleteOffice(ID);
        expect(await (await officeArtifact(ID, "keys")).text()).toBe("keys");
        expect(await officeFeatures(new AbortController().signal)).toEqual({
            docx: true,
            rtf: false,
            xlsx: true,
            xlsm: true,
            basic: true,
            enhanced: false,
            strict: false,
        });
        expect(
            await recoverOffice(
                new File(["x"], "result.xlsx"),
                '{"header":{"format":"docmasker-original-recovery"}}',
            ),
        ).toEqual({ blob: expect.any(Blob), name: "original.xlsm" });

        expect(calls.map((call) => call.url)).toEqual([
            `/api/office/documents/${ID}`,
            `/api/office/documents/${ID}`,
            `/api/office/documents/${ID}/confirm`,
            `/api/office/documents/${ID}`,
            `/api/office/documents/${ID}/artifacts/keys`,
            "/api/office/features",
            "/api/office/recover",
            `/api/jobs/${ID}`,
            `/api/office/recover/${ID}`,
        ]);
        expect(calls[1]?.init?.method).toBe("PATCH");
        expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
            revision: 3,
            decisions: [{ id: "p1", accepted: true }],
        });
        expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
            revision: 3,
            allow_no_matches: true,
        });
        expect(calls[3]?.init?.method).toBe("DELETE");
    });

    it("surfaces the Russian backend detail for a failed request", async () => {
        globalThis.fetch = mock(async () =>
            json({ code: "office_conflict", detail: "Документ или решения изменились." }, 409),
        ) as unknown as typeof fetch;
        await expect(saveOffice(ID, 1, [])).rejects.toThrow("Документ или решения изменились.");
    });

    it("rejects an unknown recovery filename instead of guessing an extension", async () => {
        globalThis.fetch = mock(async (url: RequestInfo | URL) => {
            if (String(url) === "/api/office/recover")
                return json({ job_id: ID, status_url: `/api/jobs/${ID}` }, 202);
            if (String(url) === `/api/jobs/${ID}`) return json({ status: "succeeded" });
            return new Response("x");
        }) as unknown as typeof fetch;
        await expect(recoverOffice(new File(["x"], "a.xlsx"), "keys")).rejects.toThrow(
            "Сервер вернул неизвестный формат документа.",
        );
    });
});

describe("isOfficeCapsule", () => {
    it("accepts only the portable v2 recovery header", () => {
        expect(isOfficeCapsule("Профиль: russian-default\nФизлица: []")).toBe(false);
        expect(isOfficeCapsule("not json")).toBe(false);
        expect(
            isOfficeCapsule(
                JSON.stringify({ header: { format: "docmasker-original-recovery", version: 2 } }),
            ),
        ).toBe(true);
        expect(
            isOfficeCapsule(
                JSON.stringify({ header: { format: "docmasker-original-recovery", version: 1 } }),
            ),
        ).toBe(false);
        expect(isOfficeCapsule(JSON.stringify({ header: { format: "other", version: 2 } }))).toBe(
            false,
        );
    });
});
