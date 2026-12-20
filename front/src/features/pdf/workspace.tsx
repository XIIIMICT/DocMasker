"use client";

import { Button, TextArea } from "@heroui/react";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

import { downloadBlob } from "@/features/masking/result-download";
import { protectKeys } from "@/features/protection/crypto";
import { strongerProfile, type ProtectionProfile } from "@/features/protection/profile";

import {
    getPdfDraft,
    pdfFile,
    savePdfDraft,
    type PdfBlock,
    type PdfCandidate,
    type PdfDraft,
    type PdfPage,
    type PdfReview,
} from "./api";
import type { usePdfReview } from "./use-pdf-review";

import "./workspace.css";

type Decision = PdfCandidate & { decision: "pending" | "accepted" | "rejected" };
type Box = [number, number, number, number];
type EditorSelection = { block: number; row?: number; column?: number };
type SpellingIssue = {
    start: number;
    end: number;
    word: string;
    suggestions: string[];
    reason: string;
};

function sourceBox(value: number[] | undefined): Box | null {
    return value?.length === 4 && value.every(Number.isFinite)
        ? [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 0]
        : null;
}

function overlap(a: number[], b: number[]) {
    return (
        (a[0] ?? 0) < (b[2] ?? 0) &&
        (b[0] ?? 0) < (a[2] ?? 0) &&
        (a[1] ?? 0) < (b[3] ?? 0) &&
        (b[1] ?? 0) < (a[3] ?? 0)
    );
}

function bounds(regions: number[][]): Box {
    return [
        Math.min(...regions.map((box) => box[0] ?? 0)),
        Math.min(...regions.map((box) => box[1] ?? 0)),
        Math.max(...regions.map((box) => box[2] ?? 0)),
        Math.max(...regions.map((box) => box[3] ?? 0)),
    ];
}

function PageImage({
    id,
    page,
    decisions,
    focus,
    add,
}: {
    id: string;
    page: PdfPage;
    decisions: Decision[];
    focus: Box | null;
    add: (box: Box) => void;
}) {
    const image = useRef<HTMLImageElement>(null);
    const start = useRef<[number, number] | null>(null);
    function point(event: PointerEvent<HTMLDivElement>): [number, number] | null {
        const rect = image.current?.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return null;
        return [
            Math.max(
                0,
                Math.min(
                    page.width,
                    Math.round(((event.clientX - rect.left) / rect.width) * page.width),
                ),
            ),
            Math.max(
                0,
                Math.min(
                    page.height,
                    Math.round(((event.clientY - rect.top) / rect.height) * page.height),
                ),
            ),
        ];
    }
    return (
        <div
            className="pdf-workspace__image"
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                start.current = point(event);
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerUp={(event) => {
                const end = point(event),
                    first = start.current;
                start.current = null;
                if (!first || !end) return;
                const box: Box = [
                    Math.min(first[0], end[0]),
                    Math.min(first[1], end[1]),
                    Math.max(first[0], end[0]),
                    Math.max(first[1], end[1]),
                ];
                if (box[2] - box[0] > 3 && box[3] - box[1] > 3) add(box);
            }}
        >
            <img
                ref={image}
                alt={`Страница ${page.page}`}
                src={`/api/pdf/jobs/${id}/files/page-${String(page.page).padStart(4, "0")}.png`}
                draggable={false}
            />
            {focus ? (
                <span
                    className="pdf-workspace__region pdf-workspace__region--focus"
                    style={{
                        left: `${(focus[0] / page.width) * 100}%`,
                        top: `${(focus[1] / page.height) * 100}%`,
                        width: `${((focus[2] - focus[0]) / page.width) * 100}%`,
                        height: `${((focus[3] - focus[1]) / page.height) * 100}%`,
                    }}
                />
            ) : null}
            {decisions
                .filter((item) => item.page === page.page && !item.merged_into)
                .flatMap((item) =>
                    item.regions.map((box, index) => (
                        <span
                            key={`${item.id}-${index}`}
                            className={`pdf-workspace__region pdf-workspace__region--${item.decision}`}
                            style={{
                                left: `${((box[0] ?? 0) / page.width) * 100}%`,
                                top: `${((box[1] ?? 0) / page.height) * 100}%`,
                                width: `${(((box[2] ?? 0) - (box[0] ?? 0)) / page.width) * 100}%`,
                                height: `${(((box[3] ?? 0) - (box[1] ?? 0)) / page.height) * 100}%`,
                            }}
                        />
                    )),
                )}
        </div>
    );
}

function initialDecisions(review: PdfReview): Decision[] {
    return review.pages.flatMap((page) =>
        (page.candidates ?? []).map((candidate) => ({
            ...candidate,
            decision: "pending" as const,
        })),
    );
}

function validDraft(value: PdfDraft, review: PdfReview): boolean {
    if (
        value.analysis_id !== review.analysis_id ||
        value.source_sha256 !== review.source_sha256 ||
        !value.checked ||
        typeof value.checked !== "object" ||
        !Array.isArray(value.decisions) ||
        !Array.isArray(value.pages) ||
        value.pages.length !== review.pages.length ||
        typeof value.reversible !== "boolean"
    )
        return false;
    if (
        !value.decisions.every(
            (item) =>
                item &&
                typeof item.id === "string" &&
                typeof item.page === "number" &&
                typeof item.label === "string" &&
                typeof item.label_title === "string" &&
                typeof item.text === "string" &&
                typeof item.raster_sha256 === "string" &&
                ["pending", "accepted", "rejected"].includes(item.decision ?? "") &&
                Array.isArray(item.regions) &&
                item.regions.every(
                    (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite),
                ),
        )
    )
        return false;
    return value.pages.every((page, index) => {
        const original = review.pages[index];
        return (
            !!original &&
            page.page === original.page &&
            page.raster_sha256 === original.raster_sha256 &&
            Array.isArray(page.blocks) &&
            page.blocks.every(
                (block) =>
                    block &&
                    (block.kind === "paragraph"
                        ? typeof block.text === "string"
                        : block.kind === "table" &&
                          Array.isArray(block.rows) &&
                          block.rows.every(
                              (row) =>
                                  Array.isArray(row) &&
                                  row.every((cell) => typeof cell === "string"),
                          )),
            )
        );
    });
}

export function PdfWorkspace({
    pdf,
    onHandoff,
    requestPassword,
    protection = "basic",
}: {
    pdf: ReturnType<typeof usePdfReview>;
    onHandoff: (blob: Blob, format: "docx" | "xlsx", handoff?: unknown) => Promise<void>;
    requestPassword: (minimum: number) => Promise<string>;
    protection?: ProtectionProfile;
}) {
    const review = pdf.review;
    const [pageIndex, setPageIndex] = useState(0);
    const [checked, setChecked] = useState<Record<number, boolean>>({});
    const [decisions, setDecisions] = useState<Decision[]>(() =>
        review ? initialDecisions(review) : [],
    );
    const [pages, setPages] = useState<PdfPage[]>(() =>
        review ? structuredClone(review.pages) : [],
    );
    const [query, setQuery] = useState("");
    const [manualLabel, setManualLabel] = useState(review?.selected_types?.[0] ?? "person");
    const [manualBox, setManualBox] = useState<[string, string, string, string]>(["", "", "", ""]);
    const [editingRegion, setEditingRegion] = useState<string | null>(null);
    const [mergeBox, setMergeBox] = useState<[string, string, string, string]>([
        "1",
        "1",
        "1",
        "2",
    ]);
    const [reversible, setReversible] = useState(false);
    const [localError, setLocalError] = useState("");
    const [downloading, setDownloading] = useState(false);
    const [focus, setFocus] = useState<Box | null>(null);
    const [selection, setSelection] = useState<EditorSelection | null>(null);
    const [issues, setIssues] = useState<SpellingIssue[] | null>(null);
    const [regionText, setRegionText] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);
    const [draftReady, setDraftReady] = useState(false);
    const [draftError, setDraftError] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const revision = useRef(0);
    const savedDraft = useRef("");
    const latestDraft = useRef<PdfDraft | null>(null);
    const saveFlight = useRef<Promise<number> | null>(null);
    const page = pages[pageIndex];
    const pending = decisions.filter((item) => item.decision === "pending");
    const filtered = useMemo(
        () =>
            decisions.filter(
                (item) =>
                    item.page === page?.page &&
                    (!query ||
                        `${item.text} ${item.label_title}`
                            .toLocaleLowerCase()
                            .includes(query.toLocaleLowerCase())),
            ),
        [decisions, page?.page, query],
    );
    const working = pdf.busy || !!pdf.active || submitting || (!!review && !draftReady);
    const minimumProfile = strongerProfile(protection, pdf.protection);
    const minimumPassword = minimumProfile === "strict" ? 12 : 8;

    latestDraft.current = review
        ? {
              analysis_id: review.analysis_id,
              source_sha256: review.source_sha256,
              checked,
              decisions,
              pages: pages.map((item) => ({
                  page: item.page,
                  raster_sha256: item.raster_sha256,
                  blocks: item.blocks ?? [],
              })),
              reversible,
          }
        : null;

    useEffect(() => {
        if (!review || !pdf.reviewId) return;
        const controller = new AbortController();
        setDraftReady(false);
        setDraftError("");
        void getPdfDraft(pdf.reviewId, controller.signal)
            .then((value) => {
                if (controller.signal.aborted) return;
                revision.current = value.revision;
                if (value.draft) {
                    if (!validDraft(value.draft, review))
                        throw new Error(
                            "Сохранённые исправления повреждены. Откройте проверку заново.",
                        );
                    setChecked(value.draft.checked);
                    setDecisions(value.draft.decisions as Decision[]);
                    setPages(
                        review.pages.map((item, index) => ({
                            ...item,
                            blocks: value.draft?.pages[index]?.blocks ?? [],
                        })),
                    );
                    setReversible(value.draft.reversible);
                    savedDraft.current = JSON.stringify(value.draft);
                } else {
                    setChecked({});
                    setDecisions(initialDecisions(review));
                    setPages(structuredClone(review.pages));
                    setReversible(false);
                    savedDraft.current = "";
                }
                setDraftReady(true);
            })
            .catch((cause: unknown) => {
                if (!controller.signal.aborted)
                    setDraftError(
                        cause instanceof Error ? cause.message : "Не удалось открыть исправления.",
                    );
            });
        return () => controller.abort();
    }, [pdf.reviewId, review?.analysis_id]);

    async function flushDraft(): Promise<number> {
        if (saveFlight.current) return saveFlight.current;
        if (!pdf.reviewId || !latestDraft.current) throw new Error("Проверка PDF недоступна.");
        const id = pdf.reviewId;
        const flight = (async () => {
            while (latestDraft.current) {
                const draft = latestDraft.current;
                const encoded = JSON.stringify(draft);
                if (encoded === savedDraft.current) return revision.current;
                const result = await savePdfDraft(id, revision.current, draft);
                revision.current = result.revision;
                savedDraft.current = encoded;
            }
            throw new Error("Проверка PDF недоступна.");
        })();
        saveFlight.current = flight;
        try {
            const result = await flight;
            setDraftError("");
            return result;
        } catch (cause) {
            setDraftError(
                cause instanceof Error ? cause.message : "Не удалось сохранить исправления.",
            );
            throw cause;
        } finally {
            if (saveFlight.current === flight) saveFlight.current = null;
        }
    }

    async function closeWorkspace() {
        if (submitting) return;
        if (!draftReady) {
            pdf.close();
            return;
        }
        setSubmitting(true);
        try {
            await flushDraft();
            pdf.close();
        } catch {
            // Keep the editor open with its existing save error and in-memory edits.
        } finally {
            setSubmitting(false);
        }
    }

    useEffect(() => {
        if (!draftReady || !review) return;
        const timer = setTimeout(() => {
            void flushDraft().catch(() => {});
        }, 400);
        return () => {
            clearTimeout(timer);
            void flushDraft().catch(() => {});
        };
    }, [draftReady, checked, decisions, pages, reversible, review?.analysis_id]);

    useEffect(() => {
        if (pdf.output) setDirty(false);
    }, [pdf.output?.id]);

    function changed() {
        setDirty(true);
        setIssues(null);
        if (page) setChecked((items) => ({ ...items, [page.page]: false }));
    }

    function setDecision(id: string, value: "accepted" | "rejected") {
        changed();
        setDecisions((current) =>
            current.map((item) => (item.id === id ? { ...item, decision: value } : item)),
        );
    }
    function add(box: Box) {
        if (working) return;
        if (
            !page ||
            !box.every(Number.isFinite) ||
            box[0] >= box[2] ||
            box[1] >= box[3] ||
            box[0] < 0 ||
            box[1] < 0 ||
            box[2] > page.width ||
            box[3] > page.height
        ) {
            setLocalError("Проверьте координаты области на странице.");
            return;
        }
        setLocalError("");
        changed();
        setDecisions((current) => [
            ...current,
            {
                id: `manual-${crypto.randomUUID()}`,
                page: page.page,
                label: manualLabel,
                label_title: "Ручная область",
                text: "Область, выбранная вручную",
                raster_sha256: page.raster_sha256,
                regions: [box],
                review_kind: "manual",
                decision: "accepted",
            },
        ]);
    }
    function editRegion(id: string) {
        const item = decisions.find((candidate) => candidate.id === id);
        if (
            !item ||
            item.merged_into ||
            decisions.some((candidate) => candidate.merged_into === id)
        )
            return;
        const box = bounds(item.regions);
        setEditingRegion(id);
        setManualLabel(item.label);
        setManualBox(box.map(String) as [string, string, string, string]);
        setFocus(box);
    }
    function saveRegion(box: Box) {
        if (
            !page ||
            !editingRegion ||
            !box.every(Number.isFinite) ||
            box[0] < 0 ||
            box[1] < 0 ||
            box[0] >= box[2] ||
            box[1] >= box[3] ||
            box[2] > page.width ||
            box[3] > page.height
        ) {
            setLocalError("Проверьте координаты области на странице.");
            return;
        }
        setLocalError("");
        changed();
        setDecisions((current) =>
            current.map((item) =>
                item.id === editingRegion
                    ? {
                          ...item,
                          label: manualLabel,
                          regions: [box],
                          review_kind: "manual",
                          decision: "accepted",
                      }
                    : item,
            ),
        );
        setEditingRegion(null);
        setFocus(null);
    }
    function removeManual(id: string) {
        changed();
        setDecisions((current) =>
            current
                .filter((item) => item.id !== id)
                .map((item) => {
                    if (item.merged_into !== id) return item;
                    const { merged_into: _merged, ...rest } = item;
                    return { ...rest, decision: "pending" as const };
                }),
        );
    }
    function mergeOverlaps() {
        if (!page) return;
        changed();
        setDecisions((current) => {
            const next = [...current];
            const roots = next.filter(
                (item) =>
                    item.page === page.page && item.decision === "accepted" && !item.merged_into,
            );
            const consumed = new Set<string>();
            for (const root of roots) {
                if (consumed.has(root.id)) continue;
                const group = [root];
                let area = bounds(root.regions);
                let changed = true;
                while (changed) {
                    changed = false;
                    for (const candidate of roots) {
                        if (
                            group.includes(candidate) ||
                            consumed.has(candidate.id) ||
                            !candidate.regions.some((region) => overlap(area, region))
                        )
                            continue;
                        group.push(candidate);
                        area = bounds([area, ...candidate.regions]);
                        changed = true;
                    }
                }
                if (group.length < 2) continue;
                const id = `manual-${crypto.randomUUID()}`;
                const rootIds = new Set(group.map((item) => item.id));
                for (let index = 0; index < next.length; index += 1) {
                    const item = next[index];
                    if (
                        item &&
                        (rootIds.has(item.id) ||
                            (item.merged_into && rootIds.has(item.merged_into)))
                    )
                        next[index] = { ...item, merged_into: id };
                }
                group.forEach((item) => consumed.add(item.id));
                next.push({
                    id,
                    page: page.page,
                    label: group[0]?.label ?? manualLabel,
                    label_title: "Объединённая область",
                    text: "Объединённая область",
                    raster_sha256: page.raster_sha256,
                    regions: [area],
                    review_kind: "manual",
                    decision: "accepted",
                });
            }
            return next;
        });
    }

    function updateBlock(index: number, block: PdfBlock) {
        changed();
        setPages((current) =>
            current.map((item, pos) =>
                pos === pageIndex
                    ? {
                          ...item,
                          blocks: (item.blocks ?? []).map((value, i) =>
                              i === index ? block : value,
                          ),
                      }
                    : item,
            ),
        );
    }

    function updateBlocks(blocks: PdfBlock[]) {
        changed();
        setPages((current) =>
            current.map((item, pos) => (pos === pageIndex ? { ...item, blocks } : item)),
        );
    }

    function mergeCells(index: number, block: Extract<PdfBlock, { kind: "table" }>) {
        const [a, b, c, d] = mergeBox.map((value) => Number(value) - 1);
        if (
            [a, b, c, d].some((value) => !Number.isInteger(value)) ||
            a === undefined ||
            b === undefined ||
            c === undefined ||
            d === undefined ||
            a < 0 ||
            b < 0 ||
            c < a ||
            d < b ||
            c >= block.rows.length ||
            d >= (block.rows[0]?.length ?? 0) ||
            (a === c && b === d)
        ) {
            setLocalError("Укажите прямоугольный диапазон из нескольких ячеек.");
            return;
        }
        for (let row = a; row <= c; row += 1)
            for (let col: number = b; col <= d; col += 1) {
                if ((row !== a || col !== b) && block.rows[row]?.[col]) {
                    setLocalError(
                        "Перед объединением очистите все ячейки диапазона, кроме первой.",
                    );
                    return;
                }
                if (
                    block.merges?.some(
                        ([r1, c1, r2, c2]) =>
                            row >= (r1 ?? 0) &&
                            row <= (r2 ?? -1) &&
                            col >= (c1 ?? 0) &&
                            col <= (c2 ?? -1),
                    )
                ) {
                    setLocalError("Выбранные ячейки уже входят в объединение.");
                    return;
                }
            }
        setLocalError("");
        updateBlock(index, { ...block, merges: [...(block.merges ?? []), [a, b, c, d]] });
    }

    function editorText(): string | null {
        if (!selection || !page) return null;
        const block = page.blocks?.[selection.block];
        if (block?.kind === "paragraph" && selection.row === undefined) return block.text;
        if (
            block?.kind === "table" &&
            selection.row !== undefined &&
            selection.column !== undefined
        )
            return block.rows[selection.row]?.[selection.column] ?? null;
        return null;
    }

    function editSelection(text: string) {
        if (!selection || !page) return;
        const block = page.blocks?.[selection.block];
        if (block?.kind === "paragraph" && selection.row === undefined)
            updateBlock(selection.block, { ...block, text });
        if (
            block?.kind === "table" &&
            selection.row !== undefined &&
            selection.column !== undefined
        ) {
            const rows = block.rows.map((row, i) =>
                row.map((value, j) =>
                    i === selection.row && j === selection.column ? text : value,
                ),
            );
            updateBlock(selection.block, { ...block, rows });
        }
    }

    async function checkSpelling() {
        const text = editorText();
        if (!review || text === null) return;
        setLocalError("");
        try {
            const result = await pdf.helper("convert_spelling", {
                analysis_id: review.analysis_id,
                source_sha256: review.source_sha256,
                text,
            });
            if (
                !result ||
                typeof result !== "object" ||
                !("issues" in result) ||
                !Array.isArray(result.issues)
            )
                throw new Error("Результат проверки недоступен.");
            const valid = result.issues.filter(
                (item: unknown): item is SpellingIssue =>
                    !!item &&
                    typeof item === "object" &&
                    "start" in item &&
                    typeof item.start === "number" &&
                    "end" in item &&
                    typeof item.end === "number" &&
                    "word" in item &&
                    typeof item.word === "string" &&
                    "reason" in item &&
                    typeof item.reason === "string" &&
                    "suggestions" in item &&
                    Array.isArray(item.suggestions) &&
                    item.suggestions.every((value: unknown) => typeof value === "string"),
            );
            setIssues(valid);
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setLocalError(
                    cause instanceof Error ? cause.message : "Проверка орфографии недоступна.",
                );
        }
    }

    async function recognizeRegion() {
        if (!review || !page || !focus) return;
        setLocalError("");
        setRegionText(null);
        try {
            const result = await pdf.helper("convert_reocr", {
                analysis_id: review.analysis_id,
                source_sha256: review.source_sha256,
                page: page.page,
                raster_sha256: page.raster_sha256,
                box: focus.map(Math.round),
            });
            if (
                !result ||
                typeof result !== "object" ||
                !("text" in result) ||
                typeof result.text !== "string"
            )
                throw new Error("Результат распознавания недоступен.");
            setRegionText(result.text);
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setLocalError(
                    cause instanceof Error ? cause.message : "Не удалось распознать область.",
                );
        }
    }

    async function download(name: string, protectedKeys = false) {
        if (!pdf.output || downloading) return;
        setDownloading(true);
        setLocalError("");
        try {
            const password = protectedKeys ? await requestPassword(minimumPassword) : null;
            let blob = await pdfFile(pdf.output.id, name);
            if (password) blob = await protectKeys(blob, password, minimumPassword);
            downloadBlob(blob, name);
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setLocalError(cause instanceof Error ? cause.message : "Не удалось скачать файл.");
        } finally {
            setDownloading(false);
        }
    }

    async function handoff() {
        if (!pdf.output || downloading) return;
        const format = pdf.output.action === "convert_xlsx" ? "xlsx" : "docx";
        setDownloading(true);
        setLocalError("");
        try {
            const blob = await pdfFile(pdf.output.id, `recognized.${format}`);
            const handoff: unknown =
                format === "xlsx"
                    ? JSON.parse(await (await pdfFile(pdf.output.id, "handoff.json")).text())
                    : undefined;
            await onHandoff(blob, format, handoff);
        } catch (cause) {
            setLocalError(
                cause instanceof Error
                    ? cause.message
                    : "Не удалось передать файл на маскирование.",
            );
        } finally {
            setDownloading(false);
        }
    }

    async function submit() {
        if (!review || !draftReady || submitting) return;
        const manualReviewed = pages.filter((item) => checked[item.page]).map((item) => item.page);
        if (manualReviewed.length !== pages.length) {
            setLocalError("Подтвердите проверку каждой страницы.");
            return;
        }
        if (pdf.target === "pdf" && pending.length) {
            setLocalError("Примите или отклоните все найденные области.");
            return;
        }
        setSubmitting(true);
        setLocalError("");
        try {
            const savedRevision = await flushDraft();
            const draft = latestDraft.current;
            if (!draft) throw new Error("Проверка PDF недоступна.");
            if (pdf.target === "pdf") {
                await pdf.submit(
                    "mask_export",
                    {
                        analysis_id: review.analysis_id,
                        source_sha256: review.source_sha256,
                        selected_types: review.selected_types,
                        manual_reviewed: manualReviewed,
                        decisions: draft.decisions,
                    },
                    draft.reversible,
                    savedRevision,
                );
            } else {
                const corrected = draft.pages.map((item) => ({
                    ...item,
                    checked: !!draft.checked[item.page],
                }));
                await pdf.submit(
                    pdf.target === "xlsx" ? "convert_xlsx" : "convert_docx",
                    {
                        analysis_id: review.analysis_id,
                        source_sha256: review.source_sha256,
                        pages: corrected,
                    },
                    false,
                    savedRevision,
                );
            }
        } catch (cause) {
            setLocalError(
                cause instanceof Error ? cause.message : "Не удалось сохранить проверку.",
            );
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <section className="pdf-workspace" aria-label="Проверка PDF">
            <header className="pdf-workspace__header">
                <div>
                    <h1>
                        {pdf.target === "pdf"
                            ? "Проверка областей PDF"
                            : "Распознанный текст и таблицы"}
                    </h1>
                    <p>OCR может пропустить данные. Сверьте каждую страницу с изображением.</p>
                    <p>
                        Профиль обработки:{" "}
                        {
                            { basic: "базовый", enhanced: "повышенный", strict: "строгий" }[
                                pdf.protection
                            ]
                        }
                        . Выбор выше применяется к новым документам.
                    </p>
                </div>
                <div className="pdf-workspace__actions">
                    {pdf.target !== "pdf" ? (
                        <label>
                            Формат результата{" "}
                            <select
                                disabled={working}
                                value={pdf.target}
                                onChange={(event) =>
                                    pdf.setDestination(
                                        event.currentTarget.value === "xlsx" ? "xlsx" : "docx",
                                    )
                                }
                            >
                                <option value="docx">DOCX</option>
                                <option value="xlsx">XLSX</option>
                            </select>
                        </label>
                    ) : null}
                    {working ? (
                        <Button variant="tertiary" onPress={() => void pdf.cancel()}>
                            Отменить обработку
                        </Button>
                    ) : null}
                    <Button
                        variant="tertiary"
                        isDisabled={submitting}
                        onPress={() => void closeWorkspace()}
                    >
                        Вернуться к файлу
                    </Button>
                </div>
            </header>
            {working ? (
                <div className="job-progress" role="status">
                    <span>Обработка PDF</span>
                    <progress max={100} value={pdf.status?.progress ?? 0} />
                    <span>{pdf.status?.progress ?? 0}%</span>
                </div>
            ) : null}
            {pdf.error || localError || draftError ? (
                <p className="pdf-workspace__error" role="alert">
                    {pdf.error || localError || draftError}
                </p>
            ) : null}
            {draftError && !draftReady ? (
                <Button variant="tertiary" onPress={() => window.location.reload()}>
                    Открыть проверку заново
                </Button>
            ) : null}
            {review && page && pdf.reviewId ? (
                <>
                    <div className="pdf-workspace__toolbar">
                        <Button
                            size="sm"
                            variant="tertiary"
                            isDisabled={working || pageIndex === 0}
                            onPress={() => {
                                setPageIndex((value) => value - 1);
                                setEditingRegion(null);
                                setFocus(null);
                                setSelection(null);
                                setIssues(null);
                                setRegionText(null);
                            }}
                        >
                            Назад
                        </Button>
                        <span>
                            Страница {pageIndex + 1} из {pages.length}
                        </span>
                        <Button
                            size="sm"
                            variant="tertiary"
                            isDisabled={working || pageIndex + 1 >= pages.length}
                            onPress={() => {
                                setPageIndex((value) => value + 1);
                                setEditingRegion(null);
                                setFocus(null);
                                setSelection(null);
                                setIssues(null);
                                setRegionText(null);
                            }}
                        >
                            Дальше
                        </Button>
                        <Button
                            size="sm"
                            variant="tertiary"
                            isDisabled={working}
                            onPress={() => {
                                if (
                                    window.confirm(
                                        "Поворот страницы сбросит текущие исправления и подтверждения. Продолжить?",
                                    )
                                )
                                    void pdf.submit(
                                        pdf.target === "pdf" ? "mask_rotate" : "convert_rotate",
                                        {
                                            page: page.page,
                                            angle: 90,
                                            analysis_id: review.analysis_id,
                                            source_sha256: review.source_sha256,
                                            raster_sha256: page.raster_sha256,
                                        },
                                    );
                            }}
                        >
                            Повернуть на 90°
                        </Button>
                    </div>
                    <div className="pdf-workspace__grid">
                        <div className="pdf-workspace__pane">
                            <h2>Исходная страница</h2>
                            <p>
                                {pdf.target === "pdf"
                                    ? "Выделите прямоугольник мышью или укажите координаты."
                                    : "Выберите текст или ячейку, чтобы увидеть исходную область. Можно выделить область для повторного распознавания."}
                            </p>
                            <PageImage
                                id={pdf.reviewId}
                                page={page}
                                decisions={pdf.target === "pdf" ? decisions : []}
                                focus={focus}
                                add={
                                    pdf.target === "pdf"
                                        ? (box) => {
                                              if (editingRegion) {
                                                  setManualBox(
                                                      box.map(String) as [
                                                          string,
                                                          string,
                                                          string,
                                                          string,
                                                      ],
                                                  );
                                                  setFocus(box);
                                              } else add(box);
                                          }
                                        : (box) => {
                                              if (!working) {
                                                  setFocus(box);
                                                  setRegionText(null);
                                              }
                                          }
                                }
                            />
                        </div>
                        <div className="pdf-workspace__pane">
                            {pdf.target === "pdf" ? (
                                <>
                                    <h2>Найденные области · осталось {pending.length}</h2>
                                    <label>
                                        Поиск{" "}
                                        <input
                                            value={query}
                                            onChange={(event) =>
                                                setQuery(event.currentTarget.value)
                                            }
                                        />
                                    </label>
                                    <div className="pdf-workspace__actions">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={working}
                                            onPress={() => {
                                                changed();
                                                setDecisions((items) =>
                                                    items.map((item) =>
                                                        item.page === page.page &&
                                                        item.decision === "pending"
                                                            ? { ...item, decision: "accepted" }
                                                            : item,
                                                    ),
                                                );
                                            }}
                                        >
                                            Принять на странице
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            isDisabled={working}
                                            onPress={mergeOverlaps}
                                        >
                                            Объединить пересечения
                                        </Button>
                                    </div>
                                    {filtered.map((item) => (
                                        <article key={item.id} className="pdf-workspace__candidate">
                                            <strong>{item.label_title}</strong>
                                            <p>{item.text}</p>
                                            <small>
                                                {item.decision === "pending"
                                                    ? "Не проверено"
                                                    : item.decision === "accepted"
                                                      ? "Принято"
                                                      : "Отклонено"}
                                            </small>
                                            <div className="pdf-workspace__actions">
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    isDisabled={working || !!item.merged_into}
                                                    onPress={() => setDecision(item.id, "accepted")}
                                                >
                                                    Принять
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={working || !!item.merged_into}
                                                    onPress={() => setDecision(item.id, "rejected")}
                                                >
                                                    Отклонить
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={
                                                        working ||
                                                        !!item.merged_into ||
                                                        decisions.some(
                                                            (candidate) =>
                                                                candidate.merged_into === item.id,
                                                        )
                                                    }
                                                    onPress={() => editRegion(item.id)}
                                                >
                                                    Изменить область
                                                </Button>
                                                {item.id.startsWith("manual-") &&
                                                !item.merged_into ? (
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={working}
                                                        onPress={() => removeManual(item.id)}
                                                    >
                                                        Удалить область
                                                    </Button>
                                                ) : null}
                                            </div>
                                        </article>
                                    ))}
                                    <fieldset>
                                        <legend>
                                            {editingRegion ? "Изменение области" : "Ручная область"}
                                        </legend>
                                        <label>
                                            Категория{" "}
                                            <select
                                                value={manualLabel}
                                                onChange={(event) =>
                                                    setManualLabel(event.currentTarget.value)
                                                }
                                            >
                                                {review.selected_types?.map((id) => (
                                                    <option key={id} value={id}>
                                                        {id}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <div className="pdf-workspace__coordinates">
                                            {manualBox.map((value, index) => (
                                                <label key={index}>
                                                    {["X1", "Y1", "X2", "Y2"][index]}
                                                    <input
                                                        type="number"
                                                        value={value}
                                                        onChange={(event) => {
                                                            const next = event.currentTarget.value;
                                                            setManualBox(
                                                                (current) =>
                                                                    current.map((item, i) =>
                                                                        i === index ? next : item,
                                                                    ) as [
                                                                        string,
                                                                        string,
                                                                        string,
                                                                        string,
                                                                    ],
                                                            );
                                                        }}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={
                                                working ||
                                                manualBox.some((value) => value.trim() === "")
                                            }
                                            onPress={() =>
                                                editingRegion
                                                    ? saveRegion(manualBox.map(Number) as Box)
                                                    : add(manualBox.map(Number) as Box)
                                            }
                                        >
                                            {editingRegion
                                                ? "Сохранить область"
                                                : "Добавить область"}
                                        </Button>
                                        {editingRegion ? (
                                            <Button
                                                size="sm"
                                                variant="tertiary"
                                                onPress={() => {
                                                    setEditingRegion(null);
                                                    setFocus(null);
                                                }}
                                            >
                                                Отменить изменение
                                            </Button>
                                        ) : null}
                                    </fieldset>
                                </>
                            ) : (
                                <>
                                    <h2>Распознанное содержимое</h2>
                                    {page.warnings?.map((warning) => (
                                        <p key={warning} className="pdf-workspace__error">
                                            {warning}
                                        </p>
                                    ))}
                                    {(page.blocks ?? []).map((block, index) =>
                                        block.kind === "paragraph" ? (
                                            <div key={index}>
                                                <label>
                                                    Текст
                                                    <TextArea
                                                        value={block.text}
                                                        disabled={working}
                                                        onFocus={() => {
                                                            setSelection({ block: index });
                                                            setFocus(sourceBox(block.source_box));
                                                            setIssues(null);
                                                        }}
                                                        onChange={(event) =>
                                                            updateBlock(index, {
                                                                ...block,
                                                                text: event.currentTarget.value,
                                                            })
                                                        }
                                                        rows={3}
                                                    />
                                                </label>
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={working}
                                                    onPress={() => {
                                                        updateBlocks(
                                                            (page.blocks ?? []).filter(
                                                                (_, i) => i !== index,
                                                            ),
                                                        );
                                                        setSelection(null);
                                                    }}
                                                >
                                                    Удалить фрагмент
                                                </Button>
                                            </div>
                                        ) : (
                                            <div key={index} className="pdf-workspace__table">
                                                <strong>Таблица</strong>
                                                {block.rows.map((row, rowIndex) => (
                                                    <div
                                                        key={rowIndex}
                                                        className="pdf-workspace__row"
                                                    >
                                                        {row.map((cell, column) => (
                                                            <input
                                                                key={column}
                                                                value={cell}
                                                                disabled={
                                                                    working ||
                                                                    block.merges?.some(
                                                                        ([a, b, c, d]) =>
                                                                            rowIndex >= (a ?? 0) &&
                                                                            rowIndex <= (c ?? -1) &&
                                                                            column >= (b ?? 0) &&
                                                                            column <= (d ?? -1) &&
                                                                            (rowIndex !== a ||
                                                                                column !== b),
                                                                    )
                                                                }
                                                                aria-label={`Строка ${rowIndex + 1}, столбец ${column + 1}`}
                                                                onFocus={() => {
                                                                    setSelection({
                                                                        block: index,
                                                                        row: rowIndex,
                                                                        column,
                                                                    });
                                                                    setFocus(
                                                                        sourceBox(
                                                                            block.source_cells?.find(
                                                                                (item) =>
                                                                                    item.row ===
                                                                                        rowIndex &&
                                                                                    item.column ===
                                                                                        column,
                                                                            )?.box,
                                                                        ),
                                                                    );
                                                                    setIssues(null);
                                                                }}
                                                                onChange={(event) => {
                                                                    const rows = block.rows.map(
                                                                        (values, i) =>
                                                                            values.map((value, j) =>
                                                                                i === rowIndex &&
                                                                                j === column
                                                                                    ? event
                                                                                          .currentTarget
                                                                                          .value
                                                                                    : value,
                                                                            ),
                                                                    );
                                                                    updateBlock(index, {
                                                                        ...block,
                                                                        rows,
                                                                    });
                                                                }}
                                                            />
                                                        ))}
                                                    </div>
                                                ))}
                                                <div className="pdf-workspace__actions">
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={
                                                            working ||
                                                            block.rows.length >= 100 ||
                                                            !!block.merges?.length
                                                        }
                                                        onPress={() =>
                                                            updateBlock(index, {
                                                                ...block,
                                                                rows: [
                                                                    ...block.rows,
                                                                    (block.rows[0] ?? []).map(
                                                                        () => "",
                                                                    ),
                                                                ],
                                                            })
                                                        }
                                                    >
                                                        Добавить строку
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={
                                                            working ||
                                                            block.rows.length <= 1 ||
                                                            !!block.merges?.length
                                                        }
                                                        onPress={() =>
                                                            updateBlock(index, {
                                                                ...block,
                                                                rows: block.rows.slice(0, -1),
                                                            })
                                                        }
                                                    >
                                                        Удалить последнюю строку
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={
                                                            working ||
                                                            (block.rows[0]?.length ?? 0) >= 15 ||
                                                            !!block.merges?.length
                                                        }
                                                        onPress={() =>
                                                            updateBlock(index, {
                                                                ...block,
                                                                rows: block.rows.map((row) => [
                                                                    ...row,
                                                                    "",
                                                                ]),
                                                            })
                                                        }
                                                    >
                                                        Добавить столбец
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={
                                                            working ||
                                                            (block.rows[0]?.length ?? 0) <= 1 ||
                                                            !!block.merges?.length
                                                        }
                                                        onPress={() =>
                                                            updateBlock(index, {
                                                                ...block,
                                                                rows: block.rows.map((row) =>
                                                                    row.slice(0, -1),
                                                                ),
                                                            })
                                                        }
                                                    >
                                                        Удалить последний столбец
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={working}
                                                        onPress={() => {
                                                            updateBlocks(
                                                                (page.blocks ?? []).filter(
                                                                    (_, i) => i !== index,
                                                                ),
                                                            );
                                                            setSelection(null);
                                                        }}
                                                    >
                                                        Удалить таблицу
                                                    </Button>
                                                </div>
                                                <fieldset>
                                                    <legend>Объединение ячеек</legend>
                                                    <div className="pdf-workspace__coordinates">
                                                        {mergeBox.map((value, position) => (
                                                            <label key={position}>
                                                                {
                                                                    [
                                                                        "Строка от",
                                                                        "Столбец от",
                                                                        "Строка до",
                                                                        "Столбец до",
                                                                    ][position]
                                                                }
                                                                <input
                                                                    type="number"
                                                                    min="1"
                                                                    value={value}
                                                                    onChange={(event) => {
                                                                        const next =
                                                                            event.currentTarget
                                                                                .value;
                                                                        setMergeBox(
                                                                            (current) =>
                                                                                current.map(
                                                                                    (item, i) =>
                                                                                        i ===
                                                                                        position
                                                                                            ? next
                                                                                            : item,
                                                                                ) as [
                                                                                    string,
                                                                                    string,
                                                                                    string,
                                                                                    string,
                                                                                ],
                                                                        );
                                                                    }}
                                                                />
                                                            </label>
                                                        ))}
                                                    </div>
                                                    <Button
                                                        size="sm"
                                                        variant="tertiary"
                                                        isDisabled={working}
                                                        onPress={() => mergeCells(index, block)}
                                                    >
                                                        Объединить ячейки
                                                    </Button>
                                                    {block.merges?.map((area, position) => (
                                                        <div key={position}>
                                                            <span>
                                                                Строки {(area[0] ?? 0) + 1}–
                                                                {(area[2] ?? 0) + 1}, столбцы{" "}
                                                                {(area[1] ?? 0) + 1}–
                                                                {(area[3] ?? 0) + 1}
                                                            </span>{" "}
                                                            <Button
                                                                size="sm"
                                                                variant="tertiary"
                                                                isDisabled={working}
                                                                onPress={() =>
                                                                    updateBlock(index, {
                                                                        ...block,
                                                                        merges:
                                                                            block.merges?.filter(
                                                                                (_, i) =>
                                                                                    i !== position,
                                                                            ) ?? [],
                                                                    })
                                                                }
                                                            >
                                                                Разъединить
                                                            </Button>
                                                        </div>
                                                    ))}
                                                </fieldset>
                                            </div>
                                        ),
                                    )}
                                    <div className="pdf-workspace__actions">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={working}
                                            onPress={() =>
                                                updateBlocks([
                                                    ...(page.blocks ?? []),
                                                    { kind: "paragraph", text: "" },
                                                ])
                                            }
                                        >
                                            Добавить текст
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={working}
                                            onPress={() =>
                                                updateBlocks([
                                                    ...(page.blocks ?? []),
                                                    { kind: "table", rows: [[""]] },
                                                ])
                                            }
                                        >
                                            Добавить таблицу
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            isDisabled={working || editorText() === null}
                                            onPress={() => void checkSpelling()}
                                        >
                                            Проверить выбранный текст
                                        </Button>
                                    </div>
                                    {issues ? (
                                        <section aria-label="Словарные предложения">
                                            <h3>Словарные предложения</h3>
                                            {!issues.length ? (
                                                <p>Предложений нет. Сверьте текст со сканом.</p>
                                            ) : (
                                                issues.map((issue, index) => (
                                                    <div key={`${issue.start}-${index}`}>
                                                        <span>
                                                            {issue.word}: {issue.reason}
                                                        </span>
                                                        {issue.suggestions.map((suggestion) => (
                                                            <Button
                                                                key={suggestion}
                                                                size="sm"
                                                                variant="tertiary"
                                                                isDisabled={working}
                                                                onPress={() => {
                                                                    const chars = Array.from(
                                                                        editorText() ?? "",
                                                                    );
                                                                    if (
                                                                        chars
                                                                            .slice(
                                                                                issue.start,
                                                                                issue.end,
                                                                            )
                                                                            .join("") !== issue.word
                                                                    ) {
                                                                        setIssues(null);
                                                                        return;
                                                                    }
                                                                    editSelection(
                                                                        [
                                                                            ...chars.slice(
                                                                                0,
                                                                                issue.start,
                                                                            ),
                                                                            suggestion,
                                                                            ...chars.slice(
                                                                                issue.end,
                                                                            ),
                                                                        ].join(""),
                                                                    );
                                                                }}
                                                            >
                                                                {suggestion}
                                                            </Button>
                                                        ))}
                                                    </div>
                                                ))
                                            )}
                                        </section>
                                    ) : null}
                                    <fieldset>
                                        <legend>Повторное распознавание области</legend>
                                        <div className="pdf-workspace__coordinates">
                                            {manualBox.map((value, index) => (
                                                <label key={index}>
                                                    {["X1", "Y1", "X2", "Y2"][index]}
                                                    <input
                                                        type="number"
                                                        value={value}
                                                        onChange={(event) => {
                                                            const next = event.currentTarget.value;
                                                            setManualBox(
                                                                (current) =>
                                                                    current.map((item, i) =>
                                                                        i === index ? next : item,
                                                                    ) as [
                                                                        string,
                                                                        string,
                                                                        string,
                                                                        string,
                                                                    ],
                                                            );
                                                        }}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            isDisabled={
                                                working ||
                                                manualBox.some((value) => value.trim() === "")
                                            }
                                            onPress={() => {
                                                const box = manualBox.map(Number) as Box;
                                                if (
                                                    box.every(Number.isFinite) &&
                                                    box[0] >= 0 &&
                                                    box[1] >= 0 &&
                                                    box[0] < box[2] &&
                                                    box[1] < box[3] &&
                                                    box[2] <= page.width &&
                                                    box[3] <= page.height
                                                ) {
                                                    setFocus(box);
                                                    setRegionText(null);
                                                } else
                                                    setLocalError(
                                                        "Проверьте координаты области на странице.",
                                                    );
                                            }}
                                        >
                                            Выбрать по координатам
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            isDisabled={working || !focus}
                                            onPress={() => void recognizeRegion()}
                                        >
                                            Распознать область
                                        </Button>
                                        {regionText !== null ? (
                                            <>
                                                <label>
                                                    Результат
                                                    <TextArea
                                                        value={regionText}
                                                        onChange={(event) =>
                                                            setRegionText(event.currentTarget.value)
                                                        }
                                                        rows={3}
                                                    />
                                                </label>
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={working || editorText() === null}
                                                    onPress={() => {
                                                        editSelection(regionText);
                                                        setRegionText(null);
                                                    }}
                                                >
                                                    Заменить выбранный фрагмент
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="tertiary"
                                                    isDisabled={working}
                                                    onPress={() => {
                                                        updateBlocks([
                                                            ...(page.blocks ?? []),
                                                            { kind: "paragraph", text: regionText },
                                                        ]);
                                                        setRegionText(null);
                                                    }}
                                                >
                                                    Добавить как текст
                                                </Button>
                                            </>
                                        ) : null}
                                    </fieldset>
                                </>
                            )}
                            <label className="pdf-workspace__check">
                                <input
                                    type="checkbox"
                                    disabled={working}
                                    checked={!!checked[page.page]}
                                    onChange={(event) => {
                                        const next = event.currentTarget.checked;
                                        setDirty(true);
                                        setChecked((items) => ({ ...items, [page.page]: next }));
                                    }}
                                />{" "}
                                Я проверил страницу, включая пропущенные фрагменты
                            </label>
                        </div>
                    </div>
                    <footer className="pdf-workspace__footer">
                        {pdf.target === "pdf" ? (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={reversible}
                                    disabled={working}
                                    onChange={(event) => {
                                        setDirty(true);
                                        setReversible(event.currentTarget.checked);
                                    }}
                                />{" "}
                                Создать отдельные ключи восстановления пикселей
                            </label>
                        ) : (
                            <p>Распознанный файл содержит незамаскированные данные.</p>
                        )}
                        <Button isDisabled={working} onPress={() => void submit()}>
                            {pdf.target === "pdf"
                                ? "Подтвердить и подготовить PDF"
                                : "Подготовить распознанный файл"}
                        </Button>
                        {pdf.output && dirty ? (
                            <p>Проверка изменена. Подготовьте новый файл для скачивания.</p>
                        ) : null}
                        {pdf.output && !dirty ? (
                            <div className="pdf-workspace__actions">
                                {pdf.output.action === "mask_export" ? (
                                    <>
                                        <Button
                                            variant="secondary"
                                            isDisabled={downloading}
                                            onPress={() => void download("masked.pdf")}
                                        >
                                            Скачать PDF
                                        </Button>
                                        {pdf.output.reversible ? (
                                            <>
                                                {minimumProfile === "basic" ? (
                                                    <Button
                                                        variant="secondary"
                                                        isDisabled={downloading}
                                                        onPress={() => void download("keys.yaml")}
                                                    >
                                                        Скачать ключи
                                                    </Button>
                                                ) : null}
                                                <Button
                                                    variant="tertiary"
                                                    isDisabled={downloading}
                                                    onPress={() => void download("keys.yaml", true)}
                                                >
                                                    Скачать ключи с паролем
                                                </Button>
                                            </>
                                        ) : null}
                                    </>
                                ) : (
                                    <>
                                        <Button
                                            variant="secondary"
                                            isDisabled={downloading}
                                            onPress={() =>
                                                void download(
                                                    pdf.output?.action === "convert_xlsx"
                                                        ? "recognized.xlsx"
                                                        : "recognized.docx",
                                                )
                                            }
                                        >
                                            Скачать распознанный файл
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            isDisabled={downloading}
                                            onPress={() => void handoff()}
                                        >
                                            Передать на маскирование
                                        </Button>
                                    </>
                                )}
                            </div>
                        ) : null}
                    </footer>
                </>
            ) : !working ? (
                <p>Проверка PDF ещё не готова.</p>
            ) : null}
        </section>
    );
}
