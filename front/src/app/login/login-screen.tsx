import { Card, Link } from "@heroui/react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { LoginProfilePicker } from "@/features/protection/login-profile-picker";
import { temporaryAccessEnabled } from "@/shared/auth/access-mode";
import { sessionCookieName, verifySessionToken } from "@/shared/auth/telegram";
import { Button } from "@/shared/ui/button";
import { PaletteChooser } from "@/shared/ui/palette-provider";
import { LoginMascot } from "@/shared/ui/secret-provider";
import { SecretSnow } from "@/shared/ui/secret-snow";

import { AuthScreen } from "./auth-screen";
import { LoginAppearance } from "./login-appearance";
import { TelegramWidget } from "./telegram-widget";

import styles from "./login-artwork.module.css";

const botUsername = process.env.TELEGRAM_BOT_USERNAME ?? "okashtanka_bot";
const dataHandlingNotice = (
    <>
        <strong>ОБРАБОТКА ДАННЫХ:</strong> Обработка и временное хранение документов выполняются в
        России. Файл временно хранится на сервере для обработки и проверки. Временные копии
        удаляются автоматически по сроку хранения. Закрытие вкладки не гарантирует немедленного
        удаления. Содержимое документов не отправляется внешним сервисам для обработки. Используйте
        только вымышленные данные.
    </>
);

const errors: Record<string, string> = {
    setup: "Вход пока не настроен. Обратитесь к администратору.",
    telegram: "Не удалось подтвердить аккаунт Telegram или он не разрешён для входа.",
    pending: "Запрос отправлен администратору. После одобрения войдите через Telegram ещё раз.",
    pending_email:
        "Запрос отправлен администратору в Telegram. Email-уведомление не отправлено: настройте SMTP.",
    rejected: "Запрос на вход отклонён. Если это ошибка, обратитесь к администратору.",
    notification: "Не удалось отправить запрос администратору. Попробуйте войти позже.",
};

export async function LoginScreen({
    variant,
    searchParams,
}: {
    variant: "classic" | "neon";
    searchParams: Promise<{ error?: string }>;
}) {
    const token = (await cookies()).get(sessionCookieName())?.value;
    if (token && (await verifySessionToken(token))) redirect("/");
    const { error } = await searchParams;
    const temporary = temporaryAccessEnabled();
    const message = error ? (temporary ? errors.setup : (errors[error] ?? errors.telegram)) : null;
    const enter = (
        <form action="/api/auth/temporary" method="post" className="login-entry w-full">
            <Button type="submit" variant="primary" fullWidth className="w-full">
                Войти
            </Button>
        </form>
    );

    if (variant === "neon") {
        return (
            <main className="auth-neon-screen">
                <SecretSnow />
                <LoginMascot className="login-mascot--neon" />
                <section className="auth-neon-panel" aria-labelledby="auth-neon-title">
                    <div className="auth-neon-panel__copy">
                        <p className="auth-neon-panel__eyebrow">Маскировщик документов</p>
                        <h1 id="auth-neon-title">Вход в «Каштанку»</h1>
                        <p className="auth-neon-panel__description">
                            {temporary
                                ? "Проверяйте и обезличивайте документы в тестовой версии приложения."
                                : "Войдите через Telegram, чтобы проверять и обезличивать документы."}
                        </p>
                        <p className="auth-neon-panel__notice" role="note">
                            <strong>ТЕСТОВЫЙ РЕСУРС.</strong> Сервис находится вне корпоративной
                            сети. Загружайте только документы с абстрактными, вымышленными данными.
                            <br />
                            {dataHandlingNotice}
                        </p>
                    </div>
                    <div className="auth-neon-panel__actions">
                        <PaletteChooser />
                        {message ? (
                            <p className="auth-neon-panel__error" role="alert">
                                {message}
                            </p>
                        ) : null}
                        {temporary ? (
                            enter
                        ) : (
                            <TelegramWidget
                                botUsername={botUsername}
                                className="auth-neon-panel__telegram"
                            />
                        )}
                        <Card className="poster-login-protection">
                            <LoginProfilePicker />
                        </Card>
                        {!temporary ? (
                            <p className="auth-neon-panel__note">
                                При первом входе нужно одобрение администратора в Telegram.
                            </p>
                        ) : null}
                    </div>
                </section>
            </main>
        );
    }

    return (
        <AuthScreen>
            <SecretSnow />
            <div className="poster-login-layout">
                <Card className="auth-card poster-login-card" aria-labelledby="auth-title">
                    <div className="login-appearance">
                        <LoginAppearance />
                    </div>
                    <div className={styles.artwork}>
                        <picture className={styles.roskhim}>
                            <source
                                media="(prefers-reduced-motion: reduce)"
                                srcSet="/roskhim-login-still.png"
                            />
                            <img src="/roskhim-login.gif" width={404} height={282} alt="РОСХИМ" />
                        </picture>
                        <LoginMascot />
                    </div>
                    <p className="auth-card__eyebrow">Маскировка документов</p>
                    <h1 id="auth-title">«Каштанка»</h1>
                    <p className="auth-card__description">
                        {temporary
                            ? "Проверяйте и обезличивайте документы в тестовой версии приложения."
                            : "Войдите через Telegram, чтобы работать с документами и файлами маскировки."}
                    </p>
                    {temporary ? enter : <TelegramWidget botUsername={botUsername} />}
                    {message ? (
                        <p className="auth-card__error" role="alert">
                            {message}
                        </p>
                    ) : null}
                    {!temporary ? (
                        <p className="auth-card__note">
                            При первом входе нужно одобрение администратора в Telegram.
                        </p>
                    ) : null}
                </Card>
                <Card className="poster-login-protection">
                    <LoginProfilePicker />
                </Card>
                <p className="auth-card__test-notice login-notice" role="note">
                    <strong>ТЕСТОВЫЙ РЕСУРС:</strong> сервис находится вне корпоративной сети.
                    Приложение предназначено для проверки функциональности. Используйте только
                    абстрактные (вымышленные) данные. Загружая документы, вы действуете на свой
                    страх и риск.
                    <br />
                    {dataHandlingNotice}
                </p>
            </div>
            <Link
                className="auth-tower-credit"
                href="https://commons.wikimedia.org/wiki/File:Moscow,_Bagration_Bridge_and_Tower_2000_(396).jpg"
                target="_blank"
                rel="noopener noreferrer"
            >
                Фото: karel291 · CC BY 3.0
            </Link>
        </AuthScreen>
    );
}
