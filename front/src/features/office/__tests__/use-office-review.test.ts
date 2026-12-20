import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";

import type { OfficeDocument } from "../api";
import { useOfficeReview } from "../use-office-review";

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ORIGINAL_FETCH = globalThis.fetch;
const ID = "12345678-1234-4234-8234-123456789abc";
const PREVIOUS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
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

beforeEach(() => {
    Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: window.sessionStorage,
    });
    window.sessionStorage.clear();
});

afterEach(() => {
    cleanup();
    globalThis.fetch = ORIGINAL_FETCH;
    jest.useRealTimers();
});

describe("useOfficeReview", () => {
    it("restores an in-flight review from session storage after a reload", async () => {
        window.sessionStorage.setItem("docmasker.officeReview", ID);
        globalThis.fetch = mock(async () =>
            json(document({ state: "processing" })),
        ) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await waitFor(() => expect(result.current.visible).toBe(true));
        expect(result.current.document?.id).toBe(ID);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("starts a review and retains the previous one in the queue", async () => {
        window.sessionStorage.setItem("docmasker.officeReview", PREVIOUS);
        const calls: string[] = [];
        globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
            calls.push(`${init?.method ?? "GET"} ${String(url)}`);
            return json(document(), 202);
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.xlsx"), snapshot);
        });
        expect(result.current.document?.id).toBe(ID);
        expect(result.current.visible).toBe(true);
        expect(window.sessionStorage.getItem("docmasker.officeReview")).toBe(ID);
        expect(calls).toEqual([
            `GET /api/office/documents/${PREVIOUS}`,
            `POST /api/office/documents`,
        ]);
    });

    it("saves decisions and confirms with the current revision", async () => {
        const bodies: string[] = [];
        globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
            bodies.push(String(init?.body ?? ""));
            return json(
                document({
                    state:
                        init?.method === "PATCH"
                            ? "ready"
                            : init?.method === "POST" && String(_url).endsWith("/confirm")
                              ? "confirmed"
                              : "queued",
                    revision: init?.method === "PATCH" || String(_url).endsWith("/confirm") ? 2 : 1,
                }),
            );
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            await result.current.save([{ id: "p1", accepted: true }]);
        });
        await act(async () => {
            await result.current.confirm(true);
        });
        expect(bodies[1]).toBe(
            JSON.stringify({ revision: 1, decisions: [{ id: "p1", accepted: true }] }),
        );
        expect(bodies[2]).toBe(JSON.stringify({ revision: 2, allow_no_matches: true }));
        expect(result.current.document?.state).toBe("confirmed");
    });

    it("asks before using a strict one-shot handler for the final document", async () => {
        const previousConfirm = window.confirm;
        const confirm = mock(() => false);
        window.confirm = confirm;
        globalThis.fetch = mock(async () =>
            json(document({ processing_profile: "strict" }), 202),
        ) as unknown as typeof fetch;
        try {
            const { result } = renderHook(() => useOfficeReview());
            await act(async () => {
                await result.current.start(new File(["x"], "sample.docx"), snapshot, "strict");
            });
            await act(async () => {
                await result.current.confirm(true);
            });
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(globalThis.fetch).toHaveBeenCalledTimes(1);
            expect(result.current.document?.state).toBe("ready");
        } finally {
            window.confirm = previousConfirm;
        }
    });

    it("keeps a newer saved revision when an older poll resolves", async () => {
        jest.useFakeTimers();
        let poll = 0;
        globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "POST") return json(document({ state: "processing" }), 202);
            if (init?.method === "PATCH") return json(document({ state: "ready", revision: 2 }));
            poll += 1;
            return json(document({ state: "processing", revision: poll === 1 ? 1 : 2 }));
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            await result.current.save([]);
        });
        await act(async () => {
            jest.advanceTimersByTime(10_000);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(result.current.document?.revision).toBe(2);
    });

    it("does not replace a newly started review with a late resume response", async () => {
        window.sessionStorage.setItem("docmasker.officeReview", PREVIOUS);
        const resume = Promise.withResolvers<Response>();
        globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "POST") return json(document(), 202);
            if (init?.method === "DELETE") return new Response(null, { status: 204 });
            return resume.promise;
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            resume.resolve(json(document({ id: PREVIOUS })));
            await resume.promise;
        });
        expect(result.current.document?.id).toBe(ID);
        expect(window.sessionStorage.getItem("docmasker.officeReview")).toBe(ID);
    });

    it("retries a transient polling failure and clears its error after recovery", async () => {
        jest.useFakeTimers();
        let polls = 0;
        globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "POST") return json(document({ state: "queued" }), 202);
            polls += 1;
            if (polls === 1) throw new Error("Временный сбой");
            return json(document({ state: "ready" }));
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            jest.advanceTimersByTime(400);
            await Promise.resolve();
        });
        expect(result.current.error).toContain("Временный сбой");
        await act(async () => {
            jest.advanceTimersByTime(1500);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(result.current.document?.state).toBe("ready");
        expect(result.current.error).toBe("");
    });

    it("cancels cleanly: aborts the upload, clears state and deletes the server review", async () => {
        let deleted = false;
        globalThis.fetch = mock(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "DELETE") {
                deleted = true;
                return new Response(null, { status: 204 });
            }
            return json(document(), 202);
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.rtf"), snapshot);
        });
        await act(async () => {
            await result.current.cancel();
        });
        expect(deleted).toBe(true);
        expect(result.current.document).toBeNull();
        expect(result.current.visible).toBe(false);
        expect(window.sessionStorage.getItem("docmasker.officeReview")).toBeNull();
    });

    it("keeps the review available if the server does not confirm deletion", async () => {
        globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "DELETE")
                return json(
                    { code: "internal_error", detail: "Не удалось удалить проверку." },
                    500,
                );
            return json(document(), 202);
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            await result.current.cancel();
        });
        expect(result.current.document?.id).toBe(ID);
        expect(result.current.visible).toBe(true);
        expect(result.current.error).toContain("Не удалось удалить проверку.");
        expect(window.sessionStorage.getItem("docmasker.officeReview")).toBe(ID);
    });

    it("shows the backend detail for a rejected confirmation", async () => {
        globalThis.fetch = mock(async (url: RequestInfo | URL, _init?: RequestInit) => {
            if (String(url).endsWith("/confirm"))
                return json(
                    {
                        code: "pending_decisions",
                        detail: "Примите или отклоните все найденные фрагменты.",
                    },
                    422,
                );
            return json(document(), 202);
        }) as unknown as typeof fetch;
        const { result } = renderHook(() => useOfficeReview());
        await act(async () => {
            await result.current.start(new File(["x"], "sample.docx"), snapshot);
        });
        await act(async () => {
            await result.current.confirm(false);
        });
        expect(result.current.error).toContain("Примите или отклоните все найденные фрагменты.");
    });
});
