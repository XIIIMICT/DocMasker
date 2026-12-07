import { exceptionSenderLines, type ExceptionSender } from "../exception-sender";
import { sendAdminApprovalEmail, sendExceptionProposalEmail } from "./admin-email";
import type { TelegramIdentity } from "./telegram";

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing ${name}`);
    return value;
}

async function telegramBotRequest<T>(method: string, payload: unknown): Promise<T> {
    const token = required("TELEGRAM_BOT_TOKEN");
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Telegram Bot API request failed");
    const result = (await response.json()) as { ok?: unknown } & T;
    if (result.ok !== true) throw new Error("Telegram Bot API rejected request");
    return result;
}

export async function sendAdminApproval(
    identity: TelegramIdentity,
    requestId: string,
): Promise<{ emailSent: boolean }> {
    const adminId = required("TELEGRAM_ADMIN_ID");
    if (!/^\d{5,20}$/.test(adminId)) throw new Error("Invalid TELEGRAM_ADMIN_ID");
    const user = identity.username ? `@${identity.username}` : "без username";
    const [telegram, email] = await Promise.allSettled([
        telegramBotRequest("sendMessage", {
            chat_id: adminId,
            text: `Запрос на вход в «Каштанку»\nАккаунт: ${user}\nTelegram ID: ${identity.id}`,
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: "Одобрить", callback_data: `auth:approve:${requestId}` },
                        { text: "Отклонить", callback_data: `auth:reject:${requestId}` },
                    ],
                ],
            },
        }),
        sendAdminApprovalEmail(identity),
    ]);
    if (telegram.status === "rejected") throw new Error("Telegram admin notification failed");
    if (email.status === "rejected")
        console.warn("Admin email notification could not be delivered.");
    return { emailSent: email.status === "fulfilled" && email.value };
}

export async function sendExceptionProposal(
    proposal: ExceptionSender & {
        requestId: string;
        value: string;
        labelTitle: string;
        policy: "always_mask" | "never_mask";
        reason: string;
    },
): Promise<{ emailSent: boolean; telegramSent: boolean }> {
    const adminId = required("TELEGRAM_ADMIN_ID");
    if (!/^\d{5,20}$/.test(adminId)) throw new Error("Invalid TELEGRAM_ADMIN_ID");
    const policyTitle = proposal.policy === "always_mask" ? "Всегда маскировать" : "Не маскировать";
    const text = [
        `Запрос правила словаря · ${proposal.requestId}`,
        ...exceptionSenderLines(proposal),
        `Фрагмент: ${proposal.value}`,
        `Тип: ${proposal.labelTitle}`,
        `Правило: ${policyTitle}`,
        `Причина: ${proposal.reason}`,
        "",
        "Документ и контекст не отправлялись.",
        "После проверки одобренное правило нужно внести в закрытый exceptions.yaml, проверить конфигурацию и перезапустить сервер.",
    ].join("\n");
    const [telegram, email] = await Promise.allSettled([
        telegramBotRequest("sendMessage", { chat_id: adminId, text }),
        sendExceptionProposalEmail({ ...proposal, policyTitle }),
    ]);
    const telegramSent = telegram.status === "fulfilled";
    const emailSent = email.status === "fulfilled" && email.value;
    if (!telegramSent && !emailSent) throw new Error("No admin notification channel available");
    if (email.status === "rejected")
        console.warn("Admin exception proposal email could not be delivered.");
    return { emailSent, telegramSent };
}

export async function answerTelegramCallback(callbackQueryId: string, text: string): Promise<void> {
    await telegramBotRequest("answerCallbackQuery", { callback_query_id: callbackQueryId, text });
}

export async function clearTelegramApprovalButtons(
    chatId: number,
    messageId: number,
): Promise<void> {
    await telegramBotRequest("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
    });
}
