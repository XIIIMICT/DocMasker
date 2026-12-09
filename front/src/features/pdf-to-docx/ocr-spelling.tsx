"use client";

import { Popover } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/shared/ui/button";

import {
    spellingReplacement,
    obviousSpellingReplacement,
    validSpellingReport,
    type SpellingIssue,
    type SpellingReport,
} from "./ocr-spelling-model";

type BoundReport = { text: string; report: SpellingReport };
const issueKey = (issue: SpellingIssue) => `${issue.start}:${issue.end}:${issue.word}`;

/** Advisory local-server checks: no accepted text or document is changed by a response. */
export function OcrSpelling({
    text,
    busy,
    onEdit,
    sourceText,
    autoApply = false,
}: {
    text: string;
    busy: boolean;
    onEdit: (value: string, automatic?: boolean) => void;
    sourceText?: string;
    autoApply?: boolean;
}) {
    const [bound, setBound] = useState<BoundReport | null>(null);
    const [state, setState] = useState<"checking" | "ready" | "error" | "long">("checking");
    const [ignored, setIgnored] = useState<Set<string>>(new Set());
    const [open, setOpen] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [batchPreview, setBatchPreview] = useState(false);
    const generation = useRef(0);
    const automaticallyHandled = useRef(new Set<string>());
    useEffect(() => {
        const current = ++generation.current;
        const controller = new AbortController();
        setBound(null);
        setIgnored(new Set());
        setBatchPreview(false);
        if (busy) {
            setOpen(false);
            return;
        }
        if (Array.from(text).length > 8000) {
            setState("long");
            return;
        }
        setState("checking");
        const timer = setTimeout(async () => {
            try {
                const response = await fetch("/api/pdf-to-docx/spelling", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ text }),
                    cache: "no-store",
                    signal: controller.signal,
                });
                const result: unknown = await response.json();
                if (!response.ok || !validSpellingReport(result, text))
                    throw new Error("unavailable");
                if (current === generation.current && !controller.signal.aborted) {
                    setBound({ text, report: result });
                    setState("ready");
                }
            } catch {
                if (current === generation.current && !controller.signal.aborted) setState("error");
            }
        }, 400);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [text, busy, attempt]);
    const report = bound?.text === text ? bound.report : null;
    const issues = report?.issues.filter((issue) => !ignored.has(issueKey(issue))) ?? [];
    const obvious = issues.filter((issue) => issue.obvious === true);
    useEffect(() => {
        if (!autoApply) {
            automaticallyHandled.current.clear();
            return;
        }
        if (busy || !report || report.limited || automaticallyHandled.current.has(text)) return;
        const next = obviousSpellingReplacement(text, issues);
        if (next === null || next === text) return;
        automaticallyHandled.current.add(text);
        onEdit(next, true);
    }, [autoApply, busy, report, text, issues, onEdit]);
    const status =
        state === "long"
            ? "Текст длиннее 8000 символов. Сверьте его со сканом вручную."
            : state === "error"
              ? "Проверка орфографии недоступна. Можно продолжить проверку по скану."
              : state === "checking" || !report
                ? "Проверяем орфографию…"
                : issues.length
                  ? "Выберите вариант, затем сохраните ячейку кнопкой «Принять»."
                  : ignored.size
                    ? "Предложения оставлены без изменений."
                    : "Предложений исправления нет. Это не гарантия отсутствия ошибок OCR.";
    return (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
            <Popover isOpen={open} onOpenChange={setOpen}>
                <Button
                    size="sm"
                    variant="tertiary"
                    aria-label="Проверка орфографии"
                    isDisabled={busy}
                    className="min-w-0 px-2"
                >
                    Орфография
                    {state === "checking"
                        ? "…"
                        : issues.length
                          ? ` · ${issues.length}`
                          : state === "error"
                            ? " · !"
                            : ""}
                </Button>
                <Popover.Content placement="bottom" className="w-96 max-w-[calc(100vw-2rem)]">
                    <Popover.Dialog className="flex max-h-[65vh] flex-col gap-2 overflow-auto">
                        <div className="flex items-center justify-between gap-2">
                            <Popover.Heading>Орфография ячейки</Popover.Heading>
                            <Button
                                size="sm"
                                variant="ghost"
                                onPress={() => setOpen(false)}
                                aria-label="Закрыть проверку орфографии"
                            >
                                Закрыть
                            </Button>
                        </div>
                        {sourceText && (
                            <p className="text-muted text-xs">Исходный OCR: {sourceText}</p>
                        )}
                        <p className="text-muted text-sm">{status}</p>
                        {state === "error" && (
                            <Button
                                size="sm"
                                variant="tertiary"
                                onPress={() => setAttempt((value) => value + 1)}
                            >
                                Повторить проверку
                            </Button>
                        )}
                        {issues.map((issue) => (
                            <div key={issueKey(issue)} className="border-border border-t pt-2">
                                <p className="text-sm font-medium">{issue.word}</p>
                                {issue.reason && (
                                    <p className="text-muted text-xs">{issue.reason}</p>
                                )}
                                <div className="mt-1 flex flex-wrap gap-1">
                                    {issue.suggestions.map((suggestion) => (
                                        <Button
                                            key={suggestion}
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={busy}
                                            onPress={() => {
                                                const next = spellingReplacement(
                                                    text,
                                                    issue,
                                                    suggestion,
                                                );
                                                if (
                                                    next !== null &&
                                                    bound?.text === text &&
                                                    !busy
                                                ) {
                                                    onEdit(next);
                                                    setOpen(false);
                                                }
                                            }}
                                        >
                                            Заменить на «{suggestion}»
                                        </Button>
                                    ))}
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onPress={() =>
                                            setIgnored(
                                                (previous) =>
                                                    new Set([...previous, issueKey(issue)]),
                                            )
                                        }
                                    >
                                        Оставить «{issue.word}»
                                    </Button>
                                </div>
                                {!issue.suggestions.length && (
                                    <p className="text-muted text-xs">
                                        Вариант не подобран. Сверьте слово со сканом.
                                    </p>
                                )}
                            </div>
                        ))}
                        {obvious.length > 0 && (
                            <div className="border-border border-t pt-2">
                                {!batchPreview ? (
                                    <Button
                                        size="sm"
                                        variant="tertiary"
                                        onPress={() => setBatchPreview(true)}
                                    >
                                        Применить очевидные
                                    </Button>
                                ) : (
                                    <>
                                        <p className="text-sm">
                                            Будут подставлены в черновик ячейки:
                                        </p>
                                        <ul className="list-inside list-disc text-sm">
                                            {obvious.map((issue) => (
                                                <li key={issueKey(issue)}>
                                                    {issue.word} → {issue.suggestions[0]}
                                                </li>
                                            ))}
                                        </ul>
                                        <p className="text-muted text-xs">
                                            Это не принимает ячейку или маску. Сверьте результат и
                                            нажмите «Принять».
                                        </p>
                                        <Button
                                            size="sm"
                                            onPress={() => {
                                                const next = obviousSpellingReplacement(
                                                    text,
                                                    issues,
                                                );
                                                if (
                                                    next !== null &&
                                                    bound?.text === text &&
                                                    !busy
                                                ) {
                                                    onEdit(next);
                                                    setOpen(false);
                                                }
                                            }}
                                        >
                                            Подставить исправления
                                        </Button>
                                    </>
                                )}
                            </div>
                        )}
                        {report?.limited && (
                            <p className="text-warning text-sm">
                                Проверена только часть текста: достигнут лимит проверки.
                            </p>
                        )}
                        {report && (
                            <p className="text-muted text-xs">
                                Проверено слов: {report.checked_words}. Имена, названия, числа и
                                коды сверяйте по скану. Проверка не определяет смысл текста.
                            </p>
                        )}
                    </Popover.Dialog>
                </Popover.Content>
            </Popover>
            <p
                role="status"
                aria-live="polite"
                className="text-muted min-w-0 flex-1 basis-36 text-xs"
            >
                <span className="min-[40rem]:hidden">
                    {state === "checking" || (state === "ready" && !report)
                        ? "Проверяем…"
                        : state === "error"
                          ? "Недоступна. Сверьте со сканом."
                          : state === "long"
                            ? "Длинный текст: сверьте по скану."
                            : `Предложений: ${issues.length}`}
                </span>
                <span className="hidden min-[40rem]:inline">
                    Автопроверка:{" "}
                    {state === "ready" && report && issues.length
                        ? `Найдено предложений: ${issues.length}. Нажмите «Орфография», чтобы выбрать исправление.`
                        : status}
                </span>
            </p>
        </div>
    );
}
