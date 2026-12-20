import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const [workspace, out, ...targets] = process.argv.slice(2);
const JSZip = createRequire(workspace + "/front/package.json")("jszip");
const base = process.env.PROFILE_CI_BASE_URL ?? "http://127.0.0.1:15361";
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const fixtureDir = out + "/fixtures";
const sources = Object.fromEntries(
    await Promise.all(["docx", "xlsx", "xlsm", "rtf", "pdf"].map(async (kind) =>
        [kind, await readFile(fixtureDir + "/synthetic." + kind)] as const,
    )),
);
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const binary = async (response: Response) => Buffer.from(await response.arrayBuffer());
const safe = (value: any) => typeof value === "string" ? value.replace(/[^a-z_0-9]/gi, "") : "";
const office = "/api/office";
const docs = office + "/documents";
const profiles = ["basic", "enhanced", "strict"];
const formats = ["txt", "docx", "xlsx", "xlsm", "rtf", "pdf", "zip"];

class Session {
    cookie = "";
    async request(path: string, method = "GET", data?: object | string, statuses = [200], extra = {}) {
        assert.match(path, /^\/api\//);
        const headers = new Headers({ Origin: base, ...extra });
        if (this.cookie) headers.set("Cookie", this.cookie);
        let body: FormData | string | undefined;
        if (data instanceof FormData || typeof data === "string") body = data;
        else if (data) {
            headers.set("Content-Type", "application/json");
            body = JSON.stringify(data);
        }
        const res = await fetch(base + path, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(240000) });
        if (!statuses.includes(res.status)) {
            const error = await res.json().catch(() => ({}));
            throw Error(`${method} ${path.replace(/[a-f\d]{8}[-a-f\d]{27,}/gi, "{id}")}: ${res.status} ${safe(error.code)}`);
        }
        return res;
    }
    async login() {
        const response = await this.request("/api/auth/temporary", "POST", undefined, [303]);
        const cookie = response.headers.getSetCookie().find((line) => /HttpOnly/i.test(line));
        assert(cookie && /;\s*Path=\//i.test(cookie));
        this.cookie = cookie.split(";", 1)[0];
    }
}
const owner = new Session(), receiver = new Session();
await owner.login();
await receiver.login();
assert(owner.cookie !== receiver.cookie, "sessions must be independent");
const flags = await (await owner.request(office + "/features")).json();
for (const key of ["confirmation", "original_recovery", "rtf", "xlsm", "strict", "enhanced", "basic_pdf", "strict_pdf", "enhanced_pdf", "batch", "synthetic_only"])
    assert.equal(flags[key], true, key);

function form(profile: string, name: string, source: Uint8Array) {
    const data = new FormData();
    data.set("processing_profile", profile);
    data.set("file", new Blob([new Uint8Array(source)]), name);
    return data;
}
function pair(profile: string, name: string, masked: Uint8Array, key: Uint8Array) {
    const data = form(profile, name, masked);
    data.set("keys", new Blob([new Uint8Array(key)]), "separate.yaml");
    return data;
}
async function until(get: () => Promise<any>, field: string, expected: string) {
    for (let i = 0; i < 220; i++) {
        const value = await get();
        if (value[field] === expected) return value;
        if (["error", "failed", "cancelled", "expired"].includes(value[field]))
            throw Error(`Unexpected stage ${safe(value[field])} ${safe(value.error_code || value.processing?.error_code)}`);
        await Bun.sleep(1250);
    }
    throw Error(`Timed out waiting for ${expected}`);
}
function policy(draft: any, profile: string) {
    assert.equal(draft.processing_policy?.profile, profile, "server did not preserve the assigned profile");
    assert.equal(draft.processing_policy?.policy_version, 1, "unexpected profile version");
}
async function job(session: Session, accepted: any) {
    return until(async () => (await session.request(accepted.status_url || "/api/jobs/" + accepted.job_id)).json(), "status", "succeeded");
}
function ext(kind: string) {
    return kind === "xlsm" || kind === "xlsx" ? "xlsx" : "docx";
}
async function checkOfficeResult(kind: string, masked: Buffer) {
    const zip = await JSZip.loadAsync(masked);
    // Every synthetic fixture contains this email. OOXML can split visible
    // text across runs or encode its characters as numeric references.
    for (const name of Object.keys(zip.files).filter(name => /\.(xml|rels)$/.test(name))) {
        const xml: string = await zip.file(name).async("string");
        const decoded = xml.replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, n: string) =>
            String.fromCodePoint(n.startsWith("x") ? parseInt(n.slice(1), 16) : Number(n)));
        for (const content of [decoded, decoded.replace(/<[^>]+>/g, "")]) {
            assert(!content.includes("qa@example.invalid"), "accepted synthetic email present in masked package");
        }
    }
    if (kind === "rtf") {
        assert(!Object.keys(zip.files).some((name) => name.startsWith("word/media/")), "image still in masked RTF output");
        assert.match(await zip.file("word/document.xml").async("string"), /\[RTF_IMAGE_1\]/);
    }
    if (kind === "xlsm") {
        const original = await JSZip.loadAsync(sources.xlsm);
        assert(original.file("xl/vbaProject.bin"), "VBA fixture missing");
        assert(!Object.keys(zip.files).some((name) => /vba/i.test(name)), "VBA still in masked output");
        const types: string = await zip.file("[Content_Types].xml").async("string");
        assert(!/macroEnabled|vbaProject/i.test(types), "VBA present in masked content types");
    }
}
async function review(id: string, profile: string, kind: string) {
    const route = docs + "/" + id;
    const read = async () => (await owner.request(route)).json();
    const draft = await until(read, "state", "ready");
    policy(draft, profile);
    assert.equal(draft.kind, kind);
    assert(draft.review.proposals.length > 0, "synthetic fixture produced no matches");
    await owner.request(route + "/result", "GET", undefined, [404, 409]);
    const edited = await (await owner.request(route, "PATCH", {
        revision: draft.revision,
        decisions: draft.review.proposals.map((p: object) => ({ ...p, accepted: true })),
    })).json();
    await owner.request(route + "/confirm", "POST", { revision: edited.revision, allow_no_matches: false }, [202]);
    policy(await until(read, "state", "confirmed"), profile);
    return draft.review.proposals.length;
}
async function textCycle(profile: string) {
    const source = "Иван Петров. Почта qa@example.invalid.";
    const protectedHeaders = { "X-Processing-Profile": profile };
    const mask = profile === "basic"
        ? await owner.request("/api/mask", "POST", { text: source })
        : await owner.request(office + "/strict-text", "POST", source, [200], {
            "Content-Type": "application/octet-stream", ...protectedHeaders,
        });
    const data = await mask.json();
    assert(data.stats.total > 0 && data.text !== source && data.keys, "TXT unchanged");
    const route = profile === "basic" ? "/api/unmask" : office + "/protected-text-unmask";
    const restored = await (await receiver.request(route, "POST", { text: data.text, keys: data.keys }, [200], protectedHeaders)).json();
    assert(restored.text === source, "TXT exact recovery failed");
    return { matches: data.stats.total, sha256: digest(Buffer.from(source)) };
}
async function officeCycle(profile: string, kind: string) {
    const source = sources[kind];
    const { id } = await (await owner.request(docs, "POST", form(profile, "sample." + kind, source), [202])).json();
    const route = docs + "/" + id;
    const matches = await review(id, profile, kind);
    for (const suffix of ["", "/source", "/result", "/keys"])
        await receiver.request(route + suffix, "GET", undefined, [403, 404]);
    const keys = await owner.request(route + "/keys");
    assert(keys.headers.get("cache-control")?.includes("no-store"));
    const masked = await binary(await owner.request(route + "/result"));
    assert.notEqual(digest(masked), digest(source));
    await checkOfficeResult(kind, masked);
    const accepted = await (await receiver.request(
        office + "/restore-original", "POST", pair(profile, "independent." + ext(kind), masked, await binary(keys)), [202],
    )).json();
    const restored = await job(receiver, accepted);
    const archive = await JSZip.loadAsync(await binary(await receiver.request(restored.result_url)));
    const files = Object.values(archive.files).filter((entry: any) => !entry.dir) as any[];
    assert.equal(files.length, 1);
    assert(files[0].name.endsWith("." + kind));
    assert.equal(digest(await files[0].async("nodebuffer")), digest(source));
    return { matches, sha256: digest(source), otherSessionDenied: true };
}
async function pdfCycle(profile: string) {
    const input = form(profile, "sample.pdf", sources.pdf);
    input.set("selected_types", JSON.stringify(["amount"]));
    const accepted = await (await owner.request("/api/review-pdf", "POST", input, [202])).json();
    await job(owner, accepted);
    const route = "/api/pdf-review/" + accepted.job_id;
    await receiver.request(route, "GET", undefined, [403, 404]);
    const review = await (await owner.request(route)).json();
    const candidates = review.pages.flatMap((page: any) => page.candidates);
    assert(candidates.length > 0, "expected synthetic OCR amounts");
    const decisions = candidates.map((candidate: any, index: number) => ({
        ...candidate, decision: index === 0 ? "accepted" : "rejected",
    }));
    const options = {
        job_id: accepted.job_id, analysis_id: review.analysis_id, source_sha256: review.source_sha256,
        selected_types: review.selected_types, decisions, output_mode: "reversible", strict: false,
        manual_reviewed: review.pages.filter((page: any) => page.ocr_status !== "ready").map((page: any) => page.page),
    };
    const exported = await (await owner.request("/api/apply-pdf-review", "POST", options, [202])).json();
    await job(owner, exported);
    const output = "/api/pdf-results/" + exported.job_id;
    const keys = await owner.request(output + "/keys");
    assert(keys.headers.get("cache-control")?.includes("no-store"));
    await receiver.request(output + "/keys", "GET", undefined, [403, 404]);
    const masked = await binary(await owner.request(output + "/pdf"));
    const restored = await (await receiver.request(
        "/api/restore-pdf", "POST", pair(profile, "independent.pdf", masked, await binary(keys)), [202],
    )).json();
    await job(receiver, restored);
    const directory = out + "/pdf/" + profile;
    await mkdir(directory, { recursive: true });
    const original = await binary(await receiver.request("/api/pdf-results/" + restored.job_id + "/pdf"));
    await writeFile(directory + "/restored.pdf", original);
    await writeFile(directory + "/masked.pdf", masked);
    for (const page of review.pages) {
        const raster = await owner.request(route + "/pages/" + page.page);
        await writeFile(directory + "/canonical-" + page.page + ".png", await binary(raster));
    }
    await writeFile(directory + "/geometry.json", JSON.stringify({
        page: candidates[0].page, regions: candidates[0].regions, pages: review.pages.length,
    }));
    return { candidates: candidates.length, canonicalPages: review.pages.length, otherSessionDenied: true };
}
async function stream(profile: string, zip: Buffer) {
    const data = await binary(await receiver.request(
        office + "/restore-batch-progress", "POST", form(profile, "portable.zip", zip),
    ));
    const events = [];
    let offset = 0;
    while (offset < data.length) {
        const end = data.indexOf(10, offset);
        assert(end !== -1, "invalid progress framing");
        const event = JSON.parse(data.subarray(offset, end).toString("utf8"));
        events.push(event);
        offset = end + 1;
        if (event.type === "result") return { events, result: data.subarray(offset) };
    }
    return { events, result: null };
}
async function zipCycle(profile: string) {
    const kinds = ["docx", "xlsx", "xlsm", "rtf"];
    const sourceZip = new JSZip();
    for (const kind of kinds) sourceZip.file("sample." + kind, sources[kind]);
    const accepted = await (await owner.request(
        office + "/batches", "POST", form(profile, "mixed.zip", await sourceZip.generateAsync({ type: "nodebuffer" })), [202],
    )).json();
    const route = office + "/batches/" + accepted.id;
    const batch = await until(async () => (await owner.request(route)).json(), "state", "ready");
    policy(batch, profile);
    await receiver.request(route, "GET", undefined, [403, 404]);
    assert.deepEqual(batch.entries.map((entry: any) => entry.kind).sort(), [...kinds].sort());
    const selected = { documents: batch.entries.map((entry: any) => entry.document_id) };
    await owner.request(route + "/start", "POST", selected, [202]);
    await owner.request(route + "/package", "POST", selected, [409]);
    for (const entry of batch.entries) await review(entry.document_id, profile, entry.kind);
    const archive = await binary(await owner.request(route + "/package", "POST", selected));
    const exported = await JSZip.loadAsync(archive);
    for (const entry of batch.entries) {
        const index = String(entry.index + 1).padStart(3, "0");
        await checkOfficeResult(entry.kind, await exported.file("document-" + index + "." + ext(entry.kind)).async("nodebuffer"));
    }
    const good = await stream(profile, archive);
    assert(good.result, "no ZIP outcome");
    const restored = await JSZip.loadAsync(good.result);
    assert.equal(Object.values(restored.files).filter((entry: any) => !entry.dir).length, kinds.length);
    for (const entry of batch.entries) {
        const index = String(entry.index + 1).padStart(3, "0");
        const original = await restored.file("original-" + index + "." + entry.kind).async("nodebuffer");
        assert.equal(digest(original), digest(sources[entry.kind]));
        assert.deepEqual(good.events.filter((e) => e.number === index).map((e) => e.step), [0, 1, 2, 3, 4]);
    }
    exported.file("document-002.yaml", await exported.file("document-001.yaml").async("nodebuffer"));
    const broken = await stream(profile, await exported.generateAsync({ type: "nodebuffer" }));
    assert.equal(broken.result, null);
    assert.equal(broken.events.at(-1)?.type, "error");
    assert.equal(broken.events.at(-1)?.number, "002");
    return { restoredFiles: kinds.length, progressEvents: good.events.filter((e) => e.type === "progress").length, erroneousPair: "002", partialResult: false };
}
let failing = 0;
for (const profile of profiles) {
    for (const kind of formats) {
        const name = profile + ":" + kind;
        if (targets.length && !targets.includes(name) && !targets.includes(profile)) continue;
        const start = Date.now();
        try {
            const fn = kind === "txt" ? textCycle : kind === "pdf" ? pdfCycle : kind === "zip" ? zipCycle : officeCycle;
            const metrics = await fn(profile, kind);
            console.log(JSON.stringify({profile, kind, status:"pass", ms:Date.now()-start, ...metrics}));
        } catch (error: any) {
            failing++;
            console.log(JSON.stringify({profile, kind, status:"fail", ms:Date.now()-start, reason:String(error.message).split("\n")[0], location:error.stack?.split("\n").find((line: string) => /matrix.ts/.test(line))?.trim()}));
        }
    }
}
process.exitCode = failing ? 1 : 0;

// Run only after the isolated strict Office listener is deliberately stopped.
if (targets.includes("strict:unavailable")) {
    const started = Date.now();
    const direct = await owner.request(office + "/strict-text", "POST", "Синтетический тест.", [503], {
        "Content-Type": "application/octet-stream", "X-Processing-Profile": "strict",
    });
    assert.equal((await direct.json()).code, "profile_unavailable");
    const directMs = Date.now() - started;
    const accepted = await (await owner.request(docs, "POST", form("strict", "same.docx", sources.docx), [202])).json();
    const route = docs + "/" + accepted.id;
    const draft = await until(async () => (await owner.request(route)).json(), "state", "error");
    assert.equal(draft.state, "error");
    assert.equal(draft.error_code, "native_unavailable");
    assert.equal(draft.processing_policy.profile, "strict");
    await owner.request(route + "/result", "GET", undefined, [404, 409]);
    console.log(JSON.stringify({profile:"strict", kind:"unavailable", status:"pass", directStatus:503, directCode:"profile_unavailable",
        startedMs:started, directMs, elapsedMs:Date.now()-started, strictError:"native_unavailable", noResult:true}));
}
