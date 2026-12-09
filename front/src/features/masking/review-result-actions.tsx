"use client";

import { Card } from "@heroui/react";
import { Archive, Download, Key, MailOut, Printer } from "iconoir-react";

import { Button } from "@/shared/ui/button";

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
    onDownloadArchive: () => void;
    onPrint: () => void;
    onEmail: () => void;
}) {
    return (
        <>
            <div className="review-result__downloads">
                <Button
                    variant="tertiary"
                    fullWidth
                    isDisabled={!ready}
                    className="review-result__download-card"
                    onPress={onDownloadDocument}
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
                    isDisabled={!ready || !hasKeys}
                    className="review-result__download-card"
                    onPress={onDownloadKeys}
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
                    isDisabled={!ready || !hasArchive}
                    className="review-result__download-card"
                    onPress={onDownloadArchive}
                >
                    <Archive className="text-muted" aria-hidden="true" />
                    <span className="review-result__download-copy">
                        <strong>{format} + ключи в ZIP</strong>
                        <small className="text-muted text-xs">Оба файла вместе для хранения</small>
                    </span>
                </Button>
            </div>
            <div className="review-result__post-actions">
                <Button variant="tertiary" isDisabled={!ready || !showingResult} onPress={onPrint}>
                    <Printer aria-hidden="true" />
                    Печать
                </Button>
                <Button variant="tertiary" isDisabled={!ready} onPress={onEmail}>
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
