import { afterEach, expect, test } from "bun:test";

import { applyReviewDecisions } from "../docx-review";

const originalFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = originalFetch;
});

test("Word result generation forwards source cancellation to its upload", async () => {
    const controller = new AbortController();
    let forwarded: AbortSignal | undefined;
    globalThis.fetch = (async (_url, init) => {
        forwarded = init?.signal as AbortSignal;
        return new Response(new Uint8Array([80, 75]), {
            headers: { "Content-Type": "application/zip" },
        });
    }) as typeof fetch;
    const result = await applyReviewDecisions(
        new File(["synthetic"], "synthetic.docx"),
        [],
        undefined,
        undefined,
        controller.signal,
    );
    expect(forwarded).toBe(controller.signal);
    expect(result.size).toBe(2);
});

test("Word result generation cannot continue polling a job after source cancellation", async () => {
    const controller = new AbortController();
    let requests = 0;
    globalThis.fetch = (async () => {
        requests++;
        controller.abort();
        return Response.json({
            job_id: "synthetic",
            status_url: "/api/jobs/synthetic",
            result_url: "/api/jobs/synthetic/result",
        });
    }) as unknown as typeof fetch;
    await expect(
        applyReviewDecisions(
            new File(["synthetic"], "synthetic.docx"),
            [],
            undefined,
            undefined,
            controller.signal,
        ),
    ).rejects.toThrow("Задание отменено");
    expect(requests).toBe(1);
});
