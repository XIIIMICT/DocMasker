"use client";

import { Card } from "@heroui/react";
import { useState } from "react";

import { Button } from "@/shared/ui/button";
import { Archive, Download, Key, MailOut, Printer } from "@/shared/ui/icons";

export function ReviewResultActions({
    format,
    ready,
    hasKeys,
    hasArchive = hasKeys,
    showingResult,
    onDownloadDocument,
    onDownloadKeys,
    onDownloadArchive,
    onPrint,
    onEmail,
}: {
    format: "DOCX" | "XLSX";
    ready: boolean;
    hasKeys: boolean;
    hasArchive?: boolean;
    showingResult: boolean;
    onDownloadDocument: () => void;
    onDownloadKeys: () => void;
    onDownloadArchive: (encryptZip?: boolean) => void;
    onPrint: () => void;
    onEmail: () => void;
}) {
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function authorized(action: () => void) {
        if (checking || !ready) return;
        setChecking(true);
        setError(null);
        try {
            const response = await fetch("/api/session", { cache: "no-store" });
            if (!response.ok) {
                setError("Сессия истекла или доступ отозван. Войдите заново перед сохранением.");
                return;
            }
            action();
        } catch {
            setError("Не удалось проверить доступ. Повторите сохранение.");
        } finally {
            setChecking(false);
        }
    }
    return (
        <>
            {checking ? <p role="status">Проверяем доступ…</p> : null}
            {error ? (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            ) : null}
            <div className="review-result__downloads">
                <Button
                    variant="tertiary"
                    fullWidth
                    isDisabled={!ready || checking}
                    className="review-result__download-card"
                    onPress={() => void authorized(onDownloadDocument)}
                >
                    <Download className="text-muted" aria-hidden="true" />
                    <span className="review-result__download-copy">
                        <strong>Только {format}</strong>
                        <small className="text-muted text-xs">
                            {format === "DOCX"
                                ? "Готовый документ для отправки"
                                : "Готовая книга для отправки"}
                        </small>
                    </span>
                </Button>
                <Button
                    variant="tertiary"
                    fullWidth
                    isDisabled={!ready || !hasKeys || checking}
                    className="review-result__download-card"
                    onPress={() => void authorized(onDownloadKeys)}
                >
                    <Key className="text-muted" aria-hidden="true" />
                    <span className="review-result__download-copy">
                        <strong>Только ключи</strong>
                        <small className="text-muted text-xs">YAML для восстановления</small>
                    </span>
                </Button>
                <Button
                    variant="tertiary"
                    fullWidth
                    isDisabled={!ready || !hasArchive || checking}
                    className="review-result__download-card"
                    onPress={() => void authorized(() => onDownloadArchive())}
                >
                    <Archive className="text-muted" aria-hidden="true" />
                    <span className="review-result__download-copy">
                        <strong>{format} + ключи в ZIP</strong>
                        <small className="text-muted text-xs">Оба файла вместе для хранения</small>
                    </span>
                </Button>
                <Button
                    variant="tertiary"
                    fullWidth
                    isDisabled={!ready || !hasArchive || checking}
                    className="review-result__download-card"
                    onPress={() => void authorized(() => onDownloadArchive(true))}
                >
                    <Archive className="text-muted" aria-hidden="true" />
                    <span className="review-result__download-copy">
                        <strong>Скачать ZIP с паролем</strong>
                        <small className="text-muted text-xs">Пароль для обоих файлов</small>
                    </span>
                </Button>
            </div>
            <div className="review-result__post-actions">
                <Button
                    variant="tertiary"
                    isDisabled={!ready || !showingResult || checking}
                    onPress={() => void authorized(onPrint)}
                >
                    <Printer aria-hidden="true" />
                    Печать
                </Button>
                <Button
                    variant="tertiary"
                    isDisabled={!ready || checking}
                    onPress={() => void authorized(onEmail)}
                >
                    <MailOut aria-hidden="true" />
                    Подготовить письмо
                </Button>
            </div>
            <Card.Description>
                Для печати откройте вкладку «Итоговый {format}». Приложите скачанный {format} к
                почтовому черновику.
            </Card.Description>
        </>
    );
}
