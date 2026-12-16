"use client";

import { ButtonGroup, Tabs, TextArea, Tooltip } from "@heroui/react";
import { type DragEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import {
    BatchRecoveryProgress,
    type BatchRecoveryState,
} from "@/features/masking/batch-recovery-progress";
import {
    entityPlaceholders,
    expandWordLeft,
    expandWordRight,
    mergeRanges,
    shrinkWordLeft,
    shrinkWordRight,
    type CorrectionSelection,
    type MaskedEntity,
    type TextRange,
} from "@/features/masking/corrections";
import { recoveryKeysFormat } from "@/features/masking/recovery-upload";
import {
    type DocxResult,
    type MaskedFileResult,
    type OfficeImports,
    LEGACY_OFFICE_IMPORTS,
} from "@/features/masking/types";
import { ResultWorkbook } from "@/features/office/result-workbook";
import type { JobStatus } from "@/shared/api/jobs-types";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { placeholdersFromKeys, valuesFromKeys } from "@/shared/api/mask";
import { type MaskStats, statsBreakdown, totalText } from "@/shared/mask-stats";
import { Button } from "@/shared/ui/button";
import { DocxViewer } from "@/shared/ui/docx-viewer";
import { GameIcon } from "@/shared/ui/game-icon";
import { Archive, Download, Key } from "@/shared/ui/icons";
import { ProcessingProgress, restoreStages } from "@/shared/ui/processing-progress";
import { UploadDropzone } from "@/shared/ui/upload-dropzone";

export function DocIcon() {
    return (
        <>
            <svg
                className="ordinary-icon"
                viewBox="0 0 24 24"
                width="44"
                height="44"
                fill="none"
                aria-hidden="true"
            >
                <path
                    d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7l-5-5z"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                />
                <path
                    d="M14 2v5h5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                />
                <path
                    d="M9 13h6M9 17h6M9 9h1"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
            </svg>
            <GameIcon name="word" width="44" height="44" />
        </>
    );
}

/**
 * Props that visually disable a `Button` without setting the native `disabled`
 * attribute. react-aria renders `disabled` on the server but resolves it to
 * `undefined` on the client, so `isDisabled` on a conditionally-disabled button
 * trips React's hydration check — `aria-disabled` + a class is stable.
 */
export function disabledProps(disabled: boolean) {
    return {
        "aria-disabled": disabled,
        className: disabled ? "action-disabled" : undefined,
    } as const;
}

export function DocPreviewShell({
    title,
    subtitle,
    children,
}: {
    title: string;
    subtitle?: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="docx-preview">
            <div className="docx-preview__icon">
                <DocIcon />
            </div>
            <div className="docx-preview__meta">
                <div className="docx-preview__name">{title}</div>
                {subtitle ? <div className="docx-preview__subtitle">{subtitle}</div> : null}
            </div>
            {children}
        </div>
    );
}

/**
 * Entity-level manual correction. Placeholders in the result become chips;
 * selecting text in the untouched original pane lets the user move, add or
 * remove an entity. The hook rewrites the result, keys and stats on every edit.
 */
export function MaskCorrectionBar({
    entities,
    selectedId,
    selection,
    canReset,
    onSelect,
    onChangeLabel,
    onRemove,
    onApplySelection,
    onAddEntity,
    onReset,
}: {
    entities: MaskedEntity[];
    selectedId: string | null;
    selection: CorrectionSelection | null;
    canReset: boolean;
    onSelect: (id: string | null) => void;
    onChangeLabel: (id: string, label: string) => boolean;
    onRemove: (id: string) => void;
    onApplySelection: (id: string) => boolean;
    onAddEntity: (label: string) => boolean;
    onReset: () => void;
}) {
    const placeholders = useMemo(() => entityPlaceholders(entities), [entities]);
    const selected = entities.find((entity) => entity.id === selectedId) ?? null;
    const [draftLabel, setDraftLabel] = useState(LABEL_CATALOGUE[0]?.id ?? "person");
    const [hint, setHint] = useState<string | null>(null);
    const hasSelection = selection !== null && selection.text.length > 0;
    const activeLabel = selected?.label ?? draftLabel;

    return (
        <div className="correction-bar" aria-label="Ручная корректировка маскировки">
            <div className="correction-bar__title">Ручная корректировка</div>
            <div className="correction-bar__chips">
                {entities.map((entity, index) => (
                    <Tooltip key={entity.id} delay={150}>
                        <Tooltip.Trigger aria-label={`Сущность ${placeholders[index]}`}>
                            <Button
                                size="sm"
                                variant={entity.id === selectedId ? "primary" : "ghost"}
                                onPress={() =>
                                    onSelect(entity.id === selectedId ? null : entity.id)
                                }
                            >
                                {placeholders[index]}
                            </Button>
                        </Tooltip.Trigger>
                        <Tooltip.Content showArrow placement="top">
                            <Tooltip.Arrow />
                            {entity.value}
                        </Tooltip.Content>
                    </Tooltip>
                ))}
            </div>
            <div className="correction-bar__controls">
                <label className="correction-bar__label">
                    Тип:
                    <select
                        className="correction-bar__select"
                        value={activeLabel}
                        onChange={(event) => {
                            setDraftLabel(event.target.value);
                            if (
                                selected !== null &&
                                !onChangeLabel(selected.id, event.target.value)
                            ) {
                                setHint("Не удалось изменить тип сущности.");
                            } else {
                                setHint(null);
                            }
                        }}
                    >
                        {LABEL_CATALOGUE.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                                {entry.title}
                            </option>
                        ))}
                    </select>
                </label>
                <Button
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                        setHint(
                            selected !== null && onApplySelection(selected.id)
                                ? null
                                : "Выделение пересекает другую сущность.",
                        )
                    }
                    {...disabledProps(!selected || !hasSelection)}
                >
                    Применить выделение
                </Button>
                <Button
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                        setHint(onAddEntity(activeLabel) ? null : "Выделение пересекает сущность.")
                    }
                    {...disabledProps(!hasSelection)}
                >
                    Добавить
                </Button>
                <Button
                    size="sm"
                    variant="danger-soft"
                    onPress={() => {
                        if (selected !== null) onRemove(selected.id);
                        setHint(null);
                    }}
                    {...disabledProps(selected === null)}
                >
                    Удалить
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => {
                        onReset();
                        setHint(null);
                    }}
                    {...disabledProps(!canReset)}
                >
                    Сбросить правки
                </Button>
            </div>
            {selected !== null ? (
                <div className="correction-bar__value">Значение: {selected.value}</div>
            ) : null}
            <div className="correction-bar__hint">
                {hint ??
                    (hasSelection
                        ? `Выделено: ${selection?.text}`
                        : "Наведите на плейсхолдер, чтобы увидеть исходное значение, или кликните для подтверждения/изменения маскировки.")}
            </div>
        </div>
    );
}

/** The placeholder/position a context menu was opened for. */
export interface EntityMenuState {
    id: string;
    x: number;
    y: number;
}

/**
 * Range editor behind the «Изменить» action. The value must remain a
 * contiguous substring of the original, so editing means moving the two
 * boundaries — by whole words or by merging with a selection in the original.
 */
function RangeEditor({
    input,
    entityId,
    range,
    selection,
    onSave,
    onClose,
}: {
    input: string;
    entityId: string;
    range: TextRange;
    selection: CorrectionSelection | null;
    onSave: (id: string, start: number, end: number) => boolean;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState<TextRange>(range);
    const [hint, setHint] = useState<string | null>(null);
    const hasSelection = selection !== null && selection.text.length > 0;

    useEffect(() => {
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        document.addEventListener("keydown", closeOnEscape);
        return () => document.removeEventListener("keydown", closeOnEscape);
    }, [onClose]);

    const apply = (next: TextRange) => {
        if (next.start !== draft.start || next.end !== draft.end) setDraft(next);
    };
    const value = input.slice(draft.start, draft.end);
    const before = input.slice(Math.max(0, draft.start - 40), draft.start);
    const after = input.slice(draft.end, Math.min(input.length, draft.end + 40));

    return (
        <>
            <div className="context-menu__backdrop range-editor__backdrop" onMouseDown={onClose} />
            <div className="range-editor" role="dialog" aria-label="Изменение фрагмента">
                <div className="context-menu__title">Изменение фрагмента</div>
                <div className="range-editor__context">
                    {before}
                    <mark className="source-marker">{value}</mark>
                    {after}
                </div>
                <div className="range-editor__buttons">
                    <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => apply(expandWordLeft(input, draft))}
                        {...disabledProps(expandWordLeft(input, draft) === draft)}
                    >
                        + слово слева
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => apply(shrinkWordLeft(input, draft))}
                        {...disabledProps(shrinkWordLeft(input, draft) === draft)}
                    >
                        − слово слева
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => apply(expandWordRight(input, draft))}
                        {...disabledProps(expandWordRight(input, draft) === draft)}
                    >
                        + слово справа
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => apply(shrinkWordRight(input, draft))}
                        {...disabledProps(shrinkWordRight(input, draft) === draft)}
                    >
                        − слово справа
                    </Button>
                </div>
                <Button
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                        hasSelection &&
                        selection !== null &&
                        apply(mergeRanges(draft, { start: selection.start, end: selection.end }))
                    }
                    {...disabledProps(!hasSelection)}
                >
                    {hasSelection
                        ? `Объединить с выделенным: «${selection?.text}»`
                        : "Выделите фрагмент слева, чтобы объединить"}
                </Button>
                <div className="range-editor__value">Новое значение: {value}</div>
                {hint !== null ? <div className="correction-bar__hint">{hint}</div> : null}
                <div className="range-editor__actions">
                    <Button
                        size="sm"
                        variant="primary"
                        onPress={() => {
                            if (onSave(entityId, draft.start, draft.end)) onClose();
                            else setHint("Новый фрагмент пересекает другую сущность.");
                        }}
                    >
                        Сохранить
                    </Button>
                    <Button size="sm" variant="ghost" onPress={onClose}>
                        Отмена
                    </Button>
                </div>
            </div>
        </>
    );
}

/**
 * Context menu for one masked placeholder. It exposes the same actions as
 * the chip toolbar, anchored where the user clicked instead of in a fixed bar.
 */
export function EntityContextMenu({
    state,
    entities,
    input,
    selection,
    onClose,
    onChangeLabel,
    onRemove,
    onApplySelection,
    onChangeRange,
}: {
    state: EntityMenuState;
    entities: MaskedEntity[];
    input: string;
    selection: CorrectionSelection | null;
    onClose: () => void;
    onChangeLabel: (id: string, label: string) => boolean;
    onRemove: (id: string) => void;
    onApplySelection: (id: string) => boolean;
    onChangeRange: (id: string, start: number, end: number) => boolean;
}) {
    const [draftLabel, setDraftLabel] = useState(
        entities.find((entity) => entity.id === state.id)?.label ??
            LABEL_CATALOGUE[0]?.id ??
            "person",
    );
    const [hint, setHint] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const hasSelection = selection !== null && selection.text.length > 0;

    useEffect(() => {
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                if (editing) setEditing(false);
                else onClose();
            }
        };
        document.addEventListener("keydown", closeOnEscape);
        return () => document.removeEventListener("keydown", closeOnEscape);
    }, [editing, onClose]);

    const index = entities.findIndex((entity) => entity.id === state.id);
    if (index === -1) return null;
    const entity = entities[index];
    const placeholder = entityPlaceholders(entities)[index] ?? "";

    return (
        <>
            <div className="context-menu__backdrop" onMouseDown={onClose} />
            <div
                className="context-menu"
                role="menu"
                aria-label={`Действия с сущностью ${placeholder}`}
                style={{
                    left: Math.max(8, Math.min(state.x, window.innerWidth - 272)),
                    top: Math.max(8, Math.min(state.y, window.innerHeight - 272)),
                }}
            >
                <div className="context-menu__title">
                    {placeholder} · {entity.value}
                </div>
                <label className="correction-bar__label">
                    Тип:
                    <select
                        className="correction-bar__select"
                        value={draftLabel}
                        onChange={(event) => {
                            setDraftLabel(event.target.value);
                            setHint(
                                onChangeLabel(entity.id, event.target.value)
                                    ? null
                                    : "Не удалось изменить тип сущности.",
                            );
                        }}
                    >
                        {LABEL_CATALOGUE.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                                {entry.title}
                            </option>
                        ))}
                    </select>
                </label>
                <Button
                    size="sm"
                    variant="ghost"
                    onPress={() =>
                        setHint(
                            hasSelection && onApplySelection(entity.id)
                                ? null
                                : "Выделите фрагмент слева, чтобы подтвердить его маскировку.",
                        )
                    }
                    {...disabledProps(!hasSelection)}
                >
                    Подтвердить маскировку выделенного
                </Button>
                <Button
                    size="sm"
                    variant="danger-soft"
                    onPress={() => {
                        onRemove(entity.id);
                        onClose();
                    }}
                >
                    Отменить маскировку
                </Button>
                <Button size="sm" variant="secondary" onPress={() => setEditing(true)}>
                    Изменить…
                </Button>
                {hint !== null ? <div className="correction-bar__hint">{hint}</div> : null}
            </div>
            {editing ? (
                <RangeEditor
                    input={input}
                    entityId={entity.id}
                    range={{ start: entity.start, end: entity.end }}
                    selection={selection}
                    onSave={onChangeRange}
                    onClose={() => {
                        setEditing(false);
                        onClose();
                    }}
                />
            ) : null}
        </>
    );
}

/** The masking result pane: result / keys tabs, stats and two downloads. */
export function MaskResultPane({
    error,
    resultTab,
    onResultTabChange,
    stats,
    keys,
    maskedNothing,
    showResultPreview,
    maskedFile,
    inFileMode,
    input,
    result,
    resultTextRef,
    maskedDocRef,
    canDownloadResult,
    canDownloadKeys,
    corrections,
    selectedEntityId,
    selection,
    canResetCorrections,
    onSelectEntity,
    onChangeEntityLabel,
    onRemoveEntity,
    onApplySelection,
    onChangeRange,
    onAddEntity,
    onResetCorrections,
    onDownloadResult,
    onDownloadKeys,
    onDownloadArchive,
    showDownloads = true,
}: {
    error: string | null;
    resultTab: string;
    onResultTabChange: (key: string) => void;
    stats: MaskStats | null;
    keys: string;
    maskedNothing: boolean;
    showResultPreview: boolean;
    maskedFile: MaskedFileResult | null;
    inFileMode: boolean;
    input: string;
    result: string;
    resultTextRef: RefObject<HTMLTextAreaElement | null>;
    maskedDocRef: RefObject<HTMLDivElement | null>;
    canDownloadResult: boolean;
    canDownloadKeys: boolean;
    corrections: MaskedEntity[] | null;
    selectedEntityId: string | null;
    selection: CorrectionSelection | null;
    canResetCorrections: boolean;
    onSelectEntity: (id: string | null) => void;
    onChangeEntityLabel: (id: string, label: string) => boolean;
    onRemoveEntity: (id: string) => void;
    onApplySelection: (id: string) => boolean;
    onChangeRange: (id: string, start: number, end: number) => boolean;
    onAddEntity: (label: string) => boolean;
    onResetCorrections: () => void;
    onDownloadResult: () => void;
    onDownloadKeys: () => void;
    onDownloadArchive: (encryptZip?: boolean) => void;
    showDownloads?: boolean;
}) {
    const [menu, setMenu] = useState<EntityMenuState | null>(null);
    return (
        <>
            <div className="editor-pane__label">
                <Tabs
                    className="result-tabs"
                    selectedKey={resultTab}
                    onSelectionChange={(key) => onResultTabChange(String(key))}
                >
                    <Tabs.ListContainer>
                        <Tabs.List aria-label="Результат маскировки">
                            <Tabs.Tab id="result">
                                Результат маскировки
                                <Tabs.Indicator />
                            </Tabs.Tab>
                            <Tabs.Tab id="keys" isDisabled={!canDownloadKeys}>
                                Ключи демаскировки
                                <Tabs.Indicator />
                            </Tabs.Tab>
                        </Tabs.List>
                    </Tabs.ListContainer>
                </Tabs>
                {stats !== null && error === null && stats.total > 0 ? (
                    <Tooltip delay={150}>
                        <Tooltip.Trigger className="editor-pane__stats">
                            {totalText(stats)}
                        </Tooltip.Trigger>
                        <Tooltip.Content showArrow placement="bottom">
                            <Tooltip.Arrow />
                            <span className="stats-breakdown">{statsBreakdown(stats)}</span>
                        </Tooltip.Content>
                    </Tooltip>
                ) : null}
            </div>
            <ResultBody
                error={error}
                resultTab={resultTab}
                keys={keys}
                maskedNothing={maskedNothing}
                showResultPreview={showResultPreview}
                maskedFile={maskedFile}
                inFileMode={inFileMode}
                result={result}
                resultTextRef={resultTextRef}
                maskedDocRef={maskedDocRef}
                corrections={corrections}
                onEntityContext={(id, x, y) => {
                    onSelectEntity(id);
                    setMenu({ id, x, y });
                }}
            />
            {corrections !== null &&
            !inFileMode &&
            resultTab === "result" &&
            error === null &&
            !maskedNothing ? (
                <MaskCorrectionBar
                    entities={corrections}
                    selectedId={selectedEntityId}
                    selection={selection}
                    canReset={canResetCorrections}
                    onSelect={onSelectEntity}
                    onChangeLabel={onChangeEntityLabel}
                    onRemove={onRemoveEntity}
                    onApplySelection={onApplySelection}
                    onAddEntity={onAddEntity}
                    onReset={onResetCorrections}
                />
            ) : null}
            {menu !== null && corrections !== null && resultTab === "result" ? (
                <EntityContextMenu
                    key={menu.id}
                    state={menu}
                    entities={corrections}
                    input={input}
                    selection={selection}
                    onClose={() => setMenu(null)}
                    onChangeLabel={onChangeEntityLabel}
                    onRemove={onRemoveEntity}
                    onApplySelection={onApplySelection}
                    onChangeRange={onChangeRange}
                />
            ) : null}
            {showDownloads && (
                <div className="editor-pane__actions">
                    <MaskDownloadActions
                        canDownloadResult={canDownloadResult}
                        canDownloadKeys={canDownloadKeys}
                        onDownloadResult={onDownloadResult}
                        onDownloadKeys={onDownloadKeys}
                        onDownloadArchive={onDownloadArchive}
                    />
                </div>
            )}
        </>
    );
}

export function MaskDownloadActions({
    canDownloadResult,
    canDownloadKeys,
    onDownloadResult,
    onDownloadKeys,
    onDownloadArchive,
    compact = false,
}: {
    canDownloadResult: boolean;
    canDownloadKeys: boolean;
    onDownloadResult: () => void;
    onDownloadKeys: () => void;
    onDownloadArchive: (encryptZip?: boolean) => void;
    compact?: boolean;
}) {
    return (
        <ButtonGroup
            fullWidth={!compact}
            className={compact ? "flex flex-wrap" : "mask-result__downloads"}
        >
            <Button
                variant="primary"
                onPress={onDownloadResult}
                fullWidth={!compact}
                {...disabledProps(!canDownloadResult)}
            >
                <Download aria-hidden="true" />
                Скачать замаскированный файл
            </Button>
            <Button
                variant="tertiary"
                onPress={onDownloadKeys}
                fullWidth={!compact}
                {...disabledProps(!canDownloadKeys)}
            >
                <Key aria-hidden="true" />
                Скачать ключи восстановления (.yaml)
            </Button>
            <Button
                variant="secondary"
                onPress={() => onDownloadArchive()}
                fullWidth={!compact}
                {...disabledProps(!canDownloadResult || !canDownloadKeys)}
            >
                <Archive aria-hidden="true" />
                Скачать комплект (документ + YAML)
            </Button>
            <Button
                variant="secondary"
                onPress={() => onDownloadArchive(true)}
                fullWidth={!compact}
                {...disabledProps(!canDownloadResult || !canDownloadKeys)}
            >
                <Archive aria-hidden="true" />
                Скачать ZIP с паролем
            </Button>
        </ButtonGroup>
    );
}

/** The editable body of the masking result pane (error / keys / result). */
export function ResultBody({
    error,
    resultTab,
    keys,
    maskedNothing,
    showResultPreview,
    maskedFile,
    inFileMode,
    result,
    resultTextRef,
    maskedDocRef,
    corrections,
    onEntityContext,
}: {
    error: string | null;
    resultTab: string;
    keys: string;
    maskedNothing: boolean;
    showResultPreview: boolean;
    maskedFile: MaskedFileResult | null;
    inFileMode: boolean;
    result: string;
    resultTextRef: RefObject<HTMLTextAreaElement | null>;
    maskedDocRef: RefObject<HTMLDivElement | null>;
    corrections: MaskedEntity[] | null;
    onEntityContext: (id: string, x: number, y: number) => void;
}) {
    // Stable identity so the preview is not re-highlighted on unrelated renders.
    const placeholders = useMemo(() => placeholdersFromKeys(keys), [keys]);
    const hotspotRef = useRef<HTMLDivElement>(null);
    const [hover, setHover] = useState<{ x: number; y: number; value: string } | null>(null);
    // Transparent copy of the result text: only the placeholders take pointer
    // events, so a right click lands on the exact word the user aimed at.
    const hotspots = useMemo(() => {
        if (corrections === null || corrections.length === 0) return null;
        const ordered = [...corrections].sort((a, b) => a.start - b.start);
        const parts: React.ReactNode[] = [];
        let last = 0;
        let index = 0;
        for (const match of result.matchAll(/\[[A-Z]+_\d+\]/g)) {
            parts.push(result.slice(last, match.index));
            const entity = ordered[index++];
            if (entity === undefined) {
                parts.push(match[0]);
            } else {
                parts.push(
                    <span
                        className="result-placeholder-hit"
                        key={entity.id}
                        onMouseEnter={(event) =>
                            setHover({
                                x: event.clientX,
                                y: event.clientY,
                                value: entity.value,
                            })
                        }
                        onMouseMove={(event) =>
                            setHover({ x: event.clientX, y: event.clientY, value: entity.value })
                        }
                        onMouseLeave={() => setHover(null)}
                        onContextMenu={(event) => {
                            event.preventDefault();
                            setHover(null);
                            onEntityContext(entity.id, event.clientX, event.clientY);
                        }}
                        onClick={(event) => {
                            setHover(null);
                            onEntityContext(entity.id, event.clientX, event.clientY);
                        }}
                    >
                        {match[0]}
                    </span>,
                );
            }
            last = match.index + match[0].length;
        }
        parts.push(result.slice(last));
        return parts;
    }, [corrections, result, onEntityContext]);

    if (error !== null) {
        return (
            <TextArea
                aria-label="Ошибка"
                aria-invalid
                className="result-area--error"
                value={`Ошибка: ${error}`}
                readOnly
                rows={12}
            />
        );
    }
    if (resultTab === "keys") {
        return (
            <TextArea
                aria-label="Ключи демаскировки"
                className="result-area--keys"
                value={keys}
                readOnly
                rows={12}
            />
        );
    }
    if (maskedNothing) {
        return (
            <TextArea
                aria-label="Результат"
                className="result-area--empty"
                value="Маскировка не выполнена: в тексте не нашлось чувствительной информации."
                readOnly
                rows={12}
            />
        );
    }
    if (showResultPreview && maskedFile) {
        return (
            <DocxViewer
                blob={maskedFile.result}
                surfaceRef={maskedDocRef}
                highlight={placeholders}
            />
        );
    }
    if (inFileMode) {
        return (
            <DocPreviewShell
                title="Ожидание"
                subtitle="Файл замаскируется после нажатия «Замаскировать»"
            />
        );
    }
    if (hotspots !== null) {
        return (
            <div className="marked-textarea marked-textarea--result">
                <TextArea
                    ref={resultTextRef}
                    aria-label="Результат"
                    className="marked-textarea__input"
                    placeholder="Здесь появится замаскированный текст..."
                    value={result}
                    readOnly
                    rows={12}
                    onScroll={(event) => {
                        const target = hotspotRef.current;
                        if (target !== null) {
                            target.scrollTop = event.currentTarget.scrollTop;
                            target.scrollLeft = event.currentTarget.scrollLeft;
                        }
                    }}
                />
                <div className="marked-textarea__hotspots" ref={hotspotRef} aria-hidden="true">
                    {hotspots}
                </div>
                {hover !== null ? (
                    <div
                        className="hover-tooltip"
                        role="tooltip"
                        style={{ left: hover.x, top: hover.y - 8 }}
                    >
                        {hover.value}
                    </div>
                ) : null}
            </div>
        );
    }
    return (
        <TextArea
            ref={resultTextRef}
            aria-label="Результат"
            placeholder="Здесь появится замаскированный текст..."
            value={result}
            readOnly
            rows={12}
        />
    );
}

/** The demasking result pane: the restored text or document, and its download. */
export function UnmaskResultPane({
    error,
    restored,
    restoredFile,
    restoredDocRef,
    demaskKeys,
    inFileMode,
    canDownload,
    onDownload,
}: {
    error: string | null;
    restored: string;
    restoredFile: DocxResult | null;
    restoredDocRef: RefObject<HTMLDivElement | null>;
    demaskKeys: string;
    inFileMode: boolean;
    canDownload: boolean;
    onDownload: () => void;
}) {
    // Stable identity so editing the keys does not re-highlight the preview.
    const restoredValues = useMemo(() => valuesFromKeys(demaskKeys), [demaskKeys]);

    return (
        <>
            <div className="editor-pane__label">
                <span>Результат демаскировки</span>
            </div>
            {error !== null ? (
                <TextArea
                    aria-label="Ошибка"
                    aria-invalid
                    className="result-area--error"
                    value={`Ошибка: ${error}`}
                    readOnly
                    rows={12}
                />
            ) : restoredFile && /\.xlsx$/i.test(restoredFile.name) ? (
                <ResultWorkbook blob={restoredFile.blob} label="Восстановленная книга Excel" />
            ) : restoredFile && !restoredFile.name.toLowerCase().endsWith(".docx") ? (
                <DocPreviewShell
                    title={restoredFile.name}
                    subtitle={
                        restoredFile.name === "originals.zip"
                            ? "ZIP содержит исходные документы без пароля. Он может содержать конфиденциальные данные."
                            : "Оригинал восстановлен. Макросы и активное содержимое здесь не запускаются."
                    }
                />
            ) : restoredFile ? (
                <DocxViewer
                    blob={restoredFile.blob}
                    surfaceRef={restoredDocRef}
                    highlight={restoredValues}
                />
            ) : inFileMode ? (
                <DocPreviewShell
                    title="Ожидание"
                    subtitle="Чтобы получить результат, нажмите «Восстановить данные»."
                />
            ) : (
                <TextArea
                    aria-label="Результат демаскировки"
                    placeholder="Здесь появится восстановленный текст..."
                    value={restored}
                    readOnly
                    rows={12}
                />
            )}
            <div className="editor-pane__actions">
                <Button
                    variant="primary"
                    onPress={onDownload}
                    fullWidth
                    {...disabledProps(!canDownload)}
                >
                    Скачать файл
                </Button>
            </div>
        </>
    );
}

/** Drag-and-drop handlers shared by both input panes. */
export interface DragHandlers {
    dragging: boolean;
    onDragEnter: (event: DragEvent<HTMLDivElement>) => void;
    onDragOver: (event: DragEvent<HTMLDivElement>) => void;
    onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
    onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

/** The shared Office/text input pane and the mask action. */
export function MaskInputPane({
    input,
    inputTextRef,
    sourceDocRef,
    selectedFile,
    inFileMode,
    busy,
    jobStatus,
    maskEnabled,
    activeJob,
    drag,
    corrections,
    keys,
    onTextChange,
    onSelectionChange,
    onFileActionPress,
    onMask,
    textFileName,
    isolatedText = false,
    textFileRequired = false,
    reviewingText = false,
    officeImports = LEGACY_OFFICE_IMPORTS,
    pdfAvailable = false,
    zipAvailable = false,
}: {
    input: string;
    inputTextRef: RefObject<HTMLTextAreaElement | null>;
    sourceDocRef: RefObject<HTMLDivElement | null>;
    selectedFile: File | null;
    inFileMode: boolean;
    busy: boolean;
    jobStatus?: JobStatus | null;
    maskEnabled: boolean;
    activeJob: boolean;
    drag?: DragHandlers;
    corrections: MaskedEntity[] | null;
    keys: string;
    onTextChange: (value: string) => void;
    onSelectionChange: (start: number, end: number) => void;
    onFileActionPress: () => void;
    onMask: () => void;
    textFileName?: string | null;
    isolatedText?: boolean;
    textFileRequired?: boolean;
    reviewingText?: boolean;
    officeImports?: OfficeImports;
    pdfAvailable?: boolean;
    zipAvailable?: boolean;
}) {
    const { dragging = false, onDrop, onDragOver, ...dragHandlers } = drag ?? {};
    const mirrorRef = useRef<HTMLDivElement>(null);
    const mirror = useMemo(() => {
        if (corrections === null || corrections.length === 0) return null;
        const sorted = [...corrections].sort((a, b) => a.start - b.start);
        const parts: React.ReactNode[] = [];
        let cursor = 0;
        for (const entity of sorted) {
            if (entity.start > cursor) parts.push(input.slice(cursor, entity.start));
            parts.push(
                <mark className="source-marker" key={entity.id}>
                    {input.slice(entity.start, entity.end)}
                </mark>,
            );
            cursor = entity.end;
        }
        if (cursor < input.length) parts.push(input.slice(cursor));
        return parts;
    }, [corrections, input]);
    const sourceValues = useMemo(() => valuesFromKeys(keys), [keys]);
    return (
        <div
            className={`editor-pane${dragging ? " editor-pane--dragging" : ""}`}
            {...dragHandlers}
            onDragOverCapture={onDragOver}
            onDropCapture={onDrop}
        >
            <div className="editor-pane__label editor-pane__label--mask-input">
                <span>
                    {reviewingText
                        ? "Оригинал с пометками"
                        : inFileMode && selectedFile
                          ? selectedFile.name
                          : "Данные для маскировки"}
                </span>
            </div>
            {!isolatedText && !reviewingText && (
                <UploadDropzone
                    label="Перетащите документ сюда"
                    description={`Word (.docx), Excel (.xlsx), TXT${pdfAvailable ? ", PDF" : ""} · до 25 МиБ${zipAvailable ? ". ZIP с документами Office · до 20 МиБ" : ""}${officeImports.rtf ? ". RTF: на выходе DOCX" : ""}${officeImports.xlsm ? ". XLSM: на выходе XLSX без VBA" : ""}`}
                    buttonLabel="Выбрать файл"
                    onChoose={onFileActionPress}
                    dragging={dragging}
                    disabled={busy || inFileMode}
                    idle={!input}
                    files={selectedFile ? [selectedFile] : []}
                />
            )}
            {textFileName != null && !reviewingText && (
                <p className="text-muted text-sm">{textFileName}.txt</p>
            )}
            {inFileMode && selectedFile?.name.toLowerCase().endsWith(".xlsx") ? (
                <DocPreviewShell
                    title={selectedFile.name}
                    subtitle="Книга Excel выбрана для маскировки."
                />
            ) : inFileMode && selectedFile ? (
                <DocxViewer
                    blob={selectedFile}
                    surfaceRef={sourceDocRef}
                    highlight={sourceValues}
                />
            ) : mirror !== null ? (
                <div className="marked-textarea">
                    <div className="marked-textarea__mirror" ref={mirrorRef} aria-hidden="true">
                        {mirror}
                    </div>
                    <TextArea
                        ref={inputTextRef}
                        aria-label="Данные для маскировки"
                        className="marked-textarea__input"
                        placeholder="Введите текст или перетащите Word (.docx), Excel (.xlsx) или .txt…"
                        value={input}
                        onChange={(event) => onTextChange(event.target.value)}
                        onSelect={(event) =>
                            onSelectionChange(
                                event.currentTarget.selectionStart ?? 0,
                                event.currentTarget.selectionEnd ?? 0,
                            )
                        }
                        onScroll={(event) => {
                            const target = mirrorRef.current;
                            if (target !== null) {
                                target.scrollTop = event.currentTarget.scrollTop;
                                target.scrollLeft = event.currentTarget.scrollLeft;
                            }
                        }}
                        rows={12}
                        disabled={busy || inFileMode}
                        readOnly={reviewingText}
                    />
                </div>
            ) : (
                <TextArea
                    ref={inputTextRef}
                    aria-label="Данные для маскировки"
                    placeholder={
                        textFileRequired
                            ? "Для работы с текстом загрузите TXT в кодировке UTF-8."
                            : "Введите текст или перетащите Word (.docx), Excel (.xlsx) или .txt…"
                    }
                    value={input}
                    onChange={(event) => onTextChange(event.target.value)}
                    onSelect={(event) =>
                        onSelectionChange(
                            event.currentTarget.selectionStart ?? 0,
                            event.currentTarget.selectionEnd ?? 0,
                        )
                    }
                    rows={12}
                    disabled={busy || inFileMode}
                    readOnly={reviewingText || textFileRequired}
                />
            )}
            {busy && (
                <ProcessingProgress
                    stages={["Проверка", "Анализ", "Маскировка", "Результат"]}
                    step={
                        jobStatus?.phase === "detection"
                            ? 1
                            : jobStatus?.phase === "rewrite"
                              ? 2
                              : jobStatus?.phase === "archive"
                                ? 3
                                : 0
                    }
                    label="Маскируем данные"
                    working
                    value={jobStatus?.progress || undefined}
                />
            )}
            {!reviewingText && (
                <div className="editor-pane__actions">
                    <ButtonGroup fullWidth className="mask-input__actions">
                        {isolatedText && (
                            <Button
                                variant="tertiary"
                                isDisabled={busy}
                                onPress={onFileActionPress}
                            >
                                Выбрать другой файл
                            </Button>
                        )}
                        {activeJob || inFileMode ? (
                            <Button
                                variant={activeJob ? "danger" : inFileMode ? "danger" : "tertiary"}
                                isDisabled={busy && !activeJob}
                                onPress={onFileActionPress}
                                fullWidth
                            >
                                {activeJob
                                    ? "Отменить задание"
                                    : inFileMode
                                      ? "Удалить файл"
                                      : "Выбрать файл"}
                            </Button>
                        ) : null}
                        <Button
                            variant="primary"
                            onPress={onMask}
                            fullWidth
                            aria-disabled={!maskEnabled}
                            className={!maskEnabled ? "action-disabled" : undefined}
                        >
                            {busy
                                ? "Анализируем…"
                                : textFileName != null
                                  ? "Начать анализ"
                                  : "Замаскировать"}
                        </Button>
                    </ButtonGroup>
                </div>
            )}
        </div>
    );
}

/**
 * The demasking input pane: its own tabs — the masked data and the keys —
 * and the three actions. Kept as a separate component from `MaskInputPane` so
 * the two modes never share an input element, preview or text area.
 */
export function DemaskInputPane({
    input,
    inputTextRef,
    sourceDocRef,
    selectedFile,
    inFileMode,
    busy,
    jobStatus,
    batchProgress,
    onReplaceBatchKey,
    unmaskEnabled,
    activeJob,
    keysInvalid,
    demaskKeys,
    inputTab,
    demaskStats,
    drag,
    onTextChange,
    onDemaskKeysChange,
    onInputTabChange,
    onDataFilePress,
    recoveryKeysFile,
    recoveryArchive,
    recoveryBatch,
    recoveryError,
    onCancelBatch,
    recoveryIsPdf,
    selectingFiles,
    onRecoveryReset,
    onUnmask,
}: {
    input: string;
    inputTextRef: RefObject<HTMLTextAreaElement | null>;
    sourceDocRef: RefObject<HTMLDivElement | null>;
    selectedFile: File | null;
    inFileMode: boolean;
    busy: boolean;
    jobStatus?: JobStatus | null;
    batchProgress?: BatchRecoveryState | null;
    onReplaceBatchKey?: (number: string, key: File) => void;
    unmaskEnabled: boolean;
    activeJob: boolean;
    keysInvalid: boolean;
    demaskKeys: string;
    inputTab: string;
    demaskStats: MaskStats | null;
    drag: DragHandlers;
    onTextChange: (value: string) => void;
    onDemaskKeysChange: (value: string) => void;
    onInputTabChange: (key: string) => void;
    onDataFilePress: () => void;
    recoveryKeysFile: File | null;
    recoveryArchive: File | null;
    recoveryBatch?: import("@/features/masking/recovery-upload").RecoveryBatch | null;
    recoveryError?: string | null;
    onCancelBatch?: () => void;
    recoveryIsPdf: boolean;
    selectingFiles: boolean;
    onRecoveryReset: () => void;
    onUnmask: () => void;
}) {
    const { dragging, onDrop, onDragOver, ...dragHandlers } = drag;
    const recoveryNotice = useMemo(() => {
        if (!demaskKeys || keysInvalid) return null;
        try {
            const format = recoveryKeysFormat(demaskKeys);
            return format === "original"
                ? "Ключ содержит зашифрованную копию. Будет возвращён точный исходный файл; правки маскированного документа в него не переносятся."
                : format === "pdf"
                  ? "Пиксельный YAML возвращает подготовленный растр, а не исходный PDF байт в байт."
                  : "Прежний YAML восстанавливает значения. Это не точный оригинал байт в байт.";
        } catch {
            return null;
        }
    }, [demaskKeys, keysInvalid]);
    return (
        <div
            className={`editor-pane${dragging ? " editor-pane--dragging" : ""}`}
            {...dragHandlers}
            onDragOverCapture={onDragOver}
            onDropCapture={onDrop}
        >
            <div className="editor-pane__label">
                <Tabs
                    className="result-tabs"
                    selectedKey={inputTab}
                    onSelectionChange={(key) => onInputTabChange(String(key))}
                >
                    <Tabs.ListContainer>
                        <Tabs.List aria-label="Данные для демаскировки">
                            <Tabs.Tab id="data">
                                Данные для демаскировки
                                <Tabs.Indicator />
                            </Tabs.Tab>
                            <Tabs.Tab id="keys">
                                Ключи демаскировки
                                <Tabs.Indicator />
                            </Tabs.Tab>
                        </Tabs.List>
                    </Tabs.ListContainer>
                </Tabs>
                {demaskStats !== null && demaskStats.total > 0 ? (
                    <Tooltip delay={150}>
                        <Tooltip.Trigger className="editor-pane__stats">
                            {totalText(demaskStats)}
                        </Tooltip.Trigger>
                        <Tooltip.Content showArrow placement="bottom">
                            <Tooltip.Arrow />
                            <span className="stats-breakdown">{statsBreakdown(demaskStats)}</span>
                        </Tooltip.Content>
                    </Tooltip>
                ) : null}
                {keysInvalid ? (
                    <div className="editor-pane__keys-error">Некорректный формат.</div>
                ) : null}
            </div>
            <div className="recovery-upload-summary">
                <UploadDropzone
                    label="Перетащите документ и YAML или ZIP"
                    description="Документ и YAML либо ZIP с одной или несколькими парами"
                    buttonLabel="Документ и YAML или ZIP-комплект"
                    onChoose={onDataFilePress}
                    dragging={dragging}
                    disabled={busy || selectingFiles}
                    idle={!input && !demaskKeys}
                    files={
                        recoveryArchive
                            ? [recoveryArchive]
                            : [selectedFile, recoveryKeysFile].filter(
                                  (file): file is File => file !== null,
                              )
                    }
                />
                <div className="recovery-upload-status" role="status" aria-live="polite">
                    {recoveryNotice ? <p>{recoveryNotice}</p> : null}
                    {!recoveryKeysFile && demaskKeys ? <p>Ключи введены вручную.</p> : null}
                    <p>
                        {selectingFiles
                            ? "Проверяем комплект…"
                            : selectedFile && !demaskKeys
                              ? recoveryIsPdf
                                  ? "Добавьте совместимые пиксельные ключи. Необратимый PDF без таких ключей восстановить нельзя."
                                  : "Добавьте YAML этого документа; прежние ключи не используются."
                              : !selectedFile && !input && demaskKeys
                                ? "Добавьте документ к выбранному YAML."
                                : "Восстановление начнётся только по отдельному нажатию кнопки."}
                    </p>
                </div>
                {recoveryBatch ? (
                    <ul className="my-2 space-y-1 text-sm" aria-label="Исходные форматы в пакете">
                        {recoveryBatch.documents.map(({ name, kind }) => {
                            const prefix = `Файл ${name.split(".")[0]}: `;
                            const error = recoveryError?.startsWith(prefix)
                                ? recoveryError.slice(prefix.length)
                                : null;
                            return (
                                <li key={name}>
                                    {name} → {kind.toUpperCase()}
                                    {error ? <p className="text-danger">{error}</p> : null}
                                </li>
                            );
                        })}
                    </ul>
                ) : null}
            </div>
            {inputTab === "keys" ? (
                <div className="keys-editor">
                    <TextArea
                        aria-label="Ключи демаскировки"
                        aria-invalid={keysInvalid}
                        className="result-area--keys"
                        placeholder="Вставьте ключи или перетащите документ и YAML вместе либо ZIP-комплект"
                        value={demaskKeys}
                        onChange={(event) => onDemaskKeysChange(event.target.value)}
                        rows={12}
                        disabled={busy}
                    />
                </div>
            ) : inFileMode && selectedFile && /\.xlsx$/i.test(selectedFile.name) ? (
                <ResultWorkbook blob={selectedFile} label="Замаскированная книга Excel" />
            ) : inFileMode && selectedFile && recoveryIsPdf ? (
                <DocPreviewShell
                    title={selectedFile.name}
                    subtitle="PDF восстанавливается только по совместимым пиксельным ключам."
                />
            ) : inFileMode && selectedFile ? (
                <DocxViewer blob={selectedFile} surfaceRef={sourceDocRef} />
            ) : recoveryBatch ? null : (
                <TextArea
                    ref={inputTextRef}
                    aria-label="Данные для демаскировки"
                    placeholder="Введите или вставьте замаскированный текст..."
                    value={input}
                    onChange={(event) => onTextChange(event.target.value)}
                    rows={12}
                    disabled={busy || inFileMode}
                />
            )}
            {recoveryBatch && batchProgress ? (
                <BatchRecoveryProgress
                    batch={recoveryBatch}
                    progress={batchProgress}
                    busy={busy && !selectingFiles}
                    replaceKey={onReplaceBatchKey}
                />
            ) : busy && !recoveryIsPdf && !selectingFiles ? (
                <ProcessingProgress
                    stages={restoreStages}
                    step={
                        jobStatus?.phase === "archive" ? 3 : jobStatus?.phase === "rewrite" ? 2 : 0
                    }
                    label="Восстанавливаем данные"
                    working
                    value={jobStatus?.progress || undefined}
                />
            ) : null}
            <div className="editor-pane__actions">
                <ButtonGroup fullWidth className="demask-input__actions">
                    {recoveryBatch && busy && !selectingFiles ? (
                        <Button variant="danger" onPress={onCancelBatch} fullWidth>
                            Отменить восстановление
                        </Button>
                    ) : null}
                    {activeJob ? (
                        <Button variant="danger" onPress={onDataFilePress} fullWidth>
                            Отменить задание
                        </Button>
                    ) : null}
                    <Button
                        variant="tertiary"
                        isDisabled={busy}
                        onPress={onRecoveryReset}
                        fullWidth
                    >
                        Очистить
                    </Button>
                    {!recoveryIsPdf ? (
                        <Button
                            variant="primary"
                            onPress={onUnmask}
                            fullWidth
                            aria-disabled={!unmaskEnabled}
                            className={!unmaskEnabled ? "action-disabled" : undefined}
                        >
                            {busy
                                ? "Восстанавливаем…"
                                : recoveryBatch
                                  ? "Восстановить пакет"
                                  : "Восстановить данные"}
                        </Button>
                    ) : null}
                </ButtonGroup>
            </div>
        </div>
    );
}
