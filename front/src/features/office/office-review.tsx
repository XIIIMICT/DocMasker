"use client";

import { Button, Input, TextArea } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { downloadBlob } from "@/features/masking/result-download";
import { strongerProfile, type ProtectionProfile } from "@/features/protection/profile";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

import {
    officeArtifact,
    type Block,
    type Decision,
    type OfficeDocument,
    type Proposal,
} from "./api";

import "./office-review.css";

function blockKey(block: Pick<Block, "part" | "container_index">) {
    return `${block.part}:${block.container_index}`;
}
function blockName(block: Block) {
    if (block.sheet && block.cell)
        return `${block.sheet} · ${block.cell}${block.hidden ? " · скрытая ячейка" : ""}`;
    if (block.part.includes("header")) return "Верхний колонтитул";
    if (block.part.includes("footer")) return "Нижний колонтитул";
    if (block.category === "core_properties") return "Свойства документа";
    return "Документ";
}
// The textarea caret is a UTF-16 offset; the backend validates ranges in
// code points at grapheme boundaries. Count the code points before the caret.
function points(text: string, offset: number) {
    return Array.from(text.slice(0, offset)).length;
}
const REFUSAL_TEXT: Record<string, string> = {
    formula_target: "Используется формулой. Маскировка недоступна.",
    unsupported_formula: "Формула не поддерживается. Маскировка недоступна.",
    marker_collision: "Совпадает с маркером замены. Маскировка недоступна.",
};
function refusal(item: Proposal) {
    if (!item.rejection_reason) return null;
    return REFUSAL_TEXT[item.rejection_reason] ?? "Маскировка этого фрагмента недоступна.";
}

export function OfficeReview({
    document,
    busy,
    error,
    onSave,
    onConfirm,
    onClose,
    onCancel,
    requestPassword,
    protection = "basic",
}: {
    document: OfficeDocument;
    busy: boolean;
    error: string;
    onSave: (decisions: Decision[]) => Promise<void>;
    onConfirm: (allowNoMatches: boolean) => Promise<void>;
    onClose: () => void;
    onCancel: () => Promise<void>;
    requestPassword?: (minimum: number) => Promise<string>;
    protection?: ProtectionProfile;
}) {
    const heading = useRef<HTMLHeadingElement>(null);
    const printHost = useRef<HTMLDivElement>(null);
    const printController = useRef<AbortController | null>(null);
    const [query, setQuery] = useState("");
    const [selectedKey, setSelectedKey] = useState("");
    const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
    const [label, setLabel] = useState(document.profile_snapshot.attribute_ids[0] ?? "person");
    const [noMatches, setNoMatches] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [downloadError, setDownloadError] = useState("");
    const [printing, setPrinting] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const review = document.review;
    const blocks = review?.blocks ?? [];
    const proposals = review?.proposals ?? [];
    const decisions = document.decisions;
    const byId = useMemo(() => new Map(decisions.map((item) => [item.id, item])), [decisions]);
    const queryText = query.trim().toLocaleLowerCase();
    const filtered = proposals.filter(
        (item) =>
            !queryText ||
            [item.text, item.label, item.sheet ?? "", item.cell ?? ""].some((value) =>
                value.toLocaleLowerCase().includes(queryText),
            ),
    );
    const matchedBlocks = blocks.filter(
        (block) =>
            !queryText ||
            [block.text, block.sheet ?? "", block.cell ?? ""].some((value) =>
                value.toLocaleLowerCase().includes(queryText),
            ),
    );
    const selected =
        blocks.find((item) => blockKey(item) === selectedKey) ?? matchedBlocks[0] ?? blocks[0];
    const pending = proposals.filter((item) => !byId.has(item.id));
    const accepted = decisions.filter((item) => item.accepted).length;
    const rejected = decisions.length - accepted;
    const working = busy || ["queued", "processing", "read"].includes(document.state);
    const complete = document.state === "confirmed";
    const noFindings = proposals.length === 0 && decisions.length === 0;

    useEffect(() => {
        heading.current?.focus();
    }, []);
    useEffect(
        () => () => printController.current?.abort(),
        [document.id, document.revision, document.state],
    );
    function moveTo(item: Proposal) {
        setSelectedKey(blockKey(item));
        setSelection(null);
    }
    function decide(item: Proposal, acceptedValue: boolean) {
        const next = decisions.filter((value) => value.id !== item.id);
        void onSave([...next, { id: item.id, accepted: acceptedValue }]);
    }
    function bulk(acceptedValue: boolean) {
        const allowed = filtered.filter((item) => !(acceptedValue && item.formula_target));
        const ids = new Set(allowed.map((item) => item.id));
        void onSave([
            ...decisions.filter((item) => !ids.has(item.id)),
            ...allowed.map((item) => ({ id: item.id, accepted: acceptedValue })),
        ]);
    }
    function addManual() {
        if (!selected || !selection || selection.start >= selection.end) return;
        const text = [...selected.text].slice(selection.start, selection.end).join("");
        const manual: Decision = {
            id: `manual-${crypto.randomUUID()}`,
            review_kind: "manual",
            accepted: true,
            part: selected.part,
            container_index: selected.container_index,
            label,
            start: selection.start,
            end: selection.end,
            text,
        };
        void onSave([...decisions, manual]);
        setSelection(null);
    }
    async function download(kind: "result" | "keys") {
        setDownloadError("");
        try {
            const blob = await officeArtifact(document.id, kind);
            const extension =
                document.kind === "xlsx" || document.kind === "xlsm" ? "xlsx" : "docx";
            downloadBlob(
                blob,
                kind === "result"
                    ? `документ (замаскированный).${extension}`
                    : "ключи демаскировки.yaml",
            );
        } catch (cause) {
            setDownloadError(cause instanceof Error ? cause.message : "Не удалось скачать файл.");
        }
    }

    async function print() {
        if (!printHost.current || printing) return;
        printController.current?.abort();
        const controller = new AbortController();
        printController.current = controller;
        setPrinting(true);
        setDownloadError("");
        try {
            const { printOfficeResult } = await import("./print-result");
            await printOfficeResult(
                document.id,
                document.kind === "xlsx" || document.kind === "xlsm",
                printHost.current,
                controller.signal,
            );
        } catch (cause) {
            if (!controller.signal.aborted)
                setDownloadError(
                    cause instanceof Error ? cause.message : "Не удалось подготовить печать.",
                );
        } finally {
            if (printController.current === controller) setPrinting(false);
        }
    }

    const minimumProfile = strongerProfile(protection, document.processing_profile ?? "basic");
    const minimumPassword = minimumProfile === "strict" ? 12 : 8;

    async function downloadProtectedKeys() {
        if (!requestPassword || protecting) return;
        setProtecting(true);
        setDownloadError("");
        try {
            const password = await requestPassword(minimumPassword);
            const blob = await officeArtifact(document.id, "keys");
            const { protectKeys } = await import("@/features/protection/crypto");
            downloadBlob(
                await protectKeys(blob, password, minimumPassword),
                "ключи демаскировки.yaml",
            );
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setDownloadError(
                    cause instanceof Error ? cause.message : "Не удалось защитить ключи.",
                );
        } finally {
            setProtecting(false);
        }
    }

    async function downloadPair(encrypted: boolean) {
        const requirePassword = encrypted || minimumProfile !== "basic";
        if (protecting || (requirePassword && !requestPassword)) return;
        setProtecting(true);
        setDownloadError("");
        try {
            const password =
                requirePassword && requestPassword ? await requestPassword(minimumPassword) : null;
            const pair = await officeArtifact(document.id, "pair");
            const { makePairsArchive } = await import("@/features/protection/archive");
            downloadBlob(
                await makePairsArchive(
                    [pair],
                    password,
                    minimumPassword,
                    undefined,
                    encrypted || minimumProfile === "strict",
                ),
                "комплект документа и ключей.zip",
            );
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setDownloadError(
                    cause instanceof Error ? cause.message : "Не удалось подготовить комплект.",
                );
        } finally {
            setProtecting(false);
        }
    }

    return (
        <section
            className="office-review"
            aria-label="Проверка документа"
            onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    onClose();
                }
            }}
        >
            <header className="office-review__heading">
                <div>
                    <h1 ref={heading} tabIndex={-1}>
                        Проверка документа
                    </h1>
                    <p>
                        {document.kind.toUpperCase()} · Версия {document.revision}
                    </p>
                    <p>
                        Профиль обработки:{" "}
                        {
                            { basic: "базовый", enhanced: "повышенный", strict: "строгий" }[
                                document.processing_profile ?? "basic"
                            ]
                        }
                        . Выбор выше применяется к новым документам.
                    </p>
                </div>
                <div className="office-review__actions">
                    <Button variant="tertiary" onPress={onClose}>
                        К исходному документу
                    </Button>
                    {!confirmDelete ? (
                        <Button variant="ghost" onPress={() => setConfirmDelete(true)}>
                            Удалить проверку
                        </Button>
                    ) : (
                        <>
                            <span role="alert">Удалить проверку и результат?</span>
                            <Button variant="danger" onPress={() => void onCancel()}>
                                Удалить
                            </Button>
                            <Button variant="tertiary" onPress={() => setConfirmDelete(false)}>
                                Отмена
                            </Button>
                        </>
                    )}
                </div>
            </header>
            {working ? (
                <div className="office-review__progress" role="status">
                    <span>
                        {document.processing?.operation === "confirm"
                            ? "Подготавливаем документ"
                            : "Анализируем документ"}
                    </span>
                    <progress
                        aria-label="Обработка документа"
                        max={100}
                        value={document.processing?.progress ?? 0}
                    />
                    <span>{document.processing?.progress ?? 0}%</span>
                </div>
            ) : null}
            {error || document.error_detail || downloadError ? (
                <p className="office-review__error" role="alert">
                    {error || document.error_detail || downloadError}
                </p>
            ) : null}
            {document.kind === "docx" ? (
                <p className="office-review__hint">
                    При подтверждении будут удалены комментарии и история изменений.
                </p>
            ) : null}
            {document.kind === "rtf" ? (
                <p className="office-review__hint">
                    Растровые изображения будут удалены. Результат сохранится как DOCX.
                </p>
            ) : null}
            {document.kind === "xlsm" ? (
                <p className="office-review__hint">
                    Макросы будут удалены из результата, но сохранятся в восстановленном оригинале.
                </p>
            ) : null}
            {review ? (
                <>
                    <div className="office-review__summary" role="status">
                        <span>
                            Осталось проверить {pending.length} из {proposals.length}
                        </span>
                        <span>
                            Принято {accepted} · Отклонено {rejected}
                        </span>
                    </div>
                    <div className="office-review__grid">
                        <section className="office-review__pane" aria-label="Исходный документ">
                            <h2>Исходный документ</h2>
                            <Input
                                aria-label="Поиск по документу"
                                placeholder="Поиск по документу"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                            <label className="office-review__select">
                                Фрагмент документа
                                <select
                                    value={selected ? blockKey(selected) : ""}
                                    onChange={(event) => {
                                        setSelectedKey(event.target.value);
                                        setSelection(null);
                                    }}
                                >
                                    {matchedBlocks.slice(0, 500).map((block) => (
                                        <option key={blockKey(block)} value={blockKey(block)}>
                                            {blockName(block)} · {block.text.slice(0, 90)}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {matchedBlocks.length > 500 ? (
                                <p>Показаны первые 500 фрагментов. Уточните поиск.</p>
                            ) : null}
                            {selected ? (
                                <>
                                    <TextArea
                                        aria-label="Текст выбранного фрагмента"
                                        readOnly
                                        value={selected.text}
                                        onSelect={(event) => {
                                            const area = event.currentTarget;
                                            const start = points(
                                                selected.text,
                                                area.selectionStart,
                                            );
                                            const end = points(selected.text, area.selectionEnd);
                                            setSelection(end > start ? { start, end } : null);
                                        }}
                                    />
                                    <p className="office-review__hint">
                                        {selected.formula_target
                                            ? "Эта ячейка используется формулой. Её маскировка заблокирована."
                                            : "Выделите фрагмент, чтобы добавить маску вручную."}
                                    </p>
                                    <div className="office-review__actions">
                                        <label className="office-review__select">
                                            Тип данных
                                            <select
                                                value={label}
                                                onChange={(event) => setLabel(event.target.value)}
                                            >
                                                {LABEL_CATALOGUE.filter((item) =>
                                                    document.profile_snapshot.attribute_ids.includes(
                                                        item.id,
                                                    ),
                                                ).map((item) => (
                                                    <option key={item.id} value={item.id}>
                                                        {item.title}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <Button
                                            size="sm"
                                            isDisabled={
                                                working || !selection || !!selected.formula_target
                                            }
                                            onPress={addManual}
                                        >
                                            Добавить маску
                                        </Button>
                                    </div>
                                </>
                            ) : (
                                <p>Текстовых фрагментов не найдено.</p>
                            )}
                        </section>
                        <section className="office-review__pane" aria-label="Найденные фрагменты">
                            <div className="office-review__row">
                                <h2>Найденные фрагменты</h2>
                                <span>
                                    {filtered.length} из {proposals.length}
                                </span>
                            </div>
                            <div className="office-review__actions">
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isDisabled={working || !filtered.length}
                                    onPress={() => bulk(true)}
                                >
                                    Принять показанные
                                </Button>
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isDisabled={working || !filtered.length}
                                    onPress={() => bulk(false)}
                                >
                                    Отклонить показанные
                                </Button>
                            </div>
                            <div className="office-review__candidates">
                                {filtered.map((item) => {
                                    const decision = byId.get(item.id);
                                    const refused = refusal(item);
                                    const title =
                                        LABEL_CATALOGUE.find((entry) => entry.id === item.label)
                                            ?.title ?? item.label;
                                    return (
                                        <article className="office-review__candidate" key={item.id}>
                                            <button
                                                type="button"
                                                className="office-review__candidate-text"
                                                onClick={() => moveTo(item)}
                                            >
                                                <strong>{item.text}</strong>
                                                <span>
                                                    {title}
                                                    {item.sheet
                                                        ? ` · ${item.sheet} · ${item.cell}`
                                                        : ""}
                                                    {item.hidden ? " · скрытая ячейка" : ""}
                                                </span>
                                            </button>
                                            {refused ? <p>{refused}</p> : null}
                                            <div className="office-review__actions">
                                                <Button
                                                    size="sm"
                                                    variant={
                                                        decision?.accepted ? "primary" : "secondary"
                                                    }
                                                    aria-pressed={decision?.accepted === true}
                                                    isDisabled={working || !!item.formula_target}
                                                    onPress={() => decide(item, true)}
                                                >
                                                    Принять
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant={
                                                        decision && !decision.accepted
                                                            ? "primary"
                                                            : "secondary"
                                                    }
                                                    aria-pressed={decision?.accepted === false}
                                                    isDisabled={working}
                                                    onPress={() => decide(item, false)}
                                                >
                                                    Отклонить
                                                </Button>
                                            </div>
                                        </article>
                                    );
                                })}
                                {decisions
                                    .filter((item) => item.review_kind === "manual")
                                    .map((item) => (
                                        <article className="office-review__candidate" key={item.id}>
                                            <strong>{item.text}</strong>
                                            <span>Добавлено вручную · {item.label}</span>
                                            <Button
                                                size="sm"
                                                variant="tertiary"
                                                isDisabled={working}
                                                onPress={() =>
                                                    void onSave(
                                                        decisions.filter(
                                                            (value) => value.id !== item.id,
                                                        ),
                                                    )
                                                }
                                            >
                                                Удалить маску
                                            </Button>
                                        </article>
                                    ))}
                                {!filtered.length ? (
                                    <p>
                                        {queryText
                                            ? "По запросу ничего не найдено."
                                            : "Автоматических совпадений нет."}
                                    </p>
                                ) : null}
                            </div>
                        </section>
                    </div>
                    <footer className="office-review__footer">
                        {noFindings ? (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={noMatches}
                                    onChange={(event) => setNoMatches(event.target.checked)}
                                />{" "}
                                Я проверил документ и подтверждаю обработку без совпадений
                            </label>
                        ) : null}
                        {complete ? (
                            <>
                                <p>
                                    Храните документ и ключи раздельно. Повторное сохранение
                                    документа может нарушить восстановление.
                                </p>
                                <div className="office-review__actions">
                                    <Button onPress={() => void download("result")}>
                                        Скачать документ
                                    </Button>
                                    {minimumProfile === "basic" ? (
                                        <Button
                                            variant="secondary"
                                            onPress={() => void download("keys")}
                                        >
                                            Скачать ключи
                                        </Button>
                                    ) : null}
                                    {requestPassword ? (
                                        <Button
                                            variant="secondary"
                                            isDisabled={working || protecting}
                                            onPress={() => void downloadProtectedKeys()}
                                        >
                                            {protecting
                                                ? "Защищаем ключи…"
                                                : "Скачать ключи с паролем"}
                                        </Button>
                                    ) : null}
                                    <Button
                                        variant="secondary"
                                        isDisabled={working || protecting}
                                        onPress={() => void downloadPair(false)}
                                    >
                                        Скачать комплект ZIP
                                    </Button>
                                    {requestPassword ? (
                                        <Button
                                            variant="secondary"
                                            isDisabled={working || protecting}
                                            onPress={() => void downloadPair(true)}
                                        >
                                            Скачать комплект ZIP с паролем
                                        </Button>
                                    ) : null}
                                    <Button
                                        variant="secondary"
                                        isDisabled={working || printing}
                                        onPress={() => void print()}
                                    >
                                        {printing ? "Подготавливаем печать…" : "Распечатать"}
                                    </Button>
                                </div>
                                <p className="office-review__hint">
                                    Комплект ZIP содержит ключи восстановления. Передавайте пароль
                                    отдельно; повторное сохранение документа может нарушить связь с
                                    ключами.
                                </p>
                                {document.kind === "xlsx" || document.kind === "xlsm" ? (
                                    <p className="office-review__hint">
                                        Печать Excel содержит видимые значения ячеек; оформление
                                        может отличаться от оригинала.
                                    </p>
                                ) : null}
                            </>
                        ) : (
                            <Button
                                isDisabled={
                                    working || !!pending.length || (noFindings && !noMatches)
                                }
                                onPress={() => void onConfirm(noMatches)}
                            >
                                Подтвердить и подготовить документ
                            </Button>
                        )}
                    </footer>
                </>
            ) : !working ? (
                <p>Анализ ещё не готов.</p>
            ) : null}
            <div ref={printHost} className="office-review__print-host" aria-hidden="true" />
        </section>
    );
}
