import { createHash, randomUUID } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { passThrough, postToBackend } from "@/shared/api/proxy";
import { sendExceptionProposal } from "@/shared/auth/admin-notifications";
import { appOrigin, sessionCookieName } from "@/shared/auth/telegram";
import { validExceptionSender } from "@/shared/exception-sender";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8_192;
const COOLDOWN_MS = 30_000;
const recentRequests = new Map<string, number>();

type RequestBody = {
    value?: unknown;
    label?: unknown;
    policy?: unknown;
    reason?: unknown;
    sender_name?: unknown;
    sender_email?: unknown;
};

function cleanText(value: string): string {
    let cleaned = "";
    for (const character of value) {
        const codePoint = character.codePointAt(0) ?? 0;
        cleaned += codePoint < 32 || codePoint === 127 ? " " : character;
    }
    return cleaned.replace(/\s+/g, " ").trim();
}

async function boundedJson(request: Request): Promise<RequestBody | null> {
    const reader = request.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    try {
        const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
        return JSON.parse(bytes.toString("utf8")) as RequestBody;
    } catch {
        return null;
    }
}

function limited(sessionToken: string): boolean {
    const now = Date.now();
    for (const [key, until] of recentRequests) {
        if (until <= now) recentRequests.delete(key);
    }
    const key = createHash("sha256").update(sessionToken).digest("hex");
    if ((recentRequests.get(key) ?? 0) > now) return true;
    if (recentRequests.size >= 5_000) recentRequests.clear();
    recentRequests.set(key, now + COOLDOWN_MS);
    return false;
}

export async function POST(request: NextRequest) {
    const responseHeaders = { "Cache-Control": "no-store" };
    const origin = request.headers.get("origin");
    if (!origin || origin !== appOrigin()) {
        return NextResponse.json(
            { error: "Неверный источник запроса." },
            { status: 403, headers: responseHeaders },
        );
    }

    const sessionToken = request.cookies.get(sessionCookieName())?.value;
    if (!sessionToken) {
        return NextResponse.json(
            { error: "Войдите в приложение." },
            { status: 401, headers: responseHeaders },
        );
    }
    const active = await postToBackend("/api/session", { method: "GET" }, "labels", request.signal);
    if (!active.ok) return passThrough(active);
    if (limited(sessionToken)) {
        return NextResponse.json(
            { error: "Подождите перед отправкой следующего запроса." },
            { status: 429, headers: responseHeaders },
        );
    }

    const body = await boundedJson(request);
    const value = typeof body?.value === "string" ? cleanText(body.value) : "";
    const reason = typeof body?.reason === "string" ? cleanText(body.reason) : "";
    const label = typeof body?.label === "string" ? body.label : "";
    const policy = body?.policy;
    const sender_name = typeof body?.sender_name === "string" ? cleanText(body.sender_name) : "";
    const sender_email = typeof body?.sender_email === "string" ? body.sender_email.trim() : "";
    const labelInfo = LABEL_CATALOGUE.find((item) => item.id === label);

    if (
        !body ||
        value.length < 1 ||
        value.length > 300 ||
        reason.length < 3 ||
        reason.length > 500 ||
        !labelInfo ||
        !validExceptionSender(sender_name, sender_email) ||
        label !== "organization" ||
        (policy !== "always_mask" && policy !== "never_mask")
    ) {
        return NextResponse.json(
            { error: "Проверьте ФИО, email, фрагмент, тип, правило и причину." },
            { status: 400, headers: responseHeaders },
        );
    }

    try {
        const result = await sendExceptionProposal({
            requestId: randomUUID(),
            value,
            labelTitle: labelInfo.title,
            policy,
            reason,
            sender_name,
            sender_email,
        });
        return NextResponse.json(
            { ok: true, email_sent: result.emailSent, telegram_sent: result.telegramSent },
            { headers: responseHeaders },
        );
    } catch {
        return NextResponse.json(
            { error: "Не удалось передать запрос администратору." },
            { status: 503, headers: responseHeaders },
        );
    }
}
