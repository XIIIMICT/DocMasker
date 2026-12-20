import { afterEach, expect, mock, test } from "bun:test";

import { PATCH as profile } from "@/app/api/auth/profile/route";
import { DELETE as cancel, GET as readJob } from "@/app/api/jobs/[...path]/route";
import { POST as maskFile } from "@/app/api/mask-file/route";
import { POST as mask } from "@/app/api/mask/route";
import { POST as snapshot } from "@/app/api/masking-profiles/snapshot/route";
import { POST as unmaskFile } from "@/app/api/unmask-file/route";
import { POST as unmask } from "@/app/api/unmask/route";
import { postToBackend } from "@/shared/api/proxy";
import { resetAuthRateLimitsForTests } from "@/shared/auth/rate-limit";

import { authenticatedRequest } from "./_fixtures";

const originalFetch = globalThis.fetch;
const backend = process.env.BACKEND_INTERNAL_URL;

afterEach(() => {
    globalThis.fetch = originalFetch;
    if (backend === undefined) delete process.env.BACKEND_INTERNAL_URL;
    else process.env.BACKEND_INTERNAL_URL = backend;
    resetAuthRateLimitsForTests();
});

async function checkError(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    const id = response.headers.get("X-Request-ID");
    expect(id).toBeTruthy();
    expect(await response.json()).toEqual({ code, detail: expect.any(String), request_id: id });
}

test("the proxy checks the browser origin before reading or forwarding any write", async () => {
    const fetchMock = mock(async () => new Response(null));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    for (const origin of [null, "null", "https://other.example.test"]) {
        const request = new Request(authenticatedRequest(), { method: "POST", body: "{" });
        if (origin === null) request.headers.delete("Origin");
        else request.headers.set("Origin", origin);
        await checkError(await mask(request), 403, "origin_forbidden");
        expect(request.bodyUsed).toBe(false);
        await checkError(
            await postToBackend("/api/mask", { method: "POST" }, "mask", undefined, request),
            403,
            "origin_forbidden",
        );
    }
    expect(fetchMock).not.toHaveBeenCalled();
});

test("local input errors keep the same envelope as FastAPI", async () => {
    const request = (body: string, method = "POST") =>
        new Request(authenticatedRequest(), { method, body });
    await checkError(await mask(request("{")), 400, "bad_json");
    await checkError(await mask(request("null")), 422, "empty_text");
    await checkError(await unmask(request("{}")), 422, "validation_error");
    for (const route of [maskFile, unmaskFile]) {
        await checkError(await route(request("")), 415, "invalid_multipart");
    }
    await checkError(await snapshot(request("x".repeat(8193))), 413, "profile_settings_too_large");
    await checkError(
        await profile(request('{"theme":"dark","name":"ignored"}', "PATCH")),
        422,
        "validation_error",
    );
});

test("the job proxy only accepts a UUID and the explicit result suffix", async () => {
    const id = "12345678-1234-4234-8234-123456789abc";
    for (const path of [[".."], [id, "other"], [id, "result", "more"], [id + "/result"]]) {
        await checkError(
            await readJob(authenticatedRequest(), { params: Promise.resolve({ path }) }),
            404,
            "job_not_found",
        );
    }
    const request = new Request(authenticatedRequest(), { method: "DELETE" });
    await checkError(
        await cancel(request, { params: Promise.resolve({ path: [id, "result"] }) }),
        404,
        "job_not_found",
    );
});

test("a profile save keeps the application session's original deadline", async () => {
    process.env.BACKEND_INTERNAL_URL = "http://back:8001";
    globalThis.fetch = mock(async () =>
        Response.json({ theme: "dark" }),
    ) as unknown as typeof fetch;
    const request = new Request(authenticatedRequest("/api/auth/profile"), {
        method: "PATCH",
        body: JSON.stringify({ theme: "dark" }),
    });
    const response = await profile(request);
    expect(response.status).toBe(200);
    const maxAge = Number(response.headers.get("set-cookie")?.match(/Max-Age=(\d+)/)?.[1]);
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(60);
});
