import nodemailer from "nodemailer";

import type { TelegramIdentity } from "./telegram";

type MailConfig = {
    host: string;
    port: number;
    secure: boolean;
    from: string;
    to: string;
    auth?: { user: string; pass: string };
};

function mailConfig(): MailConfig | null {
    const to = process.env.ADMIN_NOTIFICATION_EMAIL?.trim();
    const host = process.env.SMTP_HOST?.trim();
    const from = process.env.SMTP_FROM?.trim();
    if (!to || !host || !from) return null;

    const port = Number(process.env.SMTP_PORT ?? "587");
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new Error("Invalid SMTP_PORT");
    }
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASSWORD;
    if (Boolean(user) !== Boolean(pass)) throw new Error("Invalid SMTP credentials");

    return {
        host,
        port,
        secure: port === 465,
        from,
        to,
        ...(user && pass ? { auth: { user, pass } } : {}),
    };
}

export async function sendAdminApprovalEmail(identity: TelegramIdentity): Promise<boolean> {
    const config = mailConfig();
    if (!config) return false;

    const transporter = nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        requireTLS: !config.secure,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 10_000,
        auth: config.auth,
    });
    const account = identity.username ? `@${identity.username}` : "без username";
    try {
        await transporter.sendMail({
            from: config.from,
            to: config.to,
            subject: "Каштанка: новый запрос на вход",
            text: [
                "Поступил запрос на первый вход в приложение «Каштанка».",
                `Аккаунт Telegram: ${account}`,
                `Telegram ID: ${identity.id}`,
                "Одобрить или отклонить запрос можно в сообщении бота @okashtanka_bot.",
            ].join("\n"),
        });
        return true;
    } finally {
        transporter.close();
    }
}
