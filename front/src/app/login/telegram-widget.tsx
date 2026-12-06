"use client";

import { useEffect } from "react";

declare global {
    interface Window {
        onTelegramAuth?: (user: Record<string, unknown>) => void;
    }
}

export function TelegramWidget({
    botUsername,
    className = "auth-card__telegram",
}: {
    botUsername: string;
    className?: string;
}) {
    useEffect(() => {
        window.onTelegramAuth = async (user) => {
            const response = await fetch("/api/auth/telegram/widget", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(user),
            });
            const data = (await response.json()) as { ok?: boolean; error?: string };
            window.location.href =
                data.ok === true
                    ? "/"
                    : `/login?error=${encodeURIComponent(data.error ?? "telegram")}`;
        };
        const script = document.createElement("script");
        script.src = "https://telegram.org/js/telegram-widget.js?22";
        script.async = true;
        script.dataset.telegramLogin = botUsername;
        script.dataset.size = "large";
        script.dataset.userpic = "false";
        script.dataset.requestAccess = "write";
        script.dataset.onauth = "onTelegramAuth(user)";
        const host = document.getElementById("telegram-widget");
        host?.appendChild(script);
        return () => {
            delete window.onTelegramAuth;
            if (host) host.replaceChildren();
        };
    }, [botUsername]);

    return <div id="telegram-widget" className={className} />;
}
