"use client";

import { Input, Tabs } from "@heroui/react";
import type { XlsxSelectionState, XlsxViewer } from "@silurus/ooxml/xlsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { XlsxSearchHit } from "@/shared/api/xlsx-review";
import { Button } from "@/shared/ui/button";

import { ReviewPreparationProgress } from "./review-preparation-progress";
import {
    axisTitle,
    cellKey,
    columnName,
    type MaskedPreview,
    type PreviewMode,
    type SheetPreview,
    type XlsxAssignment,
    type XlsxAxis,
    type XlsxTarget,
    type XlsxProposal,
} from "./xlsx-review-data";
import { paintXlsxReviewHighlights } from "./xlsx-review-highlights";
import {
    XlsxTargetMenu as AxisMenu,
    XlsxCellTextSelection,
    type AssignXlsx,
} from "./xlsx-selection-actions";

type Assign = AssignXlsx;

function parseAxis(input: string, sheet: SheetPreview): XlsxAxis | null {
    const value = input.trim().toUpperCase();
    if (/^\d{1,7}$/.test(value)) {
        const index = Number(value);
        return index > 0 && index <= sheet.row_count
            ? { sheet: sheet.name, axis: "row", index }
            : null;
    }
    if (!/^[A-Z]{1,3}$/.test(value)) return null;
    let index = 0;
    for (const letter of value) index = 26 * index + letter.charCodeAt(0) - 64;
    return index <= sheet.column_count ? { sheet: sheet.name, axis: "column", index } : null;
}

function AxisPicker({
    sheet,
    selectedAxis,
    assignments,
    onAssign,
    allowedTypes,
    busy,
    onManualInput,
    menuOpen,
    onMenuOpenChange,
}: {
    sheet: SheetPreview;
    selectedAxis: XlsxTarget | null;
    assignments: XlsxAssignment[];
    onAssign: Assign;
    allowedTypes?: string[];
    busy: boolean;
    onManualInput: () => void;
    menuOpen: boolean;
    onMenuOpenChange: (open: boolean) => void;
}) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    const target = selectedAxis?.sheet === sheet.name ? selectedAxis : parseAxis(value, sheet);
    return (
        <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => setOpen(!open)}>
                Указать строку или столбец
            </Button>
            {target ? (
                <AxisMenu
                    target={target}
                    assignments={assignments}
                    onAssign={onAssign}
                    allowedTypes={allowedTypes}
                    disabled={busy}
                    isOpen={menuOpen}
                    onOpenChange={onMenuOpenChange}
                >
                    Выбрать сущность · {axisTitle(target)}
                </AxisMenu>
            ) : null}
            {open ? (
                <>
                    <Input
                        aria-label="Строка или столбец"
                        className="w-28"
                        placeholder="B или 30"
                        value={value}
                        onChange={(event) => {
                            setValue(event.target.value);
                            onManualInput();
                        }}
                    />
                    {target ? null : (
                        <p className="text-muted text-xs">
                            Выберите заголовок строки или столбца в книге либо введите его номер.
                        </p>
                    )}
                </>
            ) : null}
        </div>
    );
}

type ViewerCallbacks = {
    interactive: boolean;
    activeSheet: string;
    byCell: Map<string, XlsxProposal[]>;
    searchHits: XlsxSearchHit[];
    selected: XlsxProposal | null;
    onSheetChange: (sheet: string) => void;
    onSelect: (proposal: XlsxProposal) => void;
    onSearchHitSelect: (hit: XlsxSearchHit) => void;
};

function activeArea(selection: XlsxSelectionState | null) {
    return selection?.areas[selection.activeAreaIndex] ?? null;
}

export function XlsxPreviewPane({
    source,
    originalFile,
    reviewSessionId,
    sheets,
    activeSheet,
    onSheetChange,
    mode,
    onMode,
    masked,
    previewError,
    onRetry,
    selected,
    byCell,
    searchHits,
    selectedSearchHit,
    onSelect,
    onSearchHitSelect,
    assignments,
    onAssign,
    allowedTypes,
    busy,
    pending,
    loading,
    loadError,
    interactive,
    sourceOnly = false,
    selectionDetails,
    navigationToken = 0,
}: {
    source: Blob | null;
    originalFile: File;
    reviewSessionId: string | null;
    sheets: SheetPreview[];
    activeSheet: string;
    onSheetChange: (sheet: string) => void;
    mode: PreviewMode;
    onMode: (mode: PreviewMode) => void;
    masked: MaskedPreview | null;
    previewError: string | null;
    onRetry: () => void;
    selected: XlsxProposal | null;
    byCell: Map<string, XlsxProposal[]>;
    searchHits: XlsxSearchHit[];
    selectedSearchHit: XlsxSearchHit | null;
    onSelect: (proposal: XlsxProposal) => void;
    onSearchHitSelect: (hit: XlsxSearchHit) => void;
    assignments: XlsxAssignment[];
    onAssign: Assign;
    allowedTypes?: string[];
    busy: boolean;
    pending: number;
    loading: boolean;
    loadError: string | null;
    interactive: boolean;
    sourceOnly?: boolean;
    selectionDetails?: ReactNode;
    navigationToken?: number;
}) {
    const original = mode === "original";
    const hostRef = useRef<HTMLDivElement>(null);
    const viewerRef = useRef<XlsxViewer | null>(null);
    const highlightLayer = useRef<HTMLDivElement | null>(null);
    const highlightFrame = useRef(0);
    const [viewerLoading, setViewerLoading] = useState(false);
    const [viewerError, setViewerError] = useState<string | null>(null);
    const [readySource, setReadySource] = useState<Blob | null>(null);
    const [viewerRetry, setViewerRetry] = useState(0);
    const navigatingRef = useRef(false);
    const navigationGeneration = useRef(0);
    const draggingRef = useRef(false);
    const [selectedAxis, setSelectedAxis] = useState<XlsxTarget | null>(null);
    const [targetMenuOpen, setTargetMenuOpen] = useState(false);
    const callbacksRef = useRef<ViewerCallbacks>({
        interactive: interactive && original,
        activeSheet,
        byCell,
        searchHits,
        selected,
        onSheetChange,
        onSelect,
        onSearchHitSelect,
    });
    callbacksRef.current = {
        interactive: interactive && original,
        activeSheet,
        byCell,
        searchHits,
        selected,
        onSheetChange,
        onSelect,
        onSearchHitSelect,
    };

    const sheet = useMemo(
        () => sheets.find((item) => item.name === activeSheet) ?? sheets[0],
        [sheets, activeSheet],
    );
    const showViewer = mode !== "keys";
    const hasSheets = sheets.length > 0;
    const sourceError = loadError ?? viewerError;

    function scheduleHighlights() {
        cancelAnimationFrame(highlightFrame.current);
        highlightFrame.current = requestAnimationFrame(() => {
            const viewer = viewerRef.current;
            const layer = highlightLayer.current;
            if (viewer && layer)
                paintXlsxReviewHighlights(
                    viewer,
                    layer,
                    callbacksRef.current.byCell,
                    callbacksRef.current.selected?.id ?? null,
                    callbacksRef.current.searchHits,
                );
        });
    }

    useEffect(() => {
        const host = hostRef.current;
        if (!source || !showViewer || !host) return;
        let cancelled = false;
        let instance: XlsxViewer | null = null;
        setViewerLoading(true);
        setViewerError(null);
        setReadySource(null);

        void import("@silurus/ooxml/xlsx")
            .then(async ({ XlsxViewer: Viewer }) => {
                if (cancelled) return;
                instance = new Viewer(host, {
                    showZoomSlider: true,
                    resizable: true,
                    showScrollbars: true,
                    selectionColor: "#2563eb",
                    findHighlightColors: {
                        match: "rgba(250, 204, 21, 0.38)",
                        active: "rgba(249, 115, 22, 0.56)",
                    },
                    onSheetChange: (index) => {
                        const name = instance?.sheetNames[index];
                        if (!cancelled && name && !navigatingRef.current)
                            callbacksRef.current.onSheetChange(name);
                        scheduleHighlights();
                    },
                    onViewportChange: scheduleHighlights,
                    onScaleChange: scheduleHighlights,
                    onSelectionStateChange: (selection) => {
                        if (cancelled || navigatingRef.current || !selection) return;
                        const area = activeArea(selection);
                        const sheetName = instance?.sheetNames[instance.sheetIndex];
                        if (!sheetName) return;
                        if (area?.kind === "rows") {
                            const target = {
                                sheet: sheetName,
                                axis: "row",
                                index: selection.activeCell.row || area.firstRow,
                            } as const;
                            setSelectedAxis(target);
                            return;
                        }
                        if (area?.kind === "columns") {
                            const target = {
                                sheet: sheetName,
                                axis: "column",
                                index: selection.activeCell.col || area.firstColumn,
                            } as const;
                            setSelectedAxis(target);
                            return;
                        }
                        if (area?.kind === "cells") {
                            setSelectedAxis({
                                sheet: sheetName,
                                axis: "range",
                                top: area.top,
                                left: area.left,
                                bottom: area.bottom,
                                right: area.right,
                            });
                            if (area.top !== area.bottom || area.left !== area.right) return;
                        } else setSelectedAxis(null);
                        const coordinate =
                            columnName(selection.activeCell.col) + selection.activeCell.row;
                        const proposals = callbacksRef.current.byCell.get(
                            cellKey(sheetName, coordinate),
                        );
                        const searchHit = callbacksRef.current.searchHits.find(
                            (item) => item.sheet === sheetName && item.cell === coordinate,
                        );
                        if (searchHit) callbacksRef.current.onSearchHitSelect(searchHit);
                        const proposal =
                            proposals?.find(
                                (item) => item.id === callbacksRef.current.selected?.id,
                            ) ?? proposals?.[0];
                        if (
                            !draggingRef.current &&
                            proposal &&
                            proposal.id !== callbacksRef.current.selected?.id
                        ) {
                            callbacksRef.current.onSelect(proposal);
                        }
                    },
                    onError: () => {
                        if (!cancelled) setViewerError("Не удалось отобразить эту книгу Excel.");
                    },
                    onContextMenu: (event) => {
                        if (!callbacksRef.current.interactive) return;
                        const area = activeArea(instance?.selectionState ?? null);
                        const sheet = instance?.sheetNames[instance.sheetIndex];
                        if (!area || !sheet) return;
                        if (area.kind === "cells")
                            setSelectedAxis({
                                sheet,
                                axis: "range",
                                top: area.top,
                                left: area.left,
                                bottom: area.bottom,
                                right: area.right,
                            });
                        else if (area.kind === "rows")
                            setSelectedAxis({ sheet, axis: "row", index: area.firstRow });
                        else if (area.kind === "columns")
                            setSelectedAxis({ sheet, axis: "column", index: area.firstColumn });
                        else return;
                        event.originalEvent.preventDefault();
                        setTargetMenuOpen(true);
                    },
                });
                viewerRef.current = instance;
                const layer = document.createElement("div");
                layer.className = "xlsx-review__highlights";
                layer.setAttribute("aria-hidden", "true");
                host.append(layer);
                highlightLayer.current = layer;
                const bytes = await source.arrayBuffer();
                if (cancelled) return;
                navigatingRef.current = true;
                await instance.load(bytes);
                if (cancelled) return;
                const currentSheet = callbacksRef.current.activeSheet;
                if (currentSheet) {
                    const index = instance.sheetNames.indexOf(currentSheet);
                    if (index >= 0) await instance.goToSheet(index);
                }
                if (!cancelled) {
                    setReadySource(source);
                    scheduleHighlights();
                }
            })
            .catch(() => {
                if (!cancelled) setViewerError("Не удалось отобразить эту книгу Excel.");
            })
            .finally(() => {
                if (!cancelled) {
                    navigatingRef.current = false;
                    setViewerLoading(false);
                }
            });

        return () => {
            cancelled = true;
            instance?.destroy();
            cancelAnimationFrame(highlightFrame.current);
            highlightLayer.current?.remove();
            highlightLayer.current = null;
            if (viewerRef.current === instance) viewerRef.current = null;
        };
    }, [source, showViewer, hasSheets, viewerRetry]);

    useEffect(() => {
        scheduleHighlights();
    }, [byCell, selected?.id, searchHits, readySource]);

    useEffect(() => {
        const viewer = viewerRef.current;
        // A selected proposal owns navigation (including cross-sheet jumps).
        // Do not race it with a stale activeSheet value from the previous card.
        if (!viewer || readySource !== source || !activeSheet || selected) return;
        const index = viewer.sheetNames.indexOf(activeSheet);
        if (index >= 0 && viewer.sheetIndex !== index)
            void viewer
                .goToSheet(index)
                .catch(() => setViewerError("Не удалось открыть лист Excel."));
    }, [activeSheet, readySource, selected, source]);

    useEffect(() => {
        const viewer = viewerRef.current;
        if (!viewer || readySource !== source || !selected || mode === "keys") return;
        const sheetIndex = viewer.sheetNames.indexOf(selected.sheet);
        if (sheetIndex < 0) return;
        let cancelled = false;
        const generation = ++navigationGeneration.current;
        navigatingRef.current = true;
        void (async () => {
            if (viewer.sheetIndex !== sheetIndex) await viewer.goToSheet(sheetIndex);
            if (cancelled || generation !== navigationGeneration.current) return;
            viewer.setSelection(selected.cell);
            await viewer.scrollToCell(selected.cell, { align: "center" });
            scheduleHighlights();
        })()
            .catch(() => {
                if (!cancelled) setViewerError("Не удалось перейти к выбранной ячейке.");
            })
            .finally(() => {
                if (!cancelled && generation === navigationGeneration.current)
                    navigatingRef.current = false;
            });
        return () => {
            cancelled = true;
        };
    }, [selected?.id, mode, source, readySource, navigationToken]);

    useEffect(() => {
        const viewer = viewerRef.current;
        if (!viewer || readySource !== source || !selectedSearchHit || mode !== "original") return;
        const sheetIndex = viewer.sheetNames.indexOf(selectedSearchHit.sheet);
        if (sheetIndex < 0) return;
        let cancelled = false;
        const generation = ++navigationGeneration.current;
        navigatingRef.current = true;
        void (async () => {
            if (viewer.sheetIndex !== sheetIndex) await viewer.goToSheet(sheetIndex);
            if (cancelled || generation !== navigationGeneration.current) return;
            viewer.setSelection(selectedSearchHit.cell);
            await viewer.scrollToCell(selectedSearchHit.cell, { align: "center" });
            scheduleHighlights();
        })()
            .catch(() => {
                if (!cancelled) setViewerError("Не удалось перейти к совпадению в Excel.");
            })
            .finally(() => {
                if (!cancelled && generation === navigationGeneration.current)
                    navigatingRef.current = false;
            });
        return () => {
            cancelled = true;
        };
    }, [selectedSearchHit?.sheet, selectedSearchHit?.cell, mode, source, readySource]);

    return (
        <div className="xlsx-review__preview" aria-label="Предпросмотр Excel">
            <Tabs
                className="flex min-h-0 flex-1 flex-col gap-2"
                selectedKey={mode}
                onSelectionChange={(key) => {
                    if (key === "original" || key === "result" || key === "keys") onMode(key);
                }}
            >
                <Tabs.ListContainer className="max-w-full self-start">
                    <Tabs.List aria-label="Вид предпросмотра Excel">
                        <Tabs.Tab id="original" className="min-w-max whitespace-nowrap">
                            Оригинал с пометками <Tabs.Indicator />
                        </Tabs.Tab>
                        {!sourceOnly && (
                            <Tabs.Tab
                                id="result"
                                isDisabled={!interactive}
                                className="min-w-max whitespace-nowrap"
                            >
                                Итоговый XLSX <Tabs.Indicator />
                            </Tabs.Tab>
                        )}
                        {!sourceOnly && (
                            <Tabs.Tab
                                id="keys"
                                isDisabled={!interactive}
                                className="min-w-max whitespace-nowrap"
                            >
                                Ключи демаскировки <Tabs.Indicator />
                            </Tabs.Tab>
                        )}
                    </Tabs.List>
                </Tabs.ListContainer>
                <Tabs.Panel
                    id={mode}
                    className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden"
                >
                    {original ? selectionDetails : null}
                    {!sheets.length ? (
                        loading || viewerLoading ? (
                            <div className="m-auto w-full max-w-sm px-4">
                                <ReviewPreparationProgress label="Загружаем предпросмотр книги…" />
                            </div>
                        ) : (
                            <div className="m-auto flex flex-col items-center gap-2 text-center">
                                <p role="alert" className="text-danger text-sm">
                                    {sourceError ?? "В книге нет листов для предпросмотра."}
                                </p>
                                {sourceError ? (
                                    <Button variant="secondary" size="sm" onPress={onRetry}>
                                        Повторить
                                    </Button>
                                ) : null}
                            </div>
                        )
                    ) : !showViewer ? (
                        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
                            {previewError ? (
                                <div className="flex flex-col items-start gap-2">
                                    <p className="text-danger text-sm" role="alert">
                                        {previewError}
                                    </p>
                                    <Button variant="secondary" size="sm" onPress={onRetry}>
                                        Повторить
                                    </Button>
                                </div>
                            ) : null}
                            <p className="text-muted text-sm">Ключи содержат исходные значения.</p>
                            {pending ? (
                                <p className="text-muted text-sm">
                                    Ключи обновятся при проверке предложений.
                                </p>
                            ) : null}
                            {masked?.keys ? (
                                <pre
                                    className="overflow-auto [overflow-wrap:anywhere] whitespace-pre-wrap"
                                    aria-label="Ключи демаскировки YAML"
                                >
                                    {masked.keys}
                                </pre>
                            ) : previewError ? null : (
                                <ReviewPreparationProgress label="Готовим ключи демаскировки…" />
                            )}
                        </div>
                    ) : !source ? (
                        <div className="m-auto flex w-full max-w-sm flex-col items-center gap-2 px-4 text-center">
                            {previewError ? (
                                <p className="text-danger text-sm" role="alert">
                                    {previewError}
                                </p>
                            ) : null}
                            {previewError ? (
                                <Button variant="secondary" size="sm" onPress={onRetry}>
                                    Повторить
                                </Button>
                            ) : (
                                <ReviewPreparationProgress label="Готовим предпросмотр книги…" />
                            )}
                        </div>
                    ) : (
                        <>
                            {viewerLoading ? (
                                <ReviewPreparationProgress label="Отображаем книгу…" />
                            ) : sourceError ? (
                                <div className="flex items-center gap-2">
                                    <p role="alert" className="text-danger text-sm">
                                        {sourceError}
                                    </p>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onPress={() => setViewerRetry((value) => value + 1)}
                                    >
                                        Повторить
                                    </Button>
                                </div>
                            ) : null}
                            {original && interactive && sheet ? (
                                <>
                                    <p className="text-muted text-sm">
                                        Выделите ячейку или диапазон и выберите сущность. Можно
                                        также назначить тип целой строке или столбцу.
                                    </p>
                                    <AxisPicker
                                        key={sheet.name}
                                        sheet={sheet}
                                        selectedAxis={selectedAxis}
                                        assignments={assignments}
                                        busy={busy}
                                        onAssign={onAssign}
                                        allowedTypes={allowedTypes}
                                        onManualInput={() => setSelectedAxis(null)}
                                        menuOpen={targetMenuOpen}
                                        onMenuOpenChange={setTargetMenuOpen}
                                    />
                                </>
                            ) : pending ? (
                                <p className="text-muted text-sm">
                                    Предложения на проверке показаны замаскированными.
                                </p>
                            ) : null}
                            <div
                                ref={hostRef}
                                className="xlsx-review__silurus-viewer"
                                aria-busy={
                                    viewerLoading || (!viewerError && readySource !== source)
                                }
                                aria-label={
                                    mode === "original" ? "Исходная книга" : "Итоговая книга"
                                }
                                onKeyDownCapture={() => {
                                    navigationGeneration.current += 1;
                                    navigatingRef.current = false;
                                }}
                                onPointerDownCapture={() => {
                                    draggingRef.current = true;
                                    navigationGeneration.current += 1;
                                    navigatingRef.current = false;
                                }}
                                onPointerUp={() => {
                                    draggingRef.current = false;
                                    if (!original || busy) return;
                                    const viewer = viewerRef.current;
                                    const selection = viewer?.selectionState;
                                    const area = selection ? activeArea(selection) : null;
                                    const sheetName = viewer?.sheetNames[viewer.sheetIndex];
                                    if (interactive && sheetName && area?.kind === "cells")
                                        setSelectedAxis({
                                            sheet: sheetName,
                                            axis: "range",
                                            top: area.top,
                                            left: area.left,
                                            bottom: area.bottom,
                                            right: area.right,
                                        });
                                    if (
                                        sheetName &&
                                        area?.kind === "cells" &&
                                        area.top === area.bottom &&
                                        area.left === area.right
                                    ) {
                                        const item = byCell.get(
                                            cellKey(sheetName, columnName(area.left) + area.top),
                                        )?.[0];
                                        if (item && selected?.id !== item.id) onSelect(item);
                                    }
                                }}
                            />
                            {selectedAxis?.axis === "range" &&
                            selectedAxis.top === selectedAxis.bottom &&
                            selectedAxis.left === selectedAxis.right ? (
                                <XlsxCellTextSelection
                                    key={`${selectedAxis.sheet}:${selectedAxis.top}:${selectedAxis.left}`}
                                    file={originalFile}
                                    sessionId={reviewSessionId}
                                    target={selectedAxis}
                                    onAssign={onAssign}
                                    allowedTypes={allowedTypes}
                                    busy={busy}
                                />
                            ) : null}
                        </>
                    )}
                </Tabs.Panel>
            </Tabs>
        </div>
    );
}
