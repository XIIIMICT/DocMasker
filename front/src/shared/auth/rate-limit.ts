import { createHmac } from "node:crypto";

import { getSessionConfig } from "./session";

const WINDOW_MS = 60_000;
const buckets = new Map<string, { count: number; resetsAt: number }>();

export function allowAuthRequest(request: Request): boolean {
    const max = positiveInteger(process.env.AUTH_RATE_LIMIT_MAX, 20);
    if (max < 1) throw new Error("AUTH_RATE_LIMIT_MAX must be positive.");
    const now = Date.now();
    const identity = clientAddress(request);
    const key = createHmac("sha256", getSessionConfig().secret).update(identity).digest("hex");
    const existing = buckets.get(key);
    if (!existing || existing.resetsAt <= now) {
        buckets.set(key, { count: 1, resetsAt: now + WINDOW_MS });
        prune(now);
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
    const forwarded =
        request.headers
            .get("x-forwarded-for")
            ?.split(",")
            .map((value) => value.trim())
            .filter(Boolean) ?? [];
    const index = forwarded.length - trustedCount - 1;
    if (index >= 0 && forwarded[index]) return forwarded[index];
    if (trustedCount > 0) return request.headers.get("x-real-ip")?.trim() || "unknown";
    return "unknown";
}

function positiveInteger(raw: string | undefined, fallback: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 0)
        throw new Error("Invalid auth rate-limit configuration.");
    return parsed;
}

function prune(now: number): void {
    if (buckets.size < 4096) return;
    for (const [key, bucket] of buckets) {
        if (bucket.resetsAt <= now) buckets.delete(key);
    }
    if (buckets.size >= 4096) buckets.clear();
}
