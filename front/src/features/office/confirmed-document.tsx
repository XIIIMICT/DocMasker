"use client";

import { useEffect, useRef, useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { AcceptedProposalsToggle } from "@/features/masking/accepted-proposals-toggle";
import { openReviewEmail } from "@/features/masking/review-email";
import { XlsxRangeEditor } from "@/features/masking/xlsx-range-editor";
import type { Profile } from "@/features/protection/download";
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
import { CellMatches } from "./cell-matches";
import { OfficeProgress } from "./office-progress";
import { printOfficeResult } from "./print-result";
import { OfficeSpreadsheet } from "./spreadsheet-preview";

/** Server revisions own decisions and downloads; browser state is presentation only. */
export function ConfirmedDocument({
    file,
    strict = false,
    documentId,
    profile = "basic",
    onReady,
    onBack,
}: {
    strict?: boolean;
    file?: File;
    documentId?: string;
    profile?: Profile;
    onReady?: (id: string) => void;
    onBack: () => void;
}) {
    const [document, setDocument] = useState<OfficeDocument | null>(null);
    const [source, setSource] = useState<Blob | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [selectedSheet, setSelectedSheet] = useState("");
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const [editingRange, setEditingRange] = useState<string | null>(null);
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
    const routeAfterConfirmation = useRef(false);
    useEffect(() => {
        if (document?.state === "confirmed" && routeAfterConfirmation.current && onReady) {
            routeAfterConfirmation.current = false;
            onReady(document.id);
        }
    }, [document?.state, document?.id, onReady]);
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
        form.append("processing_profile", strict ? "strict" : profile);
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
    const automaticIds = new Set(automatic.map((item) => item.id));
    const proposals = [
        ...automatic,
        ...(document?.decisions.filter(
            (item) => item.review_kind === "manual" && !automaticIds.has(item.id),
        ) ?? []),
    ];
    const byId = new Map(document?.decisions.map((item) => [item.id, item]));
    const spreadsheet = document?.kind === "xlsx" || document?.kind === "xlsm";
    const wordDocument = document?.kind === "docx" || document?.kind === "rtf";
    const sheets = document?.review?.sheets;
    const activeSheet =
        sheets?.find((sheet) => sheet.name === selectedSheet)?.name ?? sheets?.[0]?.name;
    const sheetPrefix = activeSheet ? `${activeSheet}!` : null;
    const onActiveSheet = (part: string) =>
        !spreadsheet ||
        sheetPrefix === null ||
        part.slice(0, part.lastIndexOf("!") + 1) === sheetPrefix;
    const visibleProposals = proposals.filter((item) => onActiveSheet(item.part));
    const pending = proposals.filter((item) => !byId.has(item.id));
    const visiblePending = pending.filter((item) => onActiveSheet(item.part));
    const shown =
        visibleProposals.find((item) => item.id === selected) ??
        visiblePending[0] ??
        visibleProposals[0];
    const manualMasks = [...byId.values()].filter(
        (item) => item.accepted && item.review_kind === "manual",
    );
    function superseded(item: (typeof proposals)[number]) {
        return (
            byId.get(item.id)?.accepted === false &&
            manualMasks.some(
                (mask) =>
                    mask.part === item.part &&
                    mask.container_index === item.container_index &&
                    mask.start < item.end &&
                    item.start < mask.end,
            )
        );
    }
    const groupKey = (item: (typeof proposals)[number]) =>
        JSON.stringify(
            automaticIds.has(item.id) &&
                !superseded(item) &&
                (spreadsheet || (wordDocument && item.label !== "amount"))
                ? [item.label, item.text]
                : [item.id],
        );
    const proposalGroups = new Map<string, typeof proposals>();
    const acceptedGroups = new Map<string, (typeof proposals)[number]>();
    for (const item of proposals) {
        const key = groupKey(item);
        const group = proposalGroups.get(key);
        if (group) group.push(item);
        else proposalGroups.set(key, [item]);
        if (
            byId.get(item.id)?.accepted &&
            (!acceptedGroups.has(key) || (spreadsheet && onActiveSheet(item.part)))
        )
            acceptedGroups.set(key, item);
    }
    const copies = shown ? (proposalGroups.get(groupKey(shown)) ?? [shown]) : [];
    const containerMatches = shown
        ? visibleProposals
              .filter(
                  (item) =>
                      item.part === shown.part &&
                      item.container_index === shown.container_index &&
                      item.container_text === shown.container_text,
              )
              .sort((a, b) => a.start - b.start || b.end - a.end)
        : [];
    function selectProposal(item: (typeof proposals)[number]) {
        setEditingRange(null);
        if (spreadsheet) setSelectedSheet(item.part.slice(0, item.part.lastIndexOf("!")));
        if (byId.get(item.id)?.accepted) setAcceptedExpanded(true);
        setSelected(item.id);
        setManualSelection(null);
    }
    function decide(items: typeof proposals, accepted: boolean | null) {
        if (!document || items.length === 0) return;
        const ids = new Set(items.map((item) => item.id));
        const kept = document.decisions.filter((item) => !ids.has(item.id));
        void perform(async () => {
            await save([
                ...kept,
                ...(accepted === null
                    ? []
                    : items.map((item): OfficeDecision => ({
                          ...item,
                          accepted,
                          review_kind: automaticIds.has(item.id) ? "automatic" : "manual",
                      }))),
            ]);
            setSelected(null);
            setAcceptedExpanded(false);
        });
    }
    function acceptPending(items: typeof pending) {
        decide(items, true);
    }
    function addManualMask(
        block: OfficeBlock,
        start: number,
        end: number,
        type: string,
        edited: (typeof proposals)[number] | null,
    ) {
        if (!document) return;
        const previous = document.decisions.filter((item) => item.id !== edited?.id);
        if (edited && automaticIds.has(edited.id))
            previous.push({ ...edited, accepted: false, review_kind: "automatic" });
        const item: OfficeDecision = {
            id: `manual-${crypto.randomUUID()}`,
            ...block,
            container_text: block.text,
            label: type,
            text: codePointSlice(block.text, start, end),
            start,
            end,
            node_ranges: [],
            mask_ranges: [],
            accepted: true,
            review_kind: "manual",
        };
        void perform(async () => {
            await save([...previous, item]);
            setEditingRange(null);
            if (spreadsheet || edited) setSelected(item.id);
        });
    }
    const editableBlock = shown
        ? document?.review?.blocks.find(
              (block) =>
                  block.part === shown.part &&
                  block.container_index === shown.container_index &&
                  block.text === shown.container_text &&
                  (spreadsheet ? block.category === "cell" : block.paragraph_index !== null),
          )
        : undefined;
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
    const failed = document?.state === "error";
    const canRestart =
        document &&
        document.error_code !== "unsupported_word_field" &&
        ["found", "error", "cancelled"].includes(document.state);
    return (
        <section
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto p-3"
            aria-label="Серверное подтверждение Office"
        >
            <header className="bg-surface flex flex-wrap items-center justify-between gap-3 rounded-xl p-3">
                <div className="min-w-0 flex-1 basis-64">
                    <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
                        {document?.filename ?? "Сохранённая проверка"}
                    </h1>
                    <p role="status">
                        {statusLabel[document?.state ?? "queued"]}
                        {document?.decisions.length
                            ? ` · Сохранено решений: ${document.decisions.length}`
                            : null}
                    </p>
                </div>
                <div
                    className="flex max-w-full flex-wrap items-center gap-2"
                    role="group"
                    aria-label="Действия с документом"
                >
                    <Button variant="tertiary" onPress={onBack}>
                        Назад к документам
                    </Button>
                    {document && (
                        <Button
                            variant="tertiary"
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
                    {canRestart && (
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
                            {failed ? "Повторить обработку" : "Запустить обработку"}
                        </Button>
                    )}
                </div>
            </header>
            <OfficeProgress
                status={document?.state ?? "queued"}
                processing={document?.processing}
                remaining={pending.length}
            />
            {error && (
                <p role="alert" className="text-danger">
                    {error}
                </p>
            )}
            {failed && (
                <div
                    role="alert"
                    className="border-danger/25 bg-danger/5 space-y-2 rounded-xl border p-3"
                >
                    <p>{officeFailureMessage(document.error_code)}</p>
                    {document.error_code === "formula_target" && (
                        <p>
                            {document.locations
                                ?.map((item) => `Лист ${item.sheet_index}, ${item.cell}`)
                                .join("; ")}{" "}
                            Отмените эту замену перед повторным подтверждением.
                        </p>
                    )}
                </div>
            )}
            {document?.kind === "xlsm" && (
                <p className="text-warning">
                    На выходе XLSX без VBA. Точный исходный XLSM, включая макросы, возвращается
                    только отдельным ключом.
                </p>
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
                                activeSheet={activeSheet ?? ""}
                                onSheetChange={(sheet) => {
                                    setSelectedSheet(sheet);
                                    setSelected(null);
                                    setManualSelection(null);
                                }}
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
                                    onReviewSelect={(id) => {
                                        const item = proposals.find(
                                            (proposal) => proposal.id === id,
                                        );
                                        if (item) selectProposal(item);
                                    }}
                                />
                            )
                        )}
                    </div>
                    <div className="bg-surface min-h-0 min-w-0 space-y-3 overflow-y-auto rounded-xl p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p aria-live="polite">
                                {spreadsheet && activeSheet && <strong>{activeSheet} · </strong>}
                                Осталось решений: {visiblePending.length} из{" "}
                                {visibleProposals.length}
                                {spreadsheet && pending.length !== visiblePending.length && (
                                    <span className="text-muted">
                                        {" "}
                                        · В книге осталось {pending.length}
                                    </span>
                                )}
                            </p>
                            {(spreadsheet || wordDocument) &&
                                document.state === "ready" &&
                                pending.length > 0 && (
                                    <div className="flex flex-wrap gap-2">
                                        {spreadsheet &&
                                            visiblePending.length > 0 &&
                                            (sheets?.length ?? 0) > 1 && (
                                                <Button
                                                    variant="tertiary"
                                                    isDisabled={locked}
                                                    onPress={() => acceptPending(visiblePending)}
                                                >
                                                    Принять на листе ({visiblePending.length})
                                                </Button>
                                            )}
                                        <Button
                                            variant="secondary"
                                            isDisabled={locked}
                                            onPress={() => acceptPending(pending)}
                                        >
                                            {spreadsheet ? "Принять во всей книге" : "Принять всё"}{" "}
                                            ({pending.length})
                                        </Button>
                                    </div>
                                )}
                        </div>
                        {acceptedGroups.size > 0 && (
                            <div className="review-accepted-stack">
                                <AcceptedProposalsToggle
                                    count={acceptedGroups.size}
                                    expanded={acceptedExpanded}
                                    onToggle={() => setAcceptedExpanded(!acceptedExpanded)}
                                />
                                {acceptedExpanded && (
                                    <ul className="max-h-64 overflow-auto">
                                        {Array.from(acceptedGroups.values(), (item) => (
                                            <li key={item.id}>
                                                <button
                                                    className="w-full p-2 text-left"
                                                    onClick={() => selectProposal(item)}
                                                >
                                                    {item.text} · {item.part}
                                                    <span className="text-muted block text-xs">
                                                        Принято вхождений:{" "}
                                                        {
                                                            proposalGroups
                                                                .get(groupKey(item))
                                                                ?.filter(
                                                                    (match) =>
                                                                        byId.get(match.id)
                                                                            ?.accepted,
                                                                ).length
                                                        }
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        )}
                        {shown && (
                            <article className="border-border space-y-2 rounded-xl border p-3">
                                <p className="text-muted text-sm">
                                    {shown.part} ·{" "}
                                    {LABEL_CATALOGUE.find((item) => item.id === shown.label)?.title}
                                </p>
                                <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">
                                    {spreadsheet ? (
                                        <CellMatches
                                            value={shown.container_text}
                                            matches={containerMatches}
                                            selectedId={shown.id}
                                            decisions={byId}
                                            onSelect={selectProposal}
                                        />
                                    ) : (
                                        shown.container_text
                                    )}
                                </p>
                                <strong className="[overflow-wrap:anywhere]">{shown.text}</strong>
                                {copies.length > 1 && (
                                    <p className="text-muted text-sm">
                                        Вхождений {spreadsheet ? "в книге" : "в документе"}:{" "}
                                        {copies.length}. Решение применяется ко всем.
                                    </p>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    {([true, false] as const).map((accepted) => (
                                        <Button
                                            key={String(accepted)}
                                            isDisabled={locked || (accepted && superseded(shown))}
                                            onPress={() => decide(copies, accepted)}
                                        >
                                            {accepted ? "Принять" : "Отклонить"}
                                        </Button>
                                    ))}
                                    {editableBlock && (
                                        <Button
                                            variant="tertiary"
                                            isDisabled={locked}
                                            onPress={() => setEditingRange(shown.id)}
                                        >
                                            {spreadsheet
                                                ? "Уточнить фрагмент в ячейке"
                                                : "Изменить фрагмент"}
                                        </Button>
                                    )}
                                    {byId.has(shown.id) && !superseded(shown) && (
                                        <Button
                                            isDisabled={locked}
                                            onPress={() => decide(copies, null)}
                                        >
                                            Отменить решение
                                        </Button>
                                    )}
                                </div>
                            </article>
                        )}
                        {shown && editableBlock && editingRange === shown.id && !locked && (
                            <XlsxRangeEditor
                                value={editableBlock.text}
                                range={shown}
                                neighbors={containerMatches.filter(
                                    (item) =>
                                        item.id !== shown.id &&
                                        byId.get(item.id)?.accepted !== false,
                                )}
                                onSave={({ start, end }) =>
                                    addManualMask(editableBlock, start, end, shown.label, shown)
                                }
                                onClose={() => setEditingRange(null)}
                            />
                        )}
                        <details>
                            <summary>Предложения и сохранённые решения</summary>
                            <ul>
                                {visibleProposals
                                    .filter((item) => !byId.get(item.id)?.accepted)
                                    .map((item) => (
                                        <li key={item.id}>
                                            <button
                                                className="p-2 text-left"
                                                onClick={() => selectProposal(item)}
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
                            <summary>
                                {spreadsheet && activeSheet
                                    ? "Текущий лист"
                                    : "Все части документа"}
                                {" · ручное выделение пропуска"}
                            </summary>
                            <p className="text-muted">
                                Выделите фрагмент в нужном поле.
                                {!spreadsheet && " Колонтитулы и свойства показаны отдельно."}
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
                            {document.review.blocks
                                .filter((block) => onActiveSheet(block.part))
                                .map((block, index) => (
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
                                            addManualMask(
                                                block,
                                                start,
                                                end,
                                                document.selected_types.includes(label)
                                                    ? label
                                                    : document.selected_types[0],
                                                null,
                                            );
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
                                    ? pending.length
                                        ? "Чтобы подтвердить документ, примите или отклоните оставшиеся предложения."
                                        : "Подтверждение создаёт и проверяет итоговый файл. Любая правка снимает подтверждение."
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
                                        routeAfterConfirmation.current = true;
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
                                            undefined,
                                            document.download_profile,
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
                            {[false, true].map((encryptZip) => (
                                <Button
                                    key={String(encryptZip)}
                                    variant={encryptZip ? "secondary" : "primary"}
                                    isDisabled={busy}
                                    onPress={() =>
                                        void perform(async () => {
                                            await downloadOffice(
                                                `documents/${document.id}/archive`,
                                                "document-and-keys.zip",
                                                undefined,
                                                document.download_profile,
                                                encryptZip,
                                            );
                                            setKeyRequested(true);
                                        })
                                    }
                                >
                                    {encryptZip
                                        ? "Скачать ZIP с паролем"
                                        : "ZIP с документом и ключом"}
                                </Button>
                            ))}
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
                        Хранение — 2 часа от загрузки. Срок не продлевается при открытии.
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
