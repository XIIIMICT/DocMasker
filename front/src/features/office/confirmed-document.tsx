"use client";

import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { openReviewEmail } from "@/features/masking/review-email";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { Button } from "@/shared/ui/button";
import { codePointSlice } from "@/shared/ui/docx-coordinates";
import { DocxViewer } from "@/shared/ui/docx-viewer";

import {
    downloadOffice,
    jsonRequest,
    officeRequest,
    statusLabel,
    officeFailureMessage,
    type OfficeDecision,
    type OfficeBlock,
    type OfficeDocument,
} from "./api";
import { printOfficeResult } from "./print-result";
import { OfficeSpreadsheet } from "./spreadsheet-preview";

/** Server revisions own decisions and downloads; browser state is presentation only. */
export function ConfirmedDocument({
    file,
    documentId,
    onBack,
}: {
    file?: File;
    documentId?: string;
    onBack: () => void;
}) {
    const [document, setDocument] = useState<OfficeDocument | null>(null);
    const [source, setSource] = useState<Blob | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [label, setLabel] = useState("organization");
    const [keyRequested, setKeyRequested] = useState(false);
    const [manualSelection, setManualSelection] = useState<{
        block: OfficeBlock;
        start: number;
        end: number;
    } | null>(null);
    const active = useRef(true);
    const printHost = useRef<HTMLDivElement>(null);
    const printController = useRef<AbortController | null>(null);
    useEffect(() => {
        return () => printController.current?.abort();
    }, [document?.id, document?.revision, document?.state]);
    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
        };
    }, []);
    useEffect(() => {
        if (!documentId) return;
        let cancelled = false;
        void officeRequest<OfficeDocument>(`documents/${documentId}`)
            .then((value) => {
                if (!cancelled) setDocument(value);
            })
            .catch(() => {
                if (!cancelled) setError("Документ недоступен.");
            });
        return () => {
            cancelled = true;
        };
    }, [documentId]);
    const identifier = document?.id;
    const hasSource = Boolean(document?.review);
    useEffect(() => {
        if (!identifier || !hasSource) return;
        const controller = new AbortController();
        void fetch(`/api/office/documents/${identifier}/source`, {
            signal: controller.signal,
            cache: "no-store",
        })
            .then(async (response) => {
                if (!response.ok) throw new Error();
                const blob = await response.blob();
                if (!controller.signal.aborted) setSource(blob);
            })
            .catch(() => {
                if (!controller.signal.aborted) setError("Предпросмотр недоступен.");
            });
        return () => controller.abort();
    }, [identifier, hasSource]);
    const processing = document && ["queued", "processing", "read"].includes(document.state);
    useEffect(() => {
        if (!identifier || !processing) return;
        let cancelled = false;
        const timer = setInterval(() => {
            void officeRequest<OfficeDocument>(`documents/${identifier}`)
                .then((value) => {
                    if (!cancelled) setDocument(value);
                })
                .catch(() => {
                    if (!cancelled) setError("Не удалось обновить состояние. Обновите страницу.");
                });
        }, 700);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [identifier, processing]);
    async function perform(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (cause) {
            if (active.current)
                setError(cause instanceof Error ? cause.message : "Операция не выполнена.");
        } finally {
            if (active.current) setBusy(false);
        }
    }
    async function begin(choice: ProfileChoice) {
        if (!file) return;
        const form = new FormData();
        form.append("file", file);
        form.append("selected_types", JSON.stringify(choice.attributes));
        const value = await officeRequest<OfficeDocument>("documents", {
            method: "POST",
            body: form,
        });
        if (active.current) setDocument(value);
    }
    async function save(next: OfficeDecision[]) {
        if (!document) return;
        const value = await officeRequest<OfficeDocument>(
            `documents/${document.id}`,
            jsonRequest({ revision: document.revision, decisions: next }, "PATCH"),
        );
        if (active.current) {
            setDocument(value);
            setKeyRequested(false);
            setManualSelection(null);
        }
    }
    const automatic = document?.review?.proposals ?? [];
    const proposals = [
        ...automatic,
        ...(document?.decisions.filter(
            (item) =>
                item.review_kind === "manual" &&
                !automatic.some((candidate) => candidate.id === item.id),
        ) ?? []),
    ];
    const byId = new Map(document?.decisions.map((item) => [item.id, item]));
    const pending = proposals.filter((item) => !byId.has(item.id));
    const shown = proposals.find((item) => item.id === selected) ?? pending[0] ?? proposals[0];
    if (!document && file)
        return (
            <ProfileScreen
                fileName={file.name}
                format={
                    file.name.toLowerCase().endsWith(".xlsm") ||
                    file.name.toLowerCase().endsWith(".xlsx")
                        ? "xlsx"
                        : "docx"
                }
                hasReview={false}
                onDraft={() => {}}
                onAnalyze={begin}
                onBack={onBack}
            />
        );
    const locked = busy || Boolean(processing);
    const spreadsheet = document?.kind === "xlsx" || document?.kind === "xlsm";
    return (
        <section
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto p-3"
            aria-label="Серверное подтверждение Office"
        >
            <header className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h1 className="text-xl font-semibold">
                        {document?.filename ?? "Сохранённая проверка"}
                    </h1>
                    <p role="status">
                        {statusLabel[document?.state ?? "queued"]} · решения сохранены на сервере
                    </p>
                </div>
                <Button onPress={onBack}>Назад к документам</Button>
                {document && (
                    <Button
                        isDisabled={busy}
                        onPress={() =>
                            void perform(async () =>
                                setDocument(await officeRequest(`documents/${document.id}`)),
                            )
                        }
                    >
                        Обновить состояние
                    </Button>
                )}
            </header>
            {error && (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            )}
            {document?.state === "error" && (
                <p role="alert">{officeFailureMessage(document.error_code)}</p>
            )}
            {document?.state === "error" && document.error_code === "formula_target" && (
                <p role="alert">
                    Замена затрагивает формулу или вход расчёта.{" "}
                    {document.locations
                        ?.map((item) => `Лист ${item.sheet_index}, ${item.cell}`)
                        .join("; ")}
                    . Отмените эту замену перед повторным подтверждением.
                </p>
            )}
            {document?.kind === "xlsm" && (
                <p className="text-warning">
                    На выходе XLSX без VBA. Точный исходный XLSM, включая макросы, возвращается
                    только отдельным ключом.
                </p>
            )}
            {document && ["found", "error", "cancelled"].includes(document.state) && (
                <Button
                    isDisabled={locked}
                    onPress={() =>
                        void perform(async () => {
                            await officeRequest(
                                `documents/${document.id}/retry`,
                                jsonRequest({ revision: document.revision }),
                            );
                            setDocument(await officeRequest(`documents/${document.id}`));
                        })
                    }
                >
                    Запустить обработку
                </Button>
            )}
            {document?.review && (
                <div className="grid min-h-[30rem] flex-1 gap-3 lg:grid-cols-2">
                    <div
                        className={`bg-surface min-h-[25rem] min-w-0 overflow-auto rounded-xl${spreadsheet ? " flex flex-col" : ""}`}
                        aria-label="Исходный документ"
                    >
                        {spreadsheet ? (
                            <OfficeSpreadsheet
                                document={document}
                                source={source}
                                selectedId={shown?.id ?? null}
                                onSelect={setSelected}
                            />
                        ) : (
                            source && (
                                <DocxViewer
                                    blob={source}
                                    reviewHighlights={proposals.map((item) => ({
                                        id: item.id,
                                        part: item.part,
                                        paragraphIndex: item.paragraph_index,
                                        containerText: item.container_text,
                                        start: item.start,
                                        end: item.end,
                                        decision: byId.has(item.id)
                                            ? byId.get(item.id)!.accepted
                                                ? "accepted"
                                                : "rejected"
                                            : "pending",
                                        selected: shown?.id === item.id,
                                        text: item.text,
                                    }))}
                                    onReviewSelect={setSelected}
                                />
                            )
                        )}
                    </div>
                    <div className="bg-surface min-w-0 space-y-3 rounded-xl p-3">
                        <p>
                            Осталось решений: {pending.length} из {proposals.length}. Принятие
                            предложения не подтверждает документ.
                        </p>
                        {shown && (
                            <article className="border-border space-y-2 rounded-xl border p-3">
                                <p className="text-muted text-sm">
                                    {shown.part} ·{" "}
                                    {LABEL_CATALOGUE.find((item) => item.id === shown.label)?.title}
                                </p>
                                <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                                    {shown.container_text}
                                </p>
                                <strong>{shown.text}</strong>
                                <div className="flex flex-wrap gap-2">
                                    {([true, false] as const).map((accepted) => (
                                        <Button
                                            key={String(accepted)}
                                            isDisabled={locked}
                                            onPress={() =>
                                                void perform(async () => {
                                                    await save([
                                                        ...(document?.decisions.filter(
                                                            (item) => item.id !== shown.id,
                                                        ) ?? []),
                                                        {
                                                            ...shown,
                                                            accepted,
                                                            review_kind: "automatic",
                                                        },
                                                    ]);
                                                    setSelected(
                                                        pending.find((item) => item.id !== shown.id)
                                                            ?.id ?? null,
                                                    );
                                                })
                                            }
                                        >
                                            {accepted ? "Принять" : "Отклонить"}
                                        </Button>
                                    ))}
                                    {byId.has(shown.id) && (
                                        <Button
                                            isDisabled={locked}
                                            onPress={() =>
                                                void perform(() =>
                                                    save(
                                                        document.decisions.filter(
                                                            (item) => item.id !== shown.id,
                                                        ),
                                                    ),
                                                )
                                            }
                                        >
                                            Отменить решение
                                        </Button>
                                    )}
                                </div>
                            </article>
                        )}
                        <details>
                            <summary>Предложения и сохранённые решения</summary>
                            <ul>
                                {proposals.map((item) => (
                                    <li key={item.id}>
                                        <button
                                            className="p-2 text-left"
                                            onClick={() => setSelected(item.id)}
                                        >
                                            {byId.has(item.id)
                                                ? byId.get(item.id)!.accepted
                                                    ? "✓"
                                                    : "×"
                                                : "○"}{" "}
                                            {item.text}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </details>
                        <details>
                            <summary>Все части документа · ручное выделение пропуска</summary>
                            <p className="text-muted">
                                Выделите фрагмент в нужном поле. Колонтитулы и свойства показаны
                                отдельно.
                            </p>
                            <label>
                                Тип данных{" "}
                                <select
                                    value={label}
                                    onChange={(event) => setLabel(event.target.value)}
                                >
                                    {LABEL_CATALOGUE.filter((item) =>
                                        document.selected_types.includes(item.id),
                                    ).map((item) => (
                                        <option key={item.id} value={item.id}>
                                            {item.title}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {document.review.blocks.map((block, index) => (
                                <div key={`${block.part}:${block.container_index}`}>
                                    <p className="text-muted text-xs">
                                        {block.part} · участок {index + 1}
                                    </p>
                                    <textarea
                                        className="border-border w-full rounded border p-2"
                                        aria-label={`Участок ${index + 1}`}
                                        value={block.text}
                                        readOnly
                                        onSelect={(event) => {
                                            const target = event.currentTarget;
                                            const start = Array.from(
                                                block.text.slice(0, target.selectionStart),
                                            ).length;
                                            const end = Array.from(
                                                block.text.slice(0, target.selectionEnd),
                                            ).length;
                                            setManualSelection(
                                                end > start &&
                                                    !locked &&
                                                    (block.paragraph_index !== null ||
                                                        block.category === "cell")
                                                    ? { block, start, end }
                                                    : null,
                                            );
                                        }}
                                    />
                                </div>
                            ))}
                            {manualSelection && (
                                <div className="space-y-2 rounded-xl border p-3">
                                    <p>
                                        Будет замаскировано:{" "}
                                        <strong>
                                            {codePointSlice(
                                                manualSelection.block.text,
                                                manualSelection.start,
                                                manualSelection.end,
                                            )}
                                        </strong>
                                    </p>
                                    <Button
                                        isDisabled={locked || document.selected_types.length === 0}
                                        onPress={() => {
                                            const { block, start, end } = manualSelection;
                                            const item = {
                                                id: `manual-${crypto.randomUUID()}`,
                                                ...block,
                                                container_text: block.text,
                                                label: document.selected_types.includes(label)
                                                    ? label
                                                    : document.selected_types[0],
                                                text: codePointSlice(block.text, start, end),
                                                start,
                                                end,
                                                node_ranges: [],
                                                mask_ranges: [],
                                                accepted: true,
                                                review_kind: "manual" as const,
                                            };
                                            void perform(() => save([...document.decisions, item]));
                                        }}
                                    >
                                        Добавить маску
                                    </Button>
                                    <Button onPress={() => setManualSelection(null)}>
                                        Отменить выделение
                                    </Button>
                                </div>
                            )}
                        </details>
                    </div>
                </div>
            )}
            {document && (
                <footer className="bg-surface flex flex-wrap items-center gap-3 rounded-xl p-3">
                    {document.state === "ready" && (
                        <>
                            <p className="text-muted text-sm">
                                {proposals.length
                                    ? "Подтверждение создаёт и проверяет итоговый файл. Любая правка снимает подтверждение."
                                    : "Совпадений нет. Это не гарантия отсутствия чувствительных данных. Проверьте все части документа."}
                            </p>
                            <Button
                                isDisabled={locked || pending.length > 0}
                                onPress={() =>
                                    void perform(async () => {
                                        await officeRequest(
                                            `documents/${document.id}/confirm`,
                                            jsonRequest({
                                                revision: document.revision,
                                                allow_no_matches: proposals.length === 0,
                                            }),
                                        );
                                        setDocument(
                                            await officeRequest(`documents/${document.id}`),
                                        );
                                    })
                                }
                            >
                                {proposals.length
                                    ? "Подтвердить документ"
                                    : "Подтвердить документ без совпадений"}
                            </Button>
                        </>
                    )}
                    {document.state === "confirmed" && (
                        <>
                            <p className="text-warning text-sm">
                                {keyRequested
                                    ? "Проверьте, что ключ действительно сохранён. Без него восстановление оригинала невозможно."
                                    : "Сначала сохраните ключ отдельно. Без сохранённого ключа восстановление оригинала невозможно."}
                            </p>
                            <Button
                                onPress={() =>
                                    void perform(async () => {
                                        await downloadOffice(
                                            `documents/${document.id}/keys`,
                                            "keys.yaml",
                                        );
                                        setKeyRequested(true);
                                    })
                                }
                            >
                                Скачать ключ
                            </Button>
                            <Button
                                onPress={() =>
                                    void perform(() =>
                                        downloadOffice(
                                            `documents/${document.id}/result`,
                                            spreadsheet ? "document.xlsx" : "document.docx",
                                        ),
                                    )
                                }
                            >
                                Скачать документ
                            </Button>
                            <Button
                                onPress={() =>
                                    void perform(async () => {
                                        await downloadOffice(
                                            `documents/${document.id}/archive`,
                                            "document-and-keys.zip",
                                        );
                                        setKeyRequested(true);
                                    })
                                }
                            >
                                ZIP с документом и ключом
                            </Button>
                            <Button
                                isDisabled={busy}
                                onPress={() =>
                                    void perform(async () => {
                                        if (!printHost.current) return;
                                        printController.current?.abort();
                                        const controller = new AbortController();
                                        printController.current = controller;
                                        await printOfficeResult(
                                            document.id,
                                            spreadsheet,
                                            printHost.current,
                                            controller.signal,
                                        );
                                    })
                                }
                            >
                                Распечатать
                            </Button>
                            <p className="text-muted text-xs">
                                ZIP содержит чувствительный ключ. Перед передачей документа
                                извлеките и сохраните ключ отдельно.
                            </p>
                            <Button
                                onPress={() => {
                                    openReviewEmail(
                                        spreadsheet ? "XLSX" : "DOCX",
                                        document.filename,
                                        spreadsheet ? "document.xlsx" : "document.docx",
                                    );
                                    void perform(() =>
                                        downloadOffice(
                                            `documents/${document.id}/result`,
                                            spreadsheet ? "document.xlsx" : "document.docx",
                                        ),
                                    );
                                }}
                            >
                                Переслать
                            </Button>
                        </>
                    )}
                    <Button
                        variant="tertiary"
                        isDisabled={busy}
                        onPress={() =>
                            void perform(async () => {
                                const result = await officeRequest<{ deletion_pending: boolean }>(
                                    `documents/${document.id}`,
                                    { method: "DELETE" },
                                );
                                if (result.deletion_pending)
                                    setError(
                                        "Доступ отозван. Обработчик завершает удаление временных копий.",
                                    );
                                else onBack();
                            })
                        }
                    >
                        Удалить сейчас
                    </Button>
                    <p className="text-muted text-xs">
                        Хранение — 24 часа от загрузки. Срок не продлевается при открытии.
                    </p>
                </footer>
            )}
            <div
                ref={printHost}
                className="fixed top-0 -left-[10000px] h-px w-px overflow-hidden"
                aria-hidden="true"
            />
        </section>
    );
}
