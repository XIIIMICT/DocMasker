// Synthetic load through the local authentication proxy. Emit only aggregate metrics.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const [fixtures, scenario, countArg = "1", repetitions = "1"] = process.argv.slice(2);
const count = Number(countArg);
assert(["zip", "office", "mixed", "isolation"].includes(scenario));
assert(Number.isInteger(count) && count >= 1 && count <= 30);
assert(Number.isInteger(+repetitions) && +repetitions >= 1);
if (scenario === "isolation") assert.equal(count, 2);
const zip = createRequire(resolve("front/package.json"))("jszip");
const base = process.env.PROFILE_CI_BASE_URL ?? "http://127.0.0.1:15361";
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const docs = "/api/office/documents";
const batches = "/api/office/batches";
const sources = Object.fromEntries(await Promise.all(["docx", "xlsx", "rtf", "pdf"].map(
    async kind => [kind, await readFile(resolve(fixtures, "synthetic." + kind))],
)));

async function request(cookie: string, path: string, method = "GET", data?: FormData | object, expected = [200]) {
    assert(path.startsWith("/api/"));
    const headers = new Headers({ Origin: base, Cookie: cookie });
    if (data && !(data instanceof FormData)) headers.set("Content-Type", "application/json");
    const res = await fetch(base + path, {
        method, headers, body: data instanceof FormData ? data : JSON.stringify(data),
        redirect: "manual", signal: AbortSignal.timeout(240000),
    });
    if (!expected.includes(res.status)) throw Error("http_" + res.status);
    return res;
}

async function login() {
    const res = await request("", "/api/auth/temporary", "POST", undefined, [303]);
    const cookie = res.headers.getSetCookie().find(line => /HttpOnly/i.test(line));
    if (!cookie) throw Error("session");
    return cookie.split(";", 1)[0];
}

async function ready(cookie: string, path: string, field: string, required: string) {
    const end = performance.now() + 600000;
    while (performance.now() < end) {
        const data = await (await request(cookie, path)).json();
        if (data[field] === required) return data;
        if (["error", "failed", "cancelled", "expired"].includes(data[field])) {
            const code = data.error_code || data.processing?.error_code;
            const known = ["queue_timeout", "artifact_io", "native_unavailable", "native_timeout", "native_memory_limit"];
            throw Error(known.includes(code) ? code : "terminal");
        }
        await Bun.sleep(250);
    }
    throw Error("deadline");
}

async function input(kind: string, marker: string) {
    if (kind === "pdf") return sources.pdf;
    // Inject an independent marker without changing the identical upload filenames.
    const doc = await zip.loadAsync(sources.docx);
    const path = "word/document.xml";
    const xml = await doc.file(path).async("string");
    doc.file(path, xml.replace("<w:t>", "<w:t>" + marker + " "));
    const bytes = await doc.generateAsync({ type: "nodebuffer" });
    if (kind === "docx") return bytes;
    const batch = new zip();
    batch.file("same.docx", bytes);
    for (const ext of ["xlsx", "rtf"]) batch.file("same." + ext, sources[ext]);
    return batch.generateAsync({ type: "nodebuffer" });
}

async function confirm(cookie: string, path: string, draft: any) {
    const edited = await (await request(cookie, path, "PATCH", {
        revision: draft.revision, decisions: draft.review.proposals.map((p: object) => ({ ...p, accepted: true })),
    })).json();
    await request(cookie, path + "/confirm", "POST", { revision: edited.revision, allow_no_matches: false }, [202]);
    await ready(cookie, path, "state", "confirmed");
}

async function run(cookie: string, kind: string, bytes: Buffer, other: { cookie: string; marker: string } | undefined, marker: string) {
    const data = new FormData();
    data.set("processing_profile", "enhanced");
    data.set("file", new Blob([new Uint8Array(bytes)]), "same." + kind);
    if (kind === "pdf") data.set("selected_types", JSON.stringify(["amount"]));
    const route = kind === "pdf" ? "/api/review-pdf" : kind === "zip" ? batches : docs;
    const start = performance.now();
    const accepted = await (await request(cookie, route, "POST", data, [202])).json();
    const submitted = performance.now();
    let reviewReady = 0;
    const boundaries: Record<string, number> = { submitted: Date.now() };
    if (kind === "pdf") {
        await ready(cookie, "/api/jobs/" + accepted.job_id, "status", "succeeded");
        const review = await (await request(cookie, "/api/pdf-review/" + accepted.job_id)).json();
        assert(review.pages.some((page: any) => page.candidates.length));
    } else if (kind === "zip") {
        const path = route + "/" + accepted.id;
        const batch = await ready(cookie, path, "state", "ready");
        assert.deepEqual(batch.entries.map((e: any) => e.kind).sort(), ["docx", "rtf", "xlsx"]);
        const ids = batch.entries.map((e: any) => e.document_id);
        await request(cookie, path + "/start", "POST", { documents: ids }, [202]);
        const drafts = await Promise.all(ids.map((id: string) => ready(cookie, docs + "/" + id, "state", "ready")));
        reviewReady = performance.now() - start;
        boundaries.reviewed = Date.now();
        await Promise.all(drafts.map(async (draft, i) => {
            assert(draft.review.proposals.length && draft.processing_policy.profile === "enhanced");
            const path = docs + "/" + ids[i];
            await confirm(cookie, path, draft);
        }));
        boundaries.confirmed = Date.now();
        const archive = await (await request(cookie, path + "/package", "POST", { documents: ids })).arrayBuffer();
        boundaries.packaged = Date.now();
        const restore = new FormData();
        restore.set("processing_profile", "enhanced");
        restore.set("file", new Blob([archive]), "same.zip");
        const packed = Buffer.from(await (await request(cookie, "/api/office/restore-batch-progress", "POST", restore)).arrayBuffer());
        let offset = 0;
        let restored;
        while (offset < packed.length) {
            const end = packed.indexOf(10, offset);
            assert(end >= 0, "framing");
            const event = JSON.parse(packed.subarray(offset, end).toString());
            offset = end + 1;
            assert(event.type !== "error", "restore");
            if (event.type === "result") {
                restored = await zip.loadAsync(packed.subarray(offset));
                break;
            }
        }
        assert(restored, "restore");
        boundaries.restored = Date.now();
        const original = await zip.loadAsync(bytes);
        for (const entry of batch.entries) {
            const index = String(entry.index + 1).padStart(3, "0");
            const file = restored.file("original-" + index + "." + entry.kind);
            assert(file, "restore");
            const expected = await original.file("same." + entry.kind).async("nodebuffer");
            assert(expected.equals(await file.async("nodebuffer")), "byte_exact");
        }
    } else {
        const path = route + "/" + accepted.id;
        const draft = await ready(cookie, path, "state", "ready");
        reviewReady = performance.now() - start;
        assert(draft.review.proposals.length && draft.processing_policy.profile === "enhanced");
        if (other) {
            await confirm(cookie, path, draft);
            for (const suffix of ["", "/source", "/keys", "/result"]) await request(other.cookie, path + suffix, "GET", undefined, [403, 404]);
            const masked = await (await request(cookie, path + "/result")).arrayBuffer();
            const result = await zip.loadAsync(masked);
            const xml = await result.file("word/document.xml").async("string");
            assert(xml.includes(marker) && !xml.includes(other.marker), "marker");
            const keys = await (await request(cookie, path + "/keys")).arrayBuffer();
            const pair = new FormData();
            pair.set("processing_profile", "enhanced");
            pair.set("file", new Blob([masked]), "same.docx");
            pair.set("keys", new Blob([keys]), "same.yaml");
            const accepted = await (await request(cookie, "/api/office/restore-original", "POST", pair, [202])).json();
            const job = await ready(cookie, "/api/jobs/" + accepted.job_id, "status", "succeeded");
            const restored = await zip.loadAsync(await (await request(cookie, job.result_url)).arrayBuffer());
            const files = Object.values(restored.files).filter((entry: any) => !entry.dir) as any[];
            assert(files.length === 1 && bytes.equals(await files[0].async("nodebuffer")), "byte_exact");
        }
    }
    const total = performance.now() - start;
    return { submit: submitted - start, ready: reviewReady || total, total, boundaries };
}

for (let rep = 1; rep <= Number(repetitions); rep++) {
    // Session establishment is outside the document timing. Clear the fixed
    // one-minute rolling auth window before opening thirty fresh sessions.
    if (count === 30) await Bun.sleep(61_000);
    const inputs = await Promise.all(Array.from({ length: count }, async (_, i) => {
        const marker = "WORKLOAD" + Array.from(randomBytes(16), value => String.fromCharCode(97 + value % 26)).join("");
        const kind = scenario === "mixed" && i % 2 === 0 ? "pdf" : scenario === "zip" ? "zip" : "docx";
        const bytes = await input(kind, marker);
        const cookie = await login().catch(() => "");
        return { kind, marker, bytes, cookie };
    }));
    const authenticated = inputs.map(i => i.cookie).filter(Boolean);
    assert.equal(new Set(authenticated).size, authenticated.length, "distinct sessions required");
    const started = Date.now();
    const settled = await Promise.allSettled(inputs.map(async (v, i) => {
        const other = scenario === "isolation" ? inputs[1 - i] : undefined;
        if (!v.cookie || (other && !other.cookie)) throw Error("session_setup");
        return run(v.cookie, v.kind, v.bytes, other, v.marker);
    }));
    const wall = Date.now() - started;
    const successes = settled.flatMap(s => s.status === "fulfilled" ? [s.value] : []);
    const byKind: Record<string, { attempted: number; succeeded: number; errors: Record<string, number> }> = {};
    const errors: Record<string, number> = {};
    for (const [index, s] of settled.entries()) {
        const kind = inputs[index].kind;
        const stats = byKind[kind] ??= { attempted: 0, succeeded: 0, errors: {} };
        stats.attempted++;
        if (s.status === "fulfilled") { stats.succeeded++; continue; }
        const raw = String(s.reason?.message ?? "");
        const code = /^(http_[0-9]{3}|deadline|terminal|framing|marker|restore|byte_exact|queue_timeout|artifact_io|native_unavailable|native_timeout|native_memory_limit|session_setup)$/.test(raw) ? raw : "validation_or_transport";
        errors[code] = (errors[code] || 0) + 1;
        stats.errors[code] = (stats.errors[code] || 0) + 1;
    }
    const percentiles = (values: number[]) => {
        values.sort((a, b) => a - b);
        return [0.5, 0.95].map(q => values.length ? Math.round(values[Math.ceil(q * values.length) - 1]) : null);
    };
    function histogram(key: "submit" | "ready" | "total") {
        const buckets = new Map<number, number>();
        for (const timing of successes) {
            const ms = Math.round(timing[key]);
            buckets.set(ms, (buckets.get(ms) || 0) + 1);
        }
        return [...buckets].sort(([a], [b]) => a - b);
    }
    console.log(JSON.stringify({ scenario, sessions: count, rep, started, wall_ms: wall,
        latency_histogram_ms: { submit: histogram("submit"), ready: histogram("ready"), total: histogram("total") },
        success: successes.length, errors, by_kind: byKind,
        ...(scenario === "zip" && successes.length === 1 ? { stage_end_epoch_ms: successes[0].boundaries } : {}), completed_per_min: 60000 * successes.length / Math.max(1, wall),
        documents_per_min: 60000 * successes.length * (scenario === "zip" ? 3 : 1) / Math.max(1, wall),
        submit_p50_p95_ms: percentiles(successes.map(s => s.submit)), ready_p50_p95_ms: percentiles(successes.map(s => s.ready)), total_p50_p95_ms: percentiles(successes.map(s => s.total)),
    }));
    if (successes.length < count) process.exitCode = 1;
}
