import { createHmac } from "node:crypto";
import { isIP } from "node:net";

import { getSessionConfig } from "./session";

const WINDOW_MS = 60_000;
const MAX_BUCKETS = 4096;
const buckets = new Map<string, { count: number; resetsAt: number }>();

export function allowAuthRequest(request: Request, subject?: string): boolean {
    const max = positiveInteger(process.env.AUTH_RATE_LIMIT_MAX, 20);
    if (max < 1) throw new Error("AUTH_RATE_LIMIT_MAX must be positive.");
    const now = Date.now();
    const identity = subject ?? clientAddress(request);
    // Login and callback each need a request even when the limit is one.
    const key = createHmac("sha256", getSessionConfig().secret)
        .update(new URL(request.url).pathname)
        .update("\n")
        .update(identity)
        .digest("hex");
    const existing = buckets.get(key);
    if (!existing || existing.resetsAt <= now) {
        if (!existing && buckets.size >= MAX_BUCKETS) {
            prune(now);
            if (buckets.size >= MAX_BUCKETS) return false;
        }
        buckets.set(key, { count: 1, resetsAt: now + WINDOW_MS });
        return true;
    }
    if (existing.count >= max) return false;
    existing.count += 1;
    return true;
}

export function resetAuthRateLimitsForTests(): void {
    buckets.clear();
}

function clientAddress(request: Request): string {
    const trustedCount = positiveInteger(process.env.AUTH_TRUSTED_PROXY_COUNT, 0);
    // Without a trusted edge, a browser can supply every forwarding header.
    if (trustedCount === 0) return "unknown";
    const forwarded = request.headers.get("x-forwarded-for")?.split(",");
    const client = forwarded?.at(-trustedCount)?.trim();
    return client && isIP(client) ? client : "unknown";
}

function positiveInteger(raw: string | undefined, fallback: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 0)
        throw new Error("Invalid auth rate-limit configuration.");
    return parsed;
}

function prune(now: number): void {
    for (const [key, bucket] of buckets) {
        if (bucket.resetsAt <= now) buckets.delete(key);
    }
}
