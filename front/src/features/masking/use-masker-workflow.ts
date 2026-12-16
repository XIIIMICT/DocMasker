"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { readBatchRecovery } from "@/features/masking/batch-recovery-progress";
import {
    addEntity,
    deriveEntities,
    moveEntity,
    remask,
    withoutEntity,
    withLabel,
    type MaskedEntity,
} from "@/features/masking/corrections";
import {
    admitRecoveryFiles,
    matchRecoveryPair,
    recoveryKeysFormat,
    replaceBatchKey,
} from "@/features/masking/recovery-upload";
import { openReviewEmail } from "@/features/masking/review-email";
import {
    emptyModeState,
    fileKind,
    LEGACY_OFFICE_IMPORTS,
    MODE_STORAGE_KEY,
    type DocxReviewProposal,
    type ModeState,
} from "@/features/masking/types";
import {
    beginDownload,
    downloadArtifact as downloadBlob,
    reportFailure,
    type Profile,
} from "@/features/protection/download";
import {
    applyReviewDecisions,
    createReviewSession,
    fetchReviewCandidates,
    locateManualReviewSelection,
    type ReviewCandidate,
    type ReviewTextSelection,
} from "@/shared/api/docx-review";
import {
    ACTIVE_JOB_KEY,
    cancelJob,
    type JobAccepted,
    type JobStatus,
    waitForJob,
} from "@/shared/api/jobs";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { type MaskResponse, type UnmaskResponse } from "@/shared/api/mask";
import {
    createMaskedDownloadArchive,
    unpackMaskArchive,
    unpackRestoreArchive,
} from "@/shared/api/mask-archive";
import {
    jobRestoreBundle,
    jobToMaskResponse,
    jobToUnmaskResponse,
} from "@/shared/api/mask-helpers";
import type { ReviewTypeContext } from "@/shared/api/review-types";
import { useSyncedScroll } from "@/shared/hooks/use-synced-scroll";
import {
    countKeysValues,
    type MaskStats,
    statsFromAggregate,
    statsFromManifest,
} from "@/shared/mask-stats";
import type { AppMode } from "@/shared/ui/brand";
import { codePointSlice, exactCodePointRange } from "@/shared/ui/docx-coordinates";
import type { DragHandlers } from "@/shared/ui/panes";

function conflictsWithOtherProposal(
    proposals: DocxReviewProposal[],
    candidate: DocxReviewProposal,
    range: { start: number; end: number },
    groupedText: string,
) {
    return proposals.some(
        (item) =>
            item.id !== candidate.id &&
            !(
                candidate.label !== "amount" &&
                item.label === candidate.label &&
                item.text === groupedText
            ) &&
            item.part === candidate.part &&
            item.container_index === candidate.container_index &&
            range.start < item.end &&
            item.start < range.end,
    );
}

export function useMaskerWorkflow(
    protection: Profile = "basic",
    imports = LEGACY_OFFICE_IMPORTS,
    onPdfOrZip?: (file: File) => { error: string | null } | undefined,
) {
    const admissionEpoch = useRef({ mask: 0, unmask: 0 });
    const restoreEpoch = useRef(0);
    useEffect(() => {
        // Consume files dropped outside an uploader without disabling ordinary text drags.
        const preventFileNavigation = (event: globalThis.DragEvent) => {
            if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
        };
        window.addEventListener("dragover", preventFileNavigation);
        window.addEventListener("drop", preventFileNavigation);
        return () => {
            window.removeEventListener("dragover", preventFileNavigation);
            window.removeEventListener("drop", preventFileNavigation);
        };
    }, []);
    const docxReviewSession = useRef<string | null>(null);
    const docxReviewEpoch = useRef(0);
    const docxAnalysisRequest = useRef<AbortController | null>(null);
    const docxResultPending = useRef<{ file: File; epoch: number } | null>(null);
    const [docxReviewSessionId, setDocxReviewSessionId] = useState<string | null>(null);
    const [mode, setMode] = useState<AppMode>("mask");
    const inMaskMode = mode === "mask";

    // Restore the last mode after hydration (localStorage is client-only; an
    // SSR read would disagree with the server and break hydration). The title
    // is derived from the *effective* mode in the same pass, so a restored
    // demasking session can never be paired with the mask-mode title.
    useEffect(() => {
        let effective: AppMode = mode;
        try {
            const stored = window.localStorage.getItem(MODE_STORAGE_KEY);
            if (stored === "unmask") effective = "unmask";
        } catch {
            /* private mode / storage blocked: keep the default */
        }
        if (effective !== mode) setMode(effective);
        document.title = `Каштанка / ${effective === "mask" ? "Маскировка" : "Демаскировка"}`;
    }, [mode]);

    // --- Per-mode state -------------------------------------------------------
    // Every editable/renderable field lives under the mode that owns it, so
    // switching flows shows the other draft without discarding this one. The
    // active slice is projected onto flat names for the render below; the
    // per-mode slices keep masking and demasking data genuinely separate.
    const [stateByMode, setStateByMode] = useState<Record<AppMode, ModeState>>(() => ({
        mask: emptyModeState(),
        unmask: emptyModeState(),
    }));
    const state = stateByMode[mode];
    // Review requests can finish after the operator has left that document.
    const update = (patch: Partial<ModeState>, sourceFile?: File) =>
        setStateByMode((current) =>
            (sourceFile && sourceFile !== current[mode].selectedFile) ||
            (patch.docxReview?.loaded &&
                JSON.stringify(patch.docxReview.selectedTypes) !==
                    JSON.stringify(current[mode].docxReview?.selectedTypes))
                ? current
                : { ...current, [mode]: { ...current[mode], ...patch } },
        );

    /** Remember the active job so Cancel and reload-resume can find it. */
    async function trackAccepted(response: Response): Promise<JobAccepted> {
        const accepted = (await response.json()) as JobAccepted;
        update({ activeJob: accepted });
        try {
            window.sessionStorage.setItem(ACTIVE_JOB_KEY, JSON.stringify({ mode, accepted }));
        } catch {
            /* private mode: in-memory state still supports Cancel this session */
        }
        return accepted;
    }

    /** Drop the active job after a terminal state or explicit dismissal. */
    function endJob() {
        update({ activeJob: null });
        try {
            window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
        } catch {
            /* ignore */
        }
    }

    /** Release polling state after any run (success, failure or cancellation). */
    function finish() {
        pollingController.current = null;
        endJob();
        update({ busy: false });
    }

    /** Cancel the server-side job (AbortController only stops polling). */
    async function onCancelJob() {
        if (!activeJob) return;
        await cancelJob(activeJob);
        pollingController.current?.abort();
        endJob();
        update({ busy: false, error: "Задание отменено." });
    }

    const pollingController = useRef<AbortController | null>(null);

    const {
        input,
        selectedFile,
        docxReview,
        textBaseName,
        result,
        keys,
        stats,
        maskedFile,
        corrections,
        correctionBaseline,
        selectedEntityId,
        selection,
        demaskKeys,
        restored,
        restoredFile,
        demaskUnused,
        inputTab,
        resultTab,
        busy,
        error,
        activeJob,
    } = state;
    const dragging = state.dragging;

    const fileInputRef = useRef<HTMLInputElement>(null);
    const keysInputRef = useRef<HTMLInputElement>(null);
    // Drag events fire for every child element; count enter/leave to know when
    // the pointer really left the drop zone.
    const dragDepth = useRef(0);
    // Paired scroll panes: original on the left, result on the right. Both text
    // areas and both DOCX previews scroll in lock-step.
    const inputTextRef = useRef<HTMLTextAreaElement>(null);
    const resultTextRef = useRef<HTMLTextAreaElement>(null);
    const sourceDocRef = useRef<HTMLDivElement>(null);
    const maskedDocRef = useRef<HTMLDivElement>(null);
    const restoredDocRef = useRef<HTMLDivElement>(null);

    // Resume an active job after a reload in the same tab (§3.11). Only the
    // opaque job id lives in sessionStorage — never input documents, keys or
    // PII. A 404/expired/failed/cancelled job is handled by waitForJob.
    useEffect(() => {
        let stored: { mode: AppMode; accepted: JobAccepted } | null = null;
        try {
            const raw = window.sessionStorage.getItem(ACTIVE_JOB_KEY);
            if (raw) stored = JSON.parse(raw) as { mode: AppMode; accepted: JobAccepted };
        } catch {
            /* ignore malformed/private-mode storage */
        }
        if (!stored) return;
        const { mode: jobMode, accepted } = stored;
        setStateByMode((current) => ({
            ...current,
            [jobMode]: { ...current[jobMode], activeJob: accepted, busy: true },
        }));
        const controller = new AbortController();
        pollingController.current = controller;
        const resumeEpoch = restoreEpoch.current;
        const stillCurrent = () =>
            !controller.signal.aborted &&
            (jobMode !== "unmask" || resumeEpoch === restoreEpoch.current);
        void waitForJob(accepted, controller.signal, (jobStatus) => {
            if (stillCurrent())
                setStateByMode((current) => ({
                    ...current,
                    [jobMode]: { ...current[jobMode], jobStatus },
                }));
        })
            .then(async (result) => {
                if (!stillCurrent()) return;
                const original = [...result.entries].find(([name]) =>
                    /^original\.(docx|xlsx|rtf|xlsm|pdf)$/.test(name),
                );
                if (jobMode === "unmask" && original) {
                    setStateByMode((current) => ({
                        ...current,
                        [jobMode]: {
                            ...current[jobMode],
                            activeJob: null,
                            busy: false,
                            restoredFile: { blob: original[1], name: original[0] },
                            recoveryFormat: "office",
                            error: null,
                        },
                    }));
                    try {
                        window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
                    } catch {
                        /* private mode */
                    }
                    return;
                }
                // File jobs return a ZIP without result.json; resume can only
                // repopulate text results — clear the active job and let the
                // user download from the result URL if they need the file.
                const jsonEntry = result.entry(".json");
                if (!jsonEntry) {
                    setStateByMode((current) => ({
                        ...current,
                        [jobMode]: {
                            ...current[jobMode],
                            activeJob: null,
                            busy: false,
                            error: "Задание завершено. Повторите операцию, чтобы скачать файл.",
                        },
                    }));
                    try {
                        window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
                    } catch {
                        /* ignore */
                    }
                    return;
                }
                const payload = JSON.parse(await jsonEntry.text()) as {
                    text?: string;
                    keys?: string;
                    stats?: MaskResponse["stats"];
                    kind?: string;
                };
                if (!stillCurrent()) return;
                setStateByMode((current) => {
                    const slice = { ...current[jobMode], activeJob: null, busy: false };
                    if (jobMode === "mask" && payload.stats !== undefined) {
                        return {
                            ...current,
                            [jobMode]: {
                                ...slice,
                                result: payload.text ?? "",
                                keys: payload.keys ?? "",
                                stats: statsFromAggregate(payload.stats),
                                // The original text is not restored on reload,
                                // so manual correction stays unavailable.
                                corrections: null,
                                correctionBaseline: null,
                                selectedEntityId: null,
                            },
                        };
                    }
                    return { ...current, [jobMode]: { ...slice, restored: payload.text ?? "" } };
                });
                try {
                    window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
                } catch {
                    /* ignore */
                }
            })
            .catch((error: unknown) => {
                if (!stillCurrent()) return;
                setStateByMode((current) => ({
                    ...current,
                    [jobMode]: {
                        ...current[jobMode],
                        activeJob: null,
                        busy: false,
                        error:
                            error instanceof Error
                                ? error.message
                                : "Не удалось обработать задание.",
                    },
                }));
                try {
                    window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
                } catch {
                    /* ignore */
                }
            });
        return () => controller.abort();
    }, []);

    const hasText = input.trim().length > 0;
    const hasFile = selectedFile !== null;
    // Exactly one input mode is active; a selected DOCX takes precedence.
    const inFileMode = hasFile;
    const maskEnabled = !busy && !state.selectingFiles && (hasText || hasFile);
    // Demasking needs both an input (text or DOCX) and valid keys. The keys are
    // validated on the client so an invalid file never reaches the backend; the
    // editor is marked invalid while non-empty and malformed.
    const keysError = useMemo(
        () =>
            demaskKeys.trim().length > 0
                ? (() => {
                      try {
                          recoveryKeysFormat(demaskKeys);
                          return null;
                      } catch (error) {
                          return error instanceof Error
                              ? error.message
                              : "Некорректные ключи восстановления.";
                      }
                  })()
                : null,
        [demaskKeys],
    );
    const keysInvalid = keysError !== null;
    const hasDemaskKeys = demaskKeys.trim().length > 0 && !keysInvalid;
    const unmaskEnabled =
        !busy &&
        !state.selectingFiles &&
        state.recoveryFormat !== "pdf" &&
        (state.recoveryBatch !== null || ((hasText || hasFile) && hasDemaskKeys));
    // For demasking, the counts mirror masking; entries whose placeholder is
    // absent from the masked input are reported as "не применено". In file mode
    // the document text is only known to the backend, so the unused list comes
    // from its response (`demaskUnused`); in text mode it is derived live.
    const demaskStats: MaskStats | null =
        hasDemaskKeys && state.recoveryFormat !== "pdf"
            ? {
                  ...countKeysValues(demaskKeys, inFileMode ? null : input),
                  ...(inFileMode && demaskUnused !== null ? { unused: demaskUnused } : {}),
              }
            : null;
    // An error always surfaces in the result pane, so the result is a TextArea
    // (never a document preview) while one is shown.
    const showResultPreview = inFileMode && maskedFile !== null && error === null;
    // The demasking result is a document when a `.docx` was demasked.
    const showRestoredPreview = restoredFile !== null && error === null;
    // A run happened and masked nothing: the result pane explains it and the
    // keys tab / downloads stay disabled.
    const maskedNothing = error === null && stats !== null && stats.total === 0;
    // The result tab holds the masked artifact once a run has produced one.
    const canDeliverText = textBaseName === null || state.textReviewConfirmed;
    const canDownloadResult =
        canDeliverText &&
        error === null &&
        !maskedNothing &&
        (inFileMode ? maskedFile !== null : result.length > 0);
    const canDownloadKeys = canDeliverText && error === null && keys.length > 0;
    // The demasking result can be downloaded once a run produced one.
    const canDownloadRestored = error === null && (restoredFile !== null || restored.length > 0);

    useSyncedScroll(inputTextRef, resultTextRef, !inFileMode && resultTab === "result");
    useSyncedScroll(sourceDocRef, maskedDocRef, showResultPreview && resultTab === "result");
    useSyncedScroll(sourceDocRef, restoredDocRef, showRestoredPreview && inputTab === "data");

    /** Clear the *current* mode's result, leaving its input untouched. */
    function resetResult() {
        update({
            result: "",
            keys: "",
            stats: null,
            maskedFile: null,
            docxReview: null,
            restored: "",
            restoredFile: null,
            demaskUnused: null,
            corrections: null,
            textReviewDecisions: {},
            textReviewConfirmed: false,
            correctionBaseline: null,
            selectedEntityId: null,
            selection: null,
            error: null,
            resultTab: "result",
            inputTab: "data",
        });
    }

    // Switching flows keeps both drafts; nothing is cleared here. Remember the
    // choice so a reload reopens the mode the user was working in.
    function onModeChange(next: AppMode) {
        setMode(next);
        try {
            window.localStorage.setItem(MODE_STORAGE_KEY, next);
        } catch {
            /* private mode / storage blocked: the mode still switches this session */
        }
    }

    function onTextChange(value: string) {
        update({
            input: value,
            selectedFile: null,
            recoveryBatch: null,
            ...(inMaskMode ? {} : { recoveryArchive: null }),
            docxReview: null,
            textBaseName: value ? textBaseName : null,
        });
        resetResult();
    }

    /** Write a corrected entity list into the result, keys and stats together. */
    function commitCorrections(next: MaskedEntity[]) {
        const outcome = remask(input, next);
        update({
            corrections: next,
            result: outcome.result,
            keys: outcome.keys,
            stats: outcome.stats,
        });
    }

    function onSelectEntity(id: string | null) {
        update({ selectedEntityId: id });
    }

    /** Remember the range selected in the untouched original text. */
    function onInputSelect(start: number, end: number) {
        update({ selection: { start, end, text: input.slice(start, end) } });
    }

    function onChangeEntityLabel(id: string, label: string): boolean {
        if (corrections === null || !corrections.some((entity) => entity.id === id)) return false;
        commitCorrections(withLabel(corrections, id, label));
        return true;
    }

    function onRemoveEntity(id: string) {
        if (corrections === null) return;
        commitCorrections(withoutEntity(corrections, id));
        update({ selectedEntityId: null });
    }

    function onApplySelection(id: string): boolean {
        if (corrections === null || selection === null) return false;
        const next = moveEntity(corrections, input, id, selection.start, selection.end);
        if (next === null) return false;
        commitCorrections(next);
        return true;
    }

    /** Save explicit start/end offsets from the range editor. */
    function onChangeRange(id: string, start: number, end: number): boolean {
        if (corrections === null) return false;
        const next = moveEntity(corrections, input, id, start, end);
        if (next === null) return false;
        commitCorrections(next);
        return true;
    }

    function onAddEntity(label: string): boolean {
        if (corrections === null || selection === null) return false;
        const next = addEntity(corrections, input, selection.start, selection.end, label);
        if (next === null) return false;
        commitCorrections(next);
        return true;
    }

    function onResetCorrections() {
        if (correctionBaseline === null) return;
        const derived = deriveEntities(input, correctionBaseline.result, correctionBaseline.keys);
        update({
            ...correctionBaseline,
            corrections: derived,
            selectedEntityId: null,
            selection: null,
        });
    }

    function onFileSelected(event: React.ChangeEvent<HTMLInputElement>) {
        const files = Array.from(event.target.files ?? []);
        if (files.length) void applyFiles(files);
        event.target.value = "";
    }

    /** One atomic admission for picker and pane-wide drop, bound to its mode. */
    async function applyFiles(files: File[]) {
        if (busy || state.selectingFiles || activeJob) {
            update({
                error: "Дождитесь завершения операции или отмените задание перед загрузкой.",
            });
            return;
        }
        if (inMaskMode) {
            if (files.length !== 1) {
                update({ error: "Для маскировки выберите один документ или ZIP-пакет." });
                return;
            }
            await applyFile(files[0]!);
            return;
        }
        const epoch = ++admissionEpoch.current.unmask;
        setStateByMode((current) => ({
            ...current,
            unmask: { ...current.unmask, selectingFiles: true, error: null },
        }));
        try {
            let admitted = await admitRecoveryFiles(files);
            if (epoch !== admissionEpoch.current.unmask) return;
            // Staging is explicit: a complete existing draft survives incomplete replacement.
            const existing = state;
            const existingReady =
                existing.recoveryBatch !== null ||
                ((existing.selectedFile !== null || existing.input.trim().length > 0) &&
                    existing.demaskKeys.trim().length > 0 &&
                    !keysInvalid);
            if (admitted.kind !== "complete" && admitted.kind !== "batch" && existingReady)
                throw new Error(
                    "Для замены готового комплекта выберите новый документ и YAML вместе либо ZIP. Текущий комплект сохранён.",
                );
            if (admitted.kind === "keys" && existing.selectedFile && !existing.demaskKeys) {
                const format = existing.recoveryFormat ?? "office";
                matchRecoveryPair({ file: existing.selectedFile, format }, admitted);
                admitted = {
                    ...admitted,
                    kind: "complete",
                    file: existing.selectedFile,
                    format,
                    archive: null,
                };
            } else if (
                admitted.kind === "document" &&
                !existing.selectedFile &&
                !existing.input &&
                existing.recoveryKeysFile &&
                existing.demaskKeys
            ) {
                const keysFormat = recoveryKeysFormat(existing.demaskKeys);
                const key = {
                    keys: existing.demaskKeys,
                    keysFile: existing.recoveryKeysFile,
                    keysFormat,
                };
                matchRecoveryPair(admitted, key);
                admitted = { ...admitted, ...key, kind: "complete", archive: null };
            }
            const next: Partial<ModeState> = {
                input: "",
                selectedFile: null,
                docxReview: null,
                textBaseName: null,
                demaskKeys: "",
                recoveryKeysFile: null,
                recoveryArchive: null,
                recoveryBatch: null,
                batchProgress: null,
                jobStatus: null,
                recoveryFormat: null,
                restored: "",
                restoredFile: null,
                demaskUnused: null,
                error: null,
                inputTab: "data",
            };
            if (admitted.kind === "batch") {
                next.recoveryBatch = admitted;
                next.recoveryArchive = files[0]!;
            } else if (admitted.kind !== "keys") {
                next.recoveryFormat = admitted.format;
                if (admitted.format === "text") {
                    next.input = await admitted.file.text();
                    next.textBaseName = admitted.file.name.replace(/\.txt$/i, "");
                } else next.selectedFile = admitted.file;
            }
            if (admitted.kind !== "document" && admitted.kind !== "batch") {
                if (admitted.keysFormat === "original" && admitted.kind === "complete")
                    next.recoveryFormat = "office";
                next.demaskKeys = admitted.keys;
                next.recoveryKeysFile = admitted.keysFile;
                if (admitted.kind === "complete") next.recoveryArchive = admitted.archive;
                else {
                    if (existing.input && admitted.keysFormat === "pdf")
                        throw new Error(
                            "Пиксельные ключи PDF требуют соответствующий PDF, а не текст.",
                        );
                    next.input = existing.input;
                    next.textBaseName = existing.textBaseName;
                    next.inputTab = "keys";
                    next.recoveryFormat = admitted.keysFormat === "pdf" ? "pdf" : null;
                }
            }
            if (epoch !== admissionEpoch.current.unmask) return;
            restoreEpoch.current += 1;
            setStateByMode((current) => ({ ...current, unmask: { ...current.unmask, ...next } }));
        } catch (error) {
            if (epoch === admissionEpoch.current.unmask)
                setStateByMode((current) => ({
                    ...current,
                    unmask: {
                        ...current.unmask,
                        error:
                            error instanceof Error
                                ? error.message
                                : "Не удалось прочитать комплект восстановления.",
                    },
                }));
        } finally {
            if (epoch === admissionEpoch.current.unmask)
                setStateByMode((current) => ({
                    ...current,
                    unmask: { ...current.unmask, selectingFiles: false },
                }));
        }
    }

    function onRecoveryReset() {
        admissionEpoch.current.unmask += 1;
        restoreEpoch.current += 1;
        pollingController.current?.abort();
        setStateByMode((current) => ({ ...current, unmask: emptyModeState() }));
    }

    function cancelBatchRecovery() {
        pollingController.current?.abort();
        pollingController.current = null;
        restoreEpoch.current += 1;
        update({
            busy: false,
            restoredFile: null,
            batchProgress: null,
            error: "Восстановление пакета отменено.",
        });
    }

    async function changeBatchKey(number: string, key: File) {
        const batch = state.recoveryBatch;
        if (!batch || busy || state.selectingFiles) return;
        const epoch = ++admissionEpoch.current.unmask;
        update({ selectingFiles: true, error: null });
        try {
            const next = await replaceBatchKey(batch, number, key);
            if (epoch === admissionEpoch.current.unmask)
                update({ recoveryBatch: next, batchProgress: null, restoredFile: null });
        } catch (cause) {
            if (epoch === admissionEpoch.current.unmask)
                update({
                    error: cause instanceof Error ? cause.message : "Не удалось заменить ключ.",
                });
        } finally {
            if (epoch === admissionEpoch.current.unmask) update({ selectingFiles: false });
        }
    }

    function onDemaskKeysChange(value: string) {
        restoreEpoch.current += 1;
        let recoveryKeysFile: File | null = null;
        let recoveryFormat = state.recoveryFormat;
        try {
            const format = recoveryKeysFormat(value);
            if (format === "original") recoveryFormat = "office";
            if (format === "pdf" && state.recoveryFormat === "pdf")
                recoveryKeysFile = new File([value], "keys.yaml", { type: "application/yaml" });
        } catch {
            /* Invalid drafts remain editable. */
        }
        update({
            demaskKeys: value,
            recoveryFormat,
            recoveryKeysFile,
            recoveryArchive: null,
            recoveryBatch: null,
            restored: "",
            restoredFile: null,
            demaskUnused: null,
            error: null,
        });
    }

    /** A converted PDF becomes a new masking source, even after a mode switch. */
    function importMaskingFile(file: File) {
        const kind = fileKind(file, imports);
        if (kind !== "docx" && kind !== "xlsx") return;
        docxReviewEpoch.current += 1;
        docxAnalysisRequest.current?.abort();
        docxReviewSession.current = null;
        setDocxReviewSessionId(null);
        setStateByMode((current) => ({
            ...current,
            mask: {
                ...emptyModeState(),
                selectedFile: file,
                docxReview:
                    kind === "docx"
                        ? { loaded: false, proposals: [], selectedId: null, filter: "all" }
                        : null,
            },
        }));
    }

    async function applyFile(file: File) {
        const routed = onPdfOrZip?.(file);
        if (routed) {
            update(routed);
            return;
        }
        const kind = fileKind(file, imports);
        if (kind === null) {
            update({ error: "Поддерживаются файлы Word (.docx), Excel (.xlsx) и .txt." });
            return;
        }
        if (file.size === 0 || file.size > 25 * 1024 ** 2) {
            update({ error: "Выберите непустой документ до 25 МиБ." });
            return;
        }
        if (kind === "xlsx") {
            docxReviewEpoch.current += 1;
            docxAnalysisRequest.current?.abort();
            docxReviewSession.current = null;
            setDocxReviewSessionId(null);
            resetResult();
            update({
                input: "",
                textBaseName: null,
                selectedFile: file,
                docxReview: null,
                error: null,
            });
            return;
        }
        if (kind === "docx") {
            resetResult();
            docxReviewEpoch.current += 1;
            docxAnalysisRequest.current?.abort();
            docxReviewSession.current = null;
            setDocxReviewSessionId(null);
            update({
                input: "",
                textBaseName: null,
                selectedFile: file,
                docxReview: {
                    loaded: false,
                    proposals: [],
                    selectedId: null,
                    filter: "all",
                },
            });
            return;
        }
        await loadTextMaskingFile(file, protection);
    }

    async function loadTextMaskingFile(file: File, profile: Profile = "basic") {
        const epoch = ++admissionEpoch.current.mask;
        setStateByMode((current) => ({
            ...current,
            mask: { ...current.mask, selectingFiles: true, error: null },
        }));
        let error = "Не удалось прочитать текстовый файл.";
        try {
            if (profile !== "basic" && file.size > 1024 ** 2) {
                error = "TXT больше 1 МиБ.";
                throw new Error(error);
            }
            const bytes = await file.arrayBuffer();
            error = "Не удалось прочитать TXT. Сохраните файл в UTF-8.";
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            if (epoch !== admissionEpoch.current.mask) return;
            docxReviewEpoch.current += 1;
            docxAnalysisRequest.current?.abort();
            docxReviewSession.current = null;
            setDocxReviewSessionId(null);
            dragDepth.current = 0;
            setStateByMode((current) => ({
                ...current,
                mask: {
                    ...emptyModeState(),
                    input: text,
                    textBaseName: file.name.replace(/\.txt$/i, ""),
                },
            }));
        } catch {
            if (epoch !== admissionEpoch.current.mask) return;
            setStateByMode((current) => ({
                ...current,
                mask: {
                    ...current.mask,
                    selectingFiles: false,
                    dragging: false,
                    error,
                },
            }));
        }
    }

    function onDragEnter(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types?.includes("Files")) return;
        event.preventDefault();
        dragDepth.current += 1;
        update({ dragging: true });
    }

    function onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types?.includes("Files")) return;
        // Required so the browser fires `drop` instead of opening the file.
        event.preventDefault();
        event.dataTransfer.dropEffect = busy || state.selectingFiles ? "none" : "copy";
    }

    function onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types?.includes("Files")) return;
        event.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) update({ dragging: false });
    }

    function onDrop(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types?.includes("Files") && !event.dataTransfer.files.length)
            return;
        event.preventDefault();
        event.stopPropagation?.();
        dragDepth.current = 0;
        update({ dragging: false });
        void applyFiles(Array.from(event.dataTransfer.files));
    }

    async function handleMask(profile: Profile = "basic") {
        if (busy || state.selectingFiles) return;
        update({ error: null });
        if (!hasText && !hasFile) return;

        if (profile !== "basic" && (hasFile || textBaseName === null)) return;

        if (hasFile) {
            if (selectedFile && fileKind(selectedFile, imports) === "xlsx") {
                update({ busy: true });
                try {
                    const formData = new FormData();
                    formData.append("file", selectedFile, selectedFile.name);
                    const response = await fetch("/api/mask-file", {
                        method: "POST",
                        body: formData,
                    });
                    if (!response.ok) throw new Error(await readErrorDetail(response));
                    const bundle = await unpackMaskArchive(await response.blob());
                    const keysYaml = await bundle.keys.text();
                    update({
                        maskedFile: {
                            result: bundle.result,
                            resultName: bundle.resultName,
                            keys: bundle.keys,
                            keysName: bundle.keysName,
                        },
                        keys: keysYaml,
                        stats: statsFromManifest(bundle.manifest),
                    });
                } catch (requestError) {
                    update({
                        error:
                            requestError instanceof Error
                                ? requestError.message
                                : "Не удалось выполнить маскирование Excel.",
                    });
                } finally {
                    finish();
                }
                return;
            }
            if (docxReview === null) {
                update({
                    docxReview: {
                        loaded: false,
                        proposals: [],
                        selectedId: null,
                        filter: "all",
                    },
                    maskedFile: null,
                    keys: "",
                    stats: null,
                });
            } else {
                await startDocxReview();
            }
        } else {
            await handleTextMask(profile);
        }
    }

    async function startDocxReview(
        onProgress?: (status: JobStatus) => void,
        profile?: ProfileChoice,
    ) {
        if (!selectedFile || !docxReview || busy) return;
        const draft = {
            ...docxReview,
            selectedTypes: profile?.attributes ?? docxReview.selectedTypes,
            profileSnapshot: profile?.snapshot ?? docxReview.profileSnapshot,
            profileChoice: profile ?? docxReview.profileChoice,
        };
        if (!draft.selectedTypes?.length) return;
        const epoch = ++docxReviewEpoch.current;
        const controller = new AbortController();
        docxAnalysisRequest.current?.abort();
        docxAnalysisRequest.current = controller;
        update({
            busy: true,
            error: null,
            maskedFile: null,
            keys: "",
            stats: null,
            docxReview: {
                ...draft,
                loaded: false,
                proposals: [],
                analysis: undefined,
                selectedId: null,
            },
        });
        try {
            if (!docxReviewSession.current) {
                const session = await createReviewSession(selectedFile, controller.signal);
                if (controller.signal.aborted || epoch !== docxReviewEpoch.current) return;
                docxReviewSession.current = session;
                setDocxReviewSessionId(session);
            }
            const reviewed = await fetchReviewCandidates(
                selectedFile,
                draft.selectedTypes?.includes("amount") ?? false,
                onProgress,
                docxReviewSession.current,
                { selectedTypes: draft.selectedTypes, profileSnapshot: draft.profileSnapshot },
                controller.signal,
            );
            if (controller.signal.aborted || epoch !== docxReviewEpoch.current) return;
            const candidates = reviewed.proposals;
            const proposals: DocxReviewProposal[] = candidates.map((item) => ({
                ...item,
                decision: "pending",
                editing: false,
                origin: "automatic",
                manuallyCorrected: false,
            }));
            update(
                {
                    docxReview: {
                        ...draft,
                        loaded: true,
                        analysis: reviewed.analysis,
                        proposals,
                        selectedId: proposals[0]?.id ?? null,
                    },
                    error: null,
                },
                selectedFile,
            );
            // Marked source review needs only the detected ranges. Constructing
            // a complete DOCX/YAML bundle here blocks unrelated operator work.
        } catch (requestError) {
            if (controller.signal.aborted || epoch !== docxReviewEpoch.current) return;
            update(
                {
                    error:
                        requestError instanceof Error
                            ? requestError.message
                            : "Не удалось получить предложения.",
                },
                selectedFile,
            );
        } finally {
            if (epoch === docxReviewEpoch.current) update({ busy: false }, selectedFile);
        }
    }

    function updateReviewProposals(
        transform: (items: DocxReviewProposal[]) => DocxReviewProposal[],
        selectedId?: string | null,
    ) {
        if (!docxReview) return;
        const previousById = new Map(docxReview.proposals.map((item) => [item.id, item]));
        const proposals = transform(docxReview.proposals).map((item) => {
            const previous = previousById.get(item.id);
            if (!previous) return item;
            const changed =
                item.label !== previous.label ||
                item.text !== previous.text ||
                item.start !== previous.start ||
                item.end !== previous.end;
            return {
                ...item,
                origin: previous.origin ?? "automatic",
                manuallyCorrected:
                    previous.manuallyCorrected ||
                    (changed && (previous.origin ?? "automatic") === "automatic"),
            };
        });
        update({
            docxReview: {
                ...docxReview,
                selectedId: selectedId ?? docxReview.selectedId,
                proposals,
            },
            maskedFile: null,
            keys: "",
            stats: null,
            error: null,
        });
    }

    function onReviewSelect(id: string) {
        if (!docxReview) return;
        update({
            docxReview: {
                ...docxReview,
                selectedId: id,
                proposals: docxReview.proposals.map((item) => ({
                    ...item,
                    editing: false,
                })),
            },
        });
    }

    function onReviewEdit(id: string) {
        if (!docxReview) return;
        update({
            docxReview: {
                ...docxReview,
                selectedId: id,
                proposals: docxReview.proposals.map((item) => ({
                    ...item,
                    editing: item.id === id,
                })),
            },
        });
    }

    async function onReviewDecision(
        id: string,
        decision: "accepted" | "rejected",
        nextId?: string,
    ) {
        const target = docxReview?.proposals.find((item) => item.id === id);
        if (
            !target ||
            busy ||
            (docxReview?.selectedTypes && !docxReview.selectedTypes.includes(target.label))
        )
            return;
        if (
            decision === "accepted" &&
            docxReview?.proposals.some(
                (other) =>
                    other.id !== target.id &&
                    other.decision === "accepted" &&
                    other.part === target.part &&
                    other.container_index === target.container_index &&
                    target.start < other.end &&
                    other.start < target.end,
            )
        ) {
            update({
                error: "Конфликт типов: принятые фрагменты пересекаются. Отклоните одну из находок.",
            });
            return;
        }
        const sourceSession = docxReviewSession.current;
        const epoch = docxReviewEpoch.current;
        let refreshed: Partial<DocxReviewProposal> = {};
        if (
            target.label === "amount" &&
            target.manuallyCorrected &&
            decision === "accepted" &&
            selectedFile
        ) {
            update({ busy: true, error: null });
            try {
                const candidate = await locateManualReviewSelection(
                    selectedFile,
                    {
                        text: target.text,
                        containerText: target.container_text,
                        start: target.start,
                        end: target.end,
                        part: target.part,
                        containerIndex: target.container_index,
                        x: 0,
                        y: 0,
                    },
                    "amount",
                    docxReviewSession.current ?? undefined,
                    { selectedTypes: docxReview?.selectedTypes, analysis: docxReview?.analysis },
                );
                if (
                    docxReviewSession.current !== sourceSession ||
                    epoch !== docxReviewEpoch.current
                )
                    return;
                refreshed = {
                    money_canonical: candidate.money_canonical,
                    money_currency: candidate.money_currency,
                    money_role: candidate.money_role,
                    money_reason: candidate.money_reason,
                    money_status: candidate.money_status,
                    money_warning: candidate.money_warning,
                };
            } catch (error) {
                if (
                    docxReviewSession.current !== sourceSession ||
                    epoch !== docxReviewEpoch.current
                )
                    return;
                update({
                    error:
                        error instanceof Error
                            ? error.message
                            : "Не удалось проверить исходный фрагмент.",
                    busy: false,
                });
                return;
            }
            update({ busy: false });
        }
        updateReviewProposals(
            (items) =>
                items.map((item) => ({
                    ...item,
                    ...(item.id === target.id ? refreshed : {}),
                    decision: (
                        target.label === "amount"
                            ? item.id === target.id
                            : item.label === target.label && item.text === target.text
                    )
                        ? decision
                        : item.decision,
                    editing: false,
                })),
            nextId,
        );
    }

    function onReviewFilter(filter: string) {
        if (docxReview) update({ docxReview: { ...docxReview, filter } });
    }

    function onReviewProfileDraft(profileDraft: ProfileChoice) {
        if (docxReview) update({ docxReview: { ...docxReview, profileDraft } });
    }

    function onReviewTypesChange(selectedTypes: string[]) {
        if (!docxReview) return;
        docxReviewEpoch.current += 1;
        docxAnalysisRequest.current?.abort();
        update({
            docxReview: {
                ...docxReview,
                selectedTypes,
                loaded: false,
                proposals: [],
                analysis: undefined,
                selectedId: null,
                filter: "all",
            },
            maskedFile: null,
            keys: "",
            stats: null,
            busy: false,
            error: null,
        });
    }

    function onReviewExit() {
        admissionEpoch.current.mask += 1;
        docxReviewEpoch.current += 1;
        docxAnalysisRequest.current?.abort();
        setStateByMode((current) => ({ ...current, mask: emptyModeState() }));
        dragDepth.current = 0;
        if (fileInputRef.current) fileInputRef.current.value = "";
    }

    function onReviewRange(id: string, start: number, end: number) {
        if (!docxReview) return;
        const target = docxReview.proposals.find((item) => item.id === id);
        if (!target || start < 0 || end <= start || end > Array.from(target.container_text).length)
            return;
        const overlaps = docxReview.proposals.some(
            (item) =>
                item.id !== id &&
                item.part === target.part &&
                item.container_index === target.container_index &&
                start < item.end &&
                item.start < end,
        );
        if (overlaps) {
            update({
                error: "Конфликт: фрагмент пересекается с соседней карточкой. Уточните границы; решения сохранены.",
            });
            return;
        }
        const text = codePointSlice(target.container_text, start, end);
        if (!exactCodePointRange(target.container_text, start, end, text)) {
            update({ error: "Выделите целый символ с комбинирующим знаком." });
            return;
        }
        updateReviewProposals((items) =>
            items.map((item) => {
                if (
                    target.label === "amount"
                        ? item.id !== target.id
                        : item.label !== target.label || item.text !== target.text
                )
                    return item;
                const nextRange =
                    item.id === id
                        ? { start, end }
                        : {
                              start: item.start + start - target.start,
                              end: item.end + end - target.end,
                          };
                if (!exactCodePointRange(item.container_text, nextRange.start, nextRange.end, text))
                    return item;
                return nextRange && !conflictsWithOtherProposal(items, item, nextRange, target.text)
                    ? {
                          ...item,
                          ...nextRange,
                          text,
                          decision: "pending",
                          manuallyCorrected: true,
                          mask_ranges: undefined,
                          money_reason: undefined,
                          money_role: undefined,
                          money_status: undefined,
                          money_canonical: undefined,
                          money_currency: undefined,
                          money_warning: undefined,
                      }
                    : item;
            }),
        );
    }

    function onReviewLabelChange(id: string, label: string): boolean {
        if (!docxReview) return false;
        const target = docxReview.proposals.find((item) => item.id === id);
        if (!target || !LABEL_CATALOGUE.some((item) => item.id === label)) return false;
        if (target.label === label) return true;
        const groupIds = new Set(
            docxReview.proposals
                .filter((item) =>
                    target.label === "amount"
                        ? item.id === target.id
                        : item.label === target.label && item.text === target.text,
                )
                .map((item) => item.id),
        );
        const hasOverlap = docxReview.proposals.some(
            (item) =>
                !groupIds.has(item.id) &&
                docxReview.proposals.some(
                    (grouped) =>
                        groupIds.has(grouped.id) &&
                        item.part === grouped.part &&
                        item.container_index === grouped.container_index &&
                        grouped.start < item.end &&
                        item.start < grouped.end,
                ),
        );
        if (hasOverlap) {
            update({
                error: "Фрагмент пересекается с другим предложением. Сначала уточните его границы.",
            });
            return false;
        }
        updateReviewProposals((items) =>
            items.map((item) =>
                groupIds.has(item.id)
                    ? {
                          ...item,
                          label,
                          decision: "pending",
                          manuallyCorrected: true,
                          mask_ranges: undefined,
                          money_reason: undefined,
                          money_role: undefined,
                          money_status: undefined,
                          money_canonical: undefined,
                          money_currency: undefined,
                          money_warning: undefined,
                      }
                    : item,
            ),
        );
        return true;
    }

    function onReviewMerge(id: string, otherId: string) {
        if (!docxReview) return;
        const target = docxReview.proposals.find((item) => item.id === id);
        const other = docxReview.proposals.find((item) => item.id === otherId);
        if (
            !target ||
            !other ||
            target.part !== other.part ||
            target.container_index !== other.container_index
        )
            return;
        const start = Math.min(target.start, other.start);
        const end = Math.max(target.end, other.end);
        const overlaps = docxReview.proposals.some(
            (item) =>
                item.id !== id &&
                item.id !== otherId &&
                item.part === target.part &&
                item.container_index === target.container_index &&
                start < item.end &&
                item.start < end,
        );
        if (overlaps) {
            update({
                error: "Конфликт: фрагмент пересекается с соседней карточкой. Уточните границы; решения сохранены.",
            });
            return;
        }
        const text = codePointSlice(target.container_text, start, end);
        if (!exactCodePointRange(target.container_text, start, end, text)) {
            update({ error: "Выделите целый символ с комбинирующим знаком." });
            return;
        }
        update({
            docxReview: {
                ...docxReview,
                selectedId: id,
                proposals: docxReview.proposals
                    .filter((item) => item.id !== otherId)
                    .map((item) => {
                        if (
                            target.label === "amount"
                                ? item.id !== target.id
                                : item.label !== target.label || item.text !== target.text
                        )
                            return item;
                        const nextRange =
                            item.id === id
                                ? { start, end }
                                : {
                                      start: item.start + start - target.start,
                                      end: item.end + end - target.end,
                                  };
                        return nextRange &&
                            !conflictsWithOtherProposal(
                                docxReview.proposals,
                                item,
                                nextRange,
                                target.text,
                            )
                            ? {
                                  ...item,
                                  ...nextRange,
                                  text,
                                  mask_ranges: undefined,
                                  money_reason: undefined,
                                  money_role: undefined,
                                  money_status: undefined,
                                  money_canonical: undefined,
                                  money_currency: undefined,
                                  money_warning: undefined,
                                  decision: "pending" as const,
                                  editing: item.id === id,
                                  manuallyCorrected:
                                      (item.origin ?? "automatic") === "automatic" ||
                                      item.manuallyCorrected,
                              }
                            : item;
                    }),
            },
            maskedFile: null,
            keys: "",
            stats: null,
        });
    }

    function onReviewAcceptVisible() {
        if (!docxReview) return;
        updateReviewProposals((items) =>
            items.map((item) =>
                (docxReview.filter === "all" || item.label === docxReview.filter) &&
                item.decision === "pending"
                    ? { ...item, decision: "accepted" }
                    : item,
            ),
        );
    }

    async function onReviewManualAdd(selection: ReviewTextSelection, label: string) {
        if (!selectedFile || !docxReview?.loaded || busy) return;
        const epoch = docxReviewEpoch.current;
        update({ busy: true, error: null });
        try {
            const candidate = await locateManualReviewSelection(
                selectedFile,
                selection,
                label,
                docxReviewSession.current ?? undefined,
                { selectedTypes: docxReview.selectedTypes, analysis: docxReview.analysis },
            );
            if (epoch !== docxReviewEpoch.current) return;
            const overlap = docxReview.proposals.find(
                (item) =>
                    item.part === candidate.part &&
                    item.container_index === candidate.container_index &&
                    candidate.start < item.end &&
                    item.start < candidate.end,
            );
            if (overlap) {
                throw new Error("Выделение пересекается с уже найденным предложением.");
            }
            const proposal: DocxReviewProposal = {
                ...candidate,
                decision: "pending",
                editing: false,
                origin: "manual",
                manuallyCorrected: false,
            };
            update(
                {
                    docxReview: {
                        ...docxReview,
                        proposals: [...docxReview.proposals, proposal],
                        selectedId: proposal.id,
                    },
                    maskedFile: null,
                    keys: "",
                    stats: null,
                },
                selectedFile,
            );
        } catch (requestError) {
            if (epoch !== docxReviewEpoch.current) return;
            update(
                {
                    error:
                        requestError instanceof Error
                            ? requestError.message
                            : "Не удалось добавить выделение в предложения.",
                },
                selectedFile,
            );
        } finally {
            if (epoch === docxReviewEpoch.current) update({ busy: false }, selectedFile);
        }
    }

    async function onReviewSearchAdd(
        candidates: ReviewCandidate[],
        label: string,
    ): Promise<{ added: number; conflicts: number }> {
        if (!selectedFile || !docxReview?.loaded || busy) return { added: 0, conflicts: 0 };
        const epoch = docxReviewEpoch.current;
        const proposals = [...docxReview.proposals];
        let added = 0;
        let conflicts = 0;
        for (const candidate of candidates) {
            const existingIndex = proposals.findIndex((item) => item.id === candidate.id);
            const acceptedProposal: DocxReviewProposal = {
                ...candidate,
                label,
                decision: "accepted",
                editing: false,
            };
            if (label === "amount") {
                acceptedProposal.decision = "pending";
                acceptedProposal.origin = "manual";
            }
            if (existingIndex >= 0) {
                const existing = proposals[existingIndex];
                proposals[existingIndex] = {
                    ...acceptedProposal,
                    origin: existing.origin ?? "automatic",
                    manuallyCorrected:
                        existing.manuallyCorrected ||
                        label !== existing.label ||
                        candidate.text !== existing.text ||
                        candidate.start !== existing.start ||
                        candidate.end !== existing.end,
                };
                added += 1;
                continue;
            }
            const overlaps = proposals.some(
                (item) =>
                    item.part === candidate.part &&
                    item.container_index === candidate.container_index &&
                    candidate.start < item.end &&
                    item.start < candidate.end,
            );
            if (overlaps) {
                conflicts += 1;
                continue;
            }
            proposals.push({ ...acceptedProposal, origin: "manual", manuallyCorrected: false });
            added += 1;
        }
        if (!added) return { added, conflicts };
        proposals.sort(
            (left, right) =>
                left.part.localeCompare(right.part) ||
                left.container_index - right.container_index ||
                left.start - right.start,
        );
        const selectedId =
            candidates.find((candidate) => proposals.some((item) => item.id === candidate.id))
                ?.id ?? docxReview.selectedId;
        update({
            docxReview: { ...docxReview, filter: "all", proposals, selectedId },
            maskedFile: null,
            keys: "",
            stats: null,
            error: null,
            busy: true,
        });
        try {
            await buildReviewResult(selectedFile, proposals);
        } finally {
            if (epoch === docxReviewEpoch.current) update({ busy: false }, selectedFile);
        }
        return { added, conflicts };
    }

    async function buildReviewResult(
        file: File,
        proposals: DocxReviewProposal[],
        context: ReviewTypeContext = {
            selectedTypes: docxReview?.selectedTypes,
            analysis: docxReview?.analysis,
        },
    ) {
        const epoch = docxReviewEpoch.current;
        const controller = new AbortController();
        docxAnalysisRequest.current?.abort();
        docxAnalysisRequest.current = controller;
        const previewDecisions = proposals.map((item) => ({
            ...item,
            decision:
                item.decision === "pending"
                    ? context.selectedTypes &&
                      proposals.some(
                          (other) =>
                              other.id !== item.id &&
                              other.decision !== "rejected" &&
                              other.part === item.part &&
                              other.container_index === item.container_index &&
                              item.start < other.end &&
                              other.start < item.end,
                      )
                        ? ("rejected" as const)
                        : ("accepted" as const)
                    : item.decision,
        }));
        const archive = await applyReviewDecisions(
            file,
            previewDecisions,
            docxReviewSession.current ?? undefined,
            context,
            controller.signal,
        );
        controller.signal.throwIfAborted();
        const bundle = await unpackMaskArchive(archive);
        const keysYaml = await bundle.keys.text();
        controller.signal.throwIfAborted();
        if (epoch !== docxReviewEpoch.current) return;
        update(
            {
                maskedFile: {
                    result: bundle.result,
                    resultName: bundle.resultName,
                    keys: bundle.keys,
                    keysName: bundle.keysName,
                },
                keys: keysYaml,
                stats: statsFromManifest(bundle.manifest),
                corrections: null,
                correctionBaseline: null,
                selectedEntityId: null,
                selection: null,
            },
            file,
        );
    }

    async function onReviewPrepare() {
        if (!selectedFile || !docxReview?.loaded || busy || maskedFile) return;
        const epoch = docxReviewEpoch.current;
        if (
            docxResultPending.current?.file === selectedFile &&
            docxResultPending.current.epoch === epoch
        )
            return;
        const pending = { file: selectedFile, epoch };
        docxResultPending.current = pending;
        update({ busy: true, error: null });
        try {
            await buildReviewResult(selectedFile, docxReview.proposals);
        } catch (requestError) {
            if (epoch !== docxReviewEpoch.current) return;
            update(
                {
                    error:
                        requestError instanceof Error
                            ? requestError.message
                            : "Не удалось создать итоговый DOCX.",
                },
                selectedFile,
            );
        } finally {
            if (docxResultPending.current === pending) docxResultPending.current = null;
            if (epoch === docxReviewEpoch.current) update({ busy: false }, selectedFile);
        }
    }

    function onReviewExport() {
        if (
            !docxReview ||
            !maskedFile ||
            busy ||
            docxReview.proposals.some((item) => item.decision === "pending")
        )
            return;
        downloadBlob(maskedFile.result, maskedFile.resultName);
    }

    function onReviewPrint() {
        if (!docxReview?.loaded || busy) return;
        window.print();
    }

    function onReviewEmail() {
        if (
            !selectedFile ||
            !docxReview?.loaded ||
            !maskedFile ||
            busy ||
            docxReview.proposals.some((item) => item.decision === "pending")
        )
            return;
        openReviewEmail("DOCX", selectedFile.name, maskedFile.resultName);
        downloadBlob(maskedFile.result, maskedFile.resultName);
    }

    async function handleTextMask(profile: Profile) {
        update({
            busy: true,
            jobStatus: null,
            textReviewConfirmed: false,
            textReviewDecisions: {},
            ...(textBaseName !== null
                ? {
                      correctionBaseline: null,
                      corrections: null,
                      result: "",
                      keys: "",
                      stats: null,
                  }
                : {}),
        });
        try {
            const response = await fetch(
                profile === "basic" ? "/api/mask" : "/api/office/strict-text",
                {
                    method: "POST",
                    headers:
                        profile === "basic"
                            ? { "Content-Type": "application/json" }
                            : {
                                  "Content-Type": "application/octet-stream",
                                  "X-Processing-Profile": profile,
                              },
                    body: profile === "basic" ? JSON.stringify({ text: input }) : input,
                },
            );
            if (!response.ok) {
                throw new Error(await readErrorDetail(response));
            }
            const controller = new AbortController();
            pollingController.current = controller;
            let data: MaskResponse;
            if (response.status === 202) {
                const accepted = await trackAccepted(response);
                data = await jobToMaskResponse(accepted, controller.signal, (jobStatus) =>
                    update({ jobStatus }),
                );
                endJob();
            } else {
                data = (await response.json()) as MaskResponse;
            }
            const stats = statsFromAggregate(data.stats);
            const entities = deriveEntities(input, data.text, data.keys);
            if (
                textBaseName !== null &&
                (entities === null ||
                    entities.length !== data.stats.total ||
                    remask(input, entities).result !== data.text)
            ) {
                throw new Error(
                    "Не удалось сверить фрагменты с исходным TXT. Выгрузка недоступна.",
                );
            }
            update({
                result: data.text,
                keys: data.keys,
                stats,
                correctionBaseline: { result: data.text, keys: data.keys, stats },
                corrections: entities,
                selectedEntityId: null,
                selection: null,
            });
        } catch (requestError) {
            update({
                result: "",
                keys: "",
                stats: null,
                corrections: null,
                correctionBaseline: null,
                selectedEntityId: null,
                error:
                    requestError instanceof Error
                        ? requestError.message
                        : "Не удалось выполнить маскирование.",
            });
        } finally {
            finish();
        }
    }

    function decideTextOccurrences(ids: string[], accepted: boolean | null) {
        const decisions = { ...state.textReviewDecisions };
        for (const id of ids) {
            if (accepted === null) delete decisions[id];
            else decisions[id] = accepted;
        }
        update({ textReviewDecisions: decisions, textReviewConfirmed: false });
    }

    function confirmTextReview() {
        if (
            textBaseName === null ||
            !corrections ||
            !correctionBaseline ||
            corrections.some((item) => !(item.id in state.textReviewDecisions))
        )
            return;
        const accepted = corrections.filter((item) => state.textReviewDecisions[item.id]);
        const outcome = remask(input, accepted);
        if (outcome.stats.total !== accepted.length) {
            update({ error: "Не удалось сверить выбранные маски. Выгрузка недоступна." });
            return;
        }
        update({
            ...outcome,
            keys: accepted.length ? outcome.keys : "",
            textReviewConfirmed: true,
        });
    }

    async function handleUnmask(protection: Profile = "basic") {
        if (busy || state.selectingFiles || state.recoveryFormat === "pdf") return;
        const epoch = ++restoreEpoch.current;
        const restoreUpdate = (patch: Partial<ModeState>) => {
            if (epoch === restoreEpoch.current) update(patch);
        };
        restoreUpdate({ error: null });
        if (state.recoveryBatch) {
            const controller = new AbortController();
            pollingController.current = controller;
            restoreUpdate({
                busy: true,
                restored: "",
                restoredFile: null,
                batchProgress: { steps: {} },
                jobStatus: null,
            });
            try {
                const form = new FormData();
                form.append("file", state.recoveryBatch.archive);
                if (protection !== "basic") form.append("processing_profile", protection);
                const response = await fetch("/api/office/restore-batch-progress", {
                    method: "POST",
                    body: form,
                    signal: controller.signal,
                });
                if (!response.ok) throw new Error(await readErrorDetail(response));
                if (!response.body) throw new Error("Не удалось получить статус пакета.");
                const blob = await readBatchRecovery(response.body, (batchProgress) =>
                    restoreUpdate({ batchProgress }),
                );
                restoreUpdate({ restoredFile: { blob, name: "originals.zip" } });
            } catch (error) {
                if (!controller.signal.aborted)
                    restoreUpdate({
                        error: error instanceof Error ? error.message : "Пакет не восстановлен.",
                    });
            } finally {
                if (epoch === restoreEpoch.current) finish();
            }
            return;
        }
        if (!hasText && !hasFile) return;
        // Never send malformed keys to the backend; the editor shows the reason.
        if (!demaskKeys.trim()) {
            restoreUpdate({ error: "Добавьте собственный YAML к документу или тексту." });
            return;
        }
        if (keysError !== null) {
            restoreUpdate({ error: keysError });
            return;
        }

        restoreUpdate({ busy: true, jobStatus: null });
        try {
            if (inFileMode) {
                if (recoveryKeysFormat(demaskKeys) === "original") {
                    const form = new FormData();
                    form.append("file", selectedFile!);
                    if (protection !== "basic") form.append("processing_profile", protection);
                    form.append(
                        "keys",
                        new Blob([demaskKeys], { type: "application/yaml" }),
                        "keys.yaml",
                    );
                    const response = await fetch("/api/office/restore-original", {
                        method: "POST",
                        body: form,
                    });
                    if (!response.ok) throw new Error(await readErrorDetail(response));
                    const accepted = await trackAccepted(response);
                    const controller = new AbortController();
                    pollingController.current = controller;
                    const result = await waitForJob(accepted, controller.signal, (jobStatus) =>
                        restoreUpdate({ jobStatus }),
                    );
                    const original = [...result.entries].find(([name]) =>
                        /^original\.(docx|xlsx|rtf|xlsm|pdf)$/.test(name),
                    );
                    if (!original) throw new Error("Сервер не вернул точный оригинал.");
                    restoreUpdate({
                        restoredFile: { blob: original[1], name: original[0] },
                        demaskUnused: [],
                        error: null,
                    });
                    endJob();
                    return;
                }
                if (protection !== "basic")
                    throw new Error(
                        "Для выбранного профиля загрузите ключ точного восстановления оригинала.",
                    );
                const response = await requestFileUnmask();
                if (!response.ok) {
                    throw new Error(await readErrorDetail(response));
                }
                // The backend returns a ZIP: restored .docx + a report manifest.
                let bundle: Awaited<ReturnType<typeof unpackRestoreArchive>>;
                if (response.status === 202) {
                    const accepted = await trackAccepted(response);
                    const controller = new AbortController();
                    pollingController.current = controller;
                    bundle = await jobRestoreBundle(accepted, controller.signal, (jobStatus) =>
                        restoreUpdate({ jobStatus }),
                    );
                    endJob();
                } else {
                    bundle = await unpackRestoreArchive(await response.blob());
                }
                restoreUpdate({
                    restoredFile: { blob: bundle.docx, name: bundle.docxName },
                    demaskUnused: bundle.manifest.statistics.unused_keys ?? [],
                    error: null,
                });
            } else {
                const response = await requestTextUnmask(protection);
                if (!response.ok) {
                    throw new Error(await readErrorDetail(response));
                }
                let data: UnmaskResponse;
                if (response.status === 202) {
                    const accepted = await trackAccepted(response);
                    const controller = new AbortController();
                    pollingController.current = controller;
                    data = await jobToUnmaskResponse(accepted, controller.signal, (jobStatus) =>
                        restoreUpdate({ jobStatus }),
                    );
                    endJob();
                } else {
                    data = (await response.json()) as UnmaskResponse;
                }
                restoreUpdate({ restored: data.text, error: null });
            }
        } catch (requestError) {
            restoreUpdate({
                restored: "",
                restoredFile: null,
                error:
                    requestError instanceof Error
                        ? requestError.message
                        : "Не удалось выполнить демаскирование.",
            });
        } finally {
            if (epoch === restoreEpoch.current) finish();
        }
    }

    /** Extract a Russian error `detail` from a failed proxied response. */
    async function readErrorDetail(response: Response): Promise<string> {
        const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
        return payload?.detail ?? `Ошибка сервера (${response.status}).`;
    }

    async function requestTextUnmask(protection: Profile): Promise<Response> {
        return fetch(protection === "basic" ? "/api/unmask" : "/api/office/protected-text-unmask", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Processing-Profile": protection },
            body: JSON.stringify({ text: input, keys: demaskKeys }),
        });
    }

    async function requestFileUnmask(): Promise<Response> {
        const file = selectedFile;
        if (!file) throw new Error("Файл не выбран.");
        const formData = new FormData();
        formData.append("file", file, file.name);
        formData.append("keys", demaskKeys);
        return fetch("/api/unmask-file", { method: "POST", body: formData });
    }

    function onKeysSelected(event: React.ChangeEvent<HTMLInputElement>) {
        const files = Array.from(event.target.files ?? []);
        if (files.length) void applyFiles(files);
    }

    function onKeysDrop(event: DragEvent<HTMLDivElement>) {
        onDrop(event);
    }

    function downloadMaskedFile() {
        if (!maskedFile) return;
        downloadBlob(maskedFile.result, maskedFile.resultName);
    }

    function downloadMaskedText() {
        if (result.length === 0) return;
        const base = textBaseName ?? "текст";
        downloadBlob(
            new Blob([result], { type: "text/plain;charset=utf-8" }),
            `${base} (замаскированный).txt`,
        );
    }

    function tabDocumentResult(workflow: AppMode): { blob: Blob; name: string } | null {
        const draft = stateByMode[workflow];
        if (draft.error !== null) return null;
        if (workflow === "unmask" && draft.restoredFile) return draft.restoredFile;
        const value =
            workflow === "mask"
                ? draft.textReviewConfirmed && draft.stats?.total !== 0
                    ? draft.result
                    : ""
                : draft.restored;
        if (!draft.textBaseName || !value) return null;
        const suffix = workflow === "mask" ? "замаскированный" : "демаскированный";
        return {
            blob: new Blob([value], { type: "text/plain;charset=utf-8" }),
            name: `${draft.textBaseName} (${suffix}).txt`,
        };
    }

    /** Download the masked artifact, whichever mode produced it. */
    function downloadResult() {
        if (textBaseName !== null && !state.textReviewConfirmed) return;
        if (inFileMode) {
            downloadMaskedFile();
        } else {
            downloadMaskedText();
        }
    }

    /** Download the restored (demasked) artifact, text or document. */
    function downloadRestored() {
        if (restoredFile) {
            downloadBlob(restoredFile.blob, restoredFile.name);
            return;
        }
        if (restored.length === 0) return;
        const base = textBaseName ?? "текст";
        downloadBlob(
            new Blob([restored], { type: "text/plain;charset=utf-8" }),
            `${base} (демаскированный).txt`,
        );
    }

    /** Keys download: in file mode the name comes from the archive, else derived. */
    function downloadKeys() {
        if (textBaseName !== null && !state.textReviewConfirmed) return;
        if (keys.length === 0) return;
        if (maskedFile) {
            downloadBlob(maskedFile.keys, maskedFile.keysName);
            return;
        }
        const base = textBaseName ?? "текст";
        downloadBlob(
            new Blob([keys], { type: "application/yaml;charset=utf-8" }),
            `${base} (ключи демаскировки).yaml`,
        );
    }

    async function downloadMaskArchive(encryptZip = false) {
        if (!canDownloadResult || !canDownloadKeys) return;
        const base = textBaseName ?? "текст";
        const bundle = maskedFile
            ? maskedFile
            : {
                  result: new Blob([result], {
                      type: "text/plain;charset=utf-8",
                  }),
                  resultName: `${base} (замаскированный).txt`,
                  keys: new Blob([keys], { type: "application/yaml;charset=utf-8" }),
                  keysName: `${base} (ключи демаскировки).yaml`,
              };
        const save = beginDownload("basic", encryptZip);
        try {
            const archive = await createMaskedDownloadArchive(bundle);
            const documentBase =
                bundle.resultName
                    .split(/[\\/]/)
                    .at(-1)
                    ?.replace(/\.[^.]+$/, "") || "замаскированный документ";
            void save(archive, `${documentBase} (документ и ключи).zip`).catch(reportFailure);
        } catch {
            update(
                { error: "Не удалось подготовить архив для скачивания." },
                selectedFile ?? undefined,
            );
        }
    }

    /** Drag-and-drop props shared by the input panes (both modes). */
    const drag: DragHandlers = { dragging, onDragEnter, onDragOver, onDragLeave, onDrop };

    /** Masking file button: Cancel an active job, else remove/pick a file. */
    function onMaskFileActionPress() {
        if (activeJob) {
            void onCancelJob();
            return;
        }
        if (busy) return;
        if (inFileMode) {
            // Removing the input must also drop the previous result (including
            // the "nothing was masked" notice).
            resetResult();
            update({ selectedFile: null, textBaseName: null });
            if (fileInputRef.current) {
                fileInputRef.current.value = "";
            }
        } else {
            fileInputRef.current?.click();
        }
    }

    /** One recovery picker, including replacement of a complete pair. */
    function onDataFileActionPress() {
        if (activeJob) {
            void onCancelJob();
            return;
        }
        if (busy || state.selectingFiles) return;
        fileInputRef.current?.click();
    }

    /** Demasking keys-file button: load `.yaml`, or open the picker. */
    function onKeysFileActionPress() {
        if (busy) return;
        keysInputRef.current?.click();
    }

    return {
        mode,
        loadTextMaskingFile,
        textFileName: stateByMode.mask.textBaseName,
        tabDocumentResult,
        textReviewConfirmed: state.textReviewConfirmed,
        textReviewDecisions: state.textReviewDecisions,
        decideTextOccurrences,
        confirmTextReview,
        importMaskingFile,
        inMaskMode,
        onModeChange,
        cancelBatchRecovery,
        input,
        selectedFile,
        maskingFile: stateByMode.mask.selectedFile,
        docxReview,
        docxReviewSessionId,
        startDocxReview,
        onReviewPrepare,
        onReviewManualAdd,
        onReviewSearchAdd,
        onReviewSelect,
        onReviewEdit,
        onReviewDecision,
        onReviewFilter,
        onReviewRange,
        onReviewLabelChange,
        onReviewMerge,
        onReviewAcceptVisible,
        onReviewExport,
        onReviewPrint,
        onReviewEmail,
        onReviewTypesChange,
        onReviewProfileDraft,
        onReviewExit,
        inFileMode,
        busy: busy || state.selectingFiles,
        jobStatus: state.jobStatus,
        batchProgress: state.batchProgress,
        changeBatchKey,
        selectingFiles: state.selectingFiles,
        recoveryDraft: stateByMode.unmask,
        onRecoveryReset,
        onDemaskKeysChange,
        activeJob,
        maskEnabled,
        unmaskEnabled,
        keysInvalid,
        demaskKeys,
        inputTab,
        demaskStats,
        drag,
        onTextChange,
        onInputSelect,
        corrections,
        selectedEntityId,
        selection,
        onSelectEntity,
        onChangeEntityLabel,
        onRemoveEntity,
        onApplySelection,
        onChangeRange,
        onAddEntity,
        onResetCorrections,
        correctionBaseline,
        onMaskFileActionPress,
        onDataFileActionPress,
        onKeysFileActionPress,
        onCancelJob,
        handleMask,
        handleUnmask,
        update,
        onKeysDrop,
        error,
        resultTab,
        stats,
        keys,
        maskedNothing,
        showResultPreview,
        maskedFile,
        result,
        restored,
        restoredFile,
        canDownloadResult,
        canDownloadKeys,
        canDownloadRestored,
        downloadResult,
        downloadKeys,
        downloadMaskArchive,
        downloadRestored,
        inputTextRef,
        resultTextRef,
        sourceDocRef,
        maskedDocRef,
        restoredDocRef,
        fileInputRef,
        keysInputRef,
        onFileSelected,
        onKeysSelected,
    };
}
