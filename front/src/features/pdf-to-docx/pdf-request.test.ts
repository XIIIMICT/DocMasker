import { expect, test } from "bun:test";

import { parsePdfAccepted, PdfRequestError } from "./pdf-request";

const id = "12345678-1234-4234-8234-123456789abc";
const accepted = {
    job_id: id,
    status: "queued",
    status_url: `/api/jobs/${id}`,
    result_url: `/api/jobs/${id}/result`,
};

test("accepted conversion keeps same-origin job coordinates", async () => {
    expect(await parsePdfAccepted(Response.json(accepted, { status: 202 }))).toEqual(accepted);
});

test("expired entry reports authentication, not an invalid PDF", async () => {
    const response = Response.json(
        { code: "authentication_required", detail: "synthetic private input", request_id: id },
        { status: 401 },
    );
    try {
        await parsePdfAccepted(response);
        throw new Error("must reject");
    } catch (error) {
        expect(error).toBeInstanceOf(PdfRequestError);
        expect((error as PdfRequestError).status).toBe(401);
        expect((error as Error).message).toContain("Войдите заново");
        expect((error as Error).message).not.toContain("synthetic private input");
        expect((error as Error).message).toContain(id);
    }
});

test("server failure keeps HTTP status and safe request ID without echoing detail", async () => {
    const response = Response.json(
        { detail: "synthetic private input" },
        { status: 503, headers: { "X-Request-ID": id } },
    );
    await expect(parsePdfAccepted(response)).rejects.toThrow("HTTP 503");
    await expect(parsePdfAccepted(new Response("private HTML", { status: 500 }))).rejects.toThrow(
        "HTTP 500",
    );
});

test("HTML redirects and forged remote job URLs are rejected", async () => {
    await expect(parsePdfAccepted(new Response("private HTML", { status: 200 }))).rejects.toThrow(
        "ответ",
    );
    await expect(
        parsePdfAccepted(
            Response.json(
                { ...accepted, status_url: "https://example.test/jobs" },
                { status: 202 },
            ),
        ),
    ).rejects.toThrow("ответ");
});
