import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import {
    answerTelegramCallback,
    clearTelegramApprovalButtons,
} from "@/shared/auth/admin-notifications";
import { applyTelegramDecision } from "@/shared/auth/telegram";

export const dynamic = "force-dynamic";

type TelegramCallback = {
    id: string;
    from: { id: number };
    data?: string;
    message?: { message_id: number; chat: { id: number } };
};

type TelegramUpdate = { callback_query?: TelegramCallback };

function secretMatches(supplied: string, expected: string): boolean {
    const left = Buffer.from(supplied);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
}

async function readBoundedBody(request: Request): Promise<string | null> {
    if (!request.body) return null;
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

export async function POST(request: Request) {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
    const suppliedSecret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!expectedSecret || !secretMatches(suppliedSecret, expectedSecret)) {
        return NextResponse.json(
            { ok: false },
            { status: 401, headers: { "Cache-Control": "no-store" } },
        );
    }

    let update: TelegramUpdate;
    try {
        const body = await readBoundedBody(request);
        if (body === null) return NextResponse.json({ ok: true });
        update = JSON.parse(body) as TelegramUpdate;
    } catch {
        return NextResponse.json({ ok: true });
    }

    const callback = update.callback_query;
    if (!callback) return NextResponse.json({ ok: true });
    const adminId = process.env.TELEGRAM_ADMIN_ID ?? "";
    if (String(callback.from.id) !== adminId) {
        await answerTelegramCallback(
            callback.id,
            "Это действие доступно только администратору.",
        ).catch(() => {});
        return NextResponse.json({ ok: true });
    }

    const match = /^auth:(approve|reject):([0-9a-f-]{36})$/i.exec(callback.data ?? "");
    if (!match) {
        await answerTelegramCallback(callback.id, "Кнопка недействительна или устарела.").catch(
            () => {},
        );
        return NextResponse.json({ ok: true });
    }

    try {
        const action = match[1] as "approve" | "reject";
        const result = await applyTelegramDecision(match[2], action, adminId);
        const answer =
            result.status === "approved"
                ? "Вход одобрен. Пользователь может войти через Telegram."
                : result.status === "rejected"
                  ? "Запрос отклонён."
                  : "Запрос уже недействителен.";
        await answerTelegramCallback(callback.id, answer);
        if (callback.message) {
            await clearTelegramApprovalButtons(
                callback.message.chat.id,
                callback.message.message_id,
            );
        }
        return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch {
        return NextResponse.json(
            { ok: false },
            { status: 503, headers: { "Cache-Control": "no-store" } },
        );
    }
}
