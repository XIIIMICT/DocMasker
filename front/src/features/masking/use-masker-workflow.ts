"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import { canDemask } from "@/features/masking/demask-guard";
import {
    operationError,
    postMaskFile,
    postMaskText,
    postUnmaskFile,
    postUnmaskText,
    readErrorDetail,
    resolveMaskBundle,
    resolveMaskResponse,
    resolveRestoreBundle,
    resolveUnmaskResponse,
} from "@/features/masking/mask-requests";
import {
    downloadKeys as saveKeys,
    downloadMaskedFile as saveMaskedFile,
    downloadMaskedText as saveMaskedText,
    downloadRestored as saveRestored,
} from "@/features/masking/result-download";
import { confirmReview, textMaskResult, type TextReview } from "@/features/masking/text-review";
import { fileKind } from "@/features/masking/types";
import { useFileInput } from "@/features/masking/use-file-input";
import { useJobLifecycle } from "@/features/masking/use-job-lifecycle";
import { useModeDrafts } from "@/features/masking/use-mode-drafts";
import { isOfficeCapsule, recoverOffice } from "@/features/office/api";
import {
    cancelPdf,
    isPdfPixelKeys,
    pdfFile,
    pdfStatus,
    startPdfRecovery,
} from "@/features/pdf/api";
import { strongerProfile, type ProtectionProfile } from "@/features/protection/profile";
import { validateKeysYaml } from "@/shared/api/mask";
import { countPlaceholdersInDocx } from "@/shared/api/placeholder-count";
import { useSyncedScroll } from "@/shared/hooks/use-synced-scroll";
import { type MaskStats, statsFromManifest, statsFromParsedKeys } from "@/shared/mask-stats";
import { parseKeys } from "@/shared/masking/keys-parse";

/**
 * Composition root for the masking page. Draft ownership lives in
 * `useModeDrafts`, the active job in `useJobLifecycle`, file/DOM input in
 * `useFileInput`, requests in `mask-requests.ts` and downloads in
 * `result-download.ts`. This hook keeps only the derived view-model, scroll
 * wiring and the two operation boundaries; the shape returned here is the
 * contract consumed by `app/masker-page.tsx`.
 */
export function useMaskerWorkflow(
    unlockKeys?: (file: File) => Promise<File>,
    askPassword?: () => Promise<string>,
    protection: ProtectionProfile = "basic",
) {
    const { mode, inMaskMode, state, setStateByMode, update, resetResult, onModeChange } =
        useModeDrafts();
    const {
        input,
        selectedFile,
        recoveryArchive,
        textBaseName,
        result,
        keys,
        stats,
        textReview,
        maskedFile,
        demaskKeys,
        restored,
        restoredFile,
        demaskUnused,
        demaskOccurrences,
        inputTab,
        resultTab,
        busy,
        error,
        activeJob,
    } = state;
    const dragging = state.dragging;

    const jobs = useJobLifecycle({
        mode,
        activeJob,
        update,
        setStateByMode,
        reviewTxt: inMaskMode && textBaseName !== null,
    });
    const { finish, onCancelJob } = jobs;

    const hasText = input.trim().length > 0;
    const hasFile = selectedFile !== null || recoveryArchive !== null;
    // Exactly one input mode is active; a selected DOCX takes precedence.
    const inFileMode = hasFile;
    const batchRecovery = useRef<AbortController | null>(null);
    const pdfRecoveryJob = useRef<string | null>(null);
    const [recoveryProgress, setRecoveryProgress] = useState<{
        done: number;
        total: number;
        kind: "pairs" | "pdf" | "office";
    } | null>(null);
    useEffect(() => () => batchRecovery.current?.abort(), []);

    const {
        format,
        selectFormat,
        preview,
        previewFile,
        clearPreview,
        formatError,
        chooseFiles,
        cancelRead,
        fileInputRef,
        keysInputRef,
        drag,
        onFileSelected,
        onKeysSelected,
        onKeysDrop,
        onMaskFileActionPress,
        onDataFileActionPress,
        onKeysFileActionPress,
    } = useFileInput({
        inMaskMode,
        busy,
        dragging,
        inFileMode,
        activeJob,
        onCancelJob: () => void onCancelJob(),
        update,
        resetResult,
        ...(unlockKeys ? { unlockKeys } : {}),
    });

    // Demasking a DOCX: the masked placeholders live inside the file, so
    // count them asynchronously for the tooltip's "с повторами" part. Text
    // mode counts them synchronously from the input string via the shared parse.
    useEffect(() => {
        if (inMaskMode || selectedFile === null || fileKind(selectedFile) !== "docx") {
            if (demaskOccurrences !== null) update({ demaskOccurrences: null });
            return;
        }
        let active = true;
        void countPlaceholdersInDocx(selectedFile)
            .then((counts) => {
                if (active) update({ demaskOccurrences: counts });
            })
            .catch(() => {
                if (!active) return;
                // Includes a failed lazy JSZip chunk load: surface it through
                // the same result-pane error path as every other async failure
                // instead of swallowing it into a null count.
                update({
                    demaskOccurrences: null,
                    error: "Не удалось подготовить данные документа.",
                });
            });
        return () => {
            active = false;
        };
    }, [inMaskMode, selectedFile]);

    // Paired scroll panes: original on the left, result on the right. Both text
    // areas and both DOCX previews scroll in lock-step. DOM refs stay here at
    // the UI/workflow boundary.
    const inputTextRef = useRef<HTMLTextAreaElement>(null);
    const resultTextRef = useRef<HTMLTextAreaElement>(null);
    const sourceDocRef = useRef<HTMLDivElement>(null);
    const maskedDocRef = useRef<HTMLDivElement>(null);
    const restoredDocRef = useRef<HTMLDivElement>(null);

    const maskEnabled = !busy && (hasText || hasFile);
    // Demasking needs both an input (text or DOCX) and valid keys. The keys are
    // parsed once per edit and the same result feeds validation, the tooltip
    // counts and (through mask.ts) the preview highlights.
    const portablePair = useMemo(() => isOfficeCapsule(demaskKeys), [demaskKeys]);
    const pdfPair = useMemo(() => isPdfPixelKeys(demaskKeys), [demaskKeys]);
    const parsedDemaskKeys = useMemo(
        () => parseKeys(portablePair || pdfPair ? "" : demaskKeys),
        [demaskKeys, portablePair, pdfPair],
    );
    const keysError =
        portablePair || pdfPair
            ? selectedFile && (!pdfPair || /\.pdf$/i.test(selectedFile.name))
                ? null
                : pdfPair
                  ? "Для этих ключей выберите замаскированный PDF."
                  : "Для восстановления пары выберите документ."
            : demaskKeys.trim().length > 0
              ? validateKeysYaml(parsedDemaskKeys)
              : null;
    const keysInvalid = keysError !== null;
    const hasDemaskKeys = demaskKeys.trim().length > 0 && !keysInvalid;
    const unmaskEnabled = recoveryArchive
        ? !busy
        : canDemask({
              busy,
              hasText,
              hasFile,
              hasKeys: hasDemaskKeys,
              keysError,
          });
    // For demasking, the counts mirror masking; entries whose placeholder is
    // absent from the masked input are reported as "не применено". In file mode
    // the document text is only known to the backend, so the unused list comes
    // from its response (`demaskUnused`); in text mode it is derived live.
    const demaskStats: MaskStats | null = hasDemaskKeys
        ? {
              ...statsFromParsedKeys(
                  parsedDemaskKeys,
                  inFileMode ? null : input,
                  inFileMode ? (demaskOccurrences ?? undefined) : undefined,
              ),
              ...(inFileMode && demaskUnused !== null ? { unused: demaskUnused } : {}),
          }
        : null;
    // An error always surfaces in the result pane, so the result is a TextArea
    // (never a document preview) while one is shown.
    const showResultPreview = inFileMode && maskedFile !== null && error === null;
    // The demasking result is a document when a `.docx` was demasked.
    const showRestoredPreview = inFileMode && restoredFile !== null && error === null;
    // A run happened and masked nothing: the result pane explains it and the
    // keys tab / downloads stay disabled.
    const maskedNothing = error === null && stats !== null && stats.total === 0;
    const needsTextReview =
        inMaskMode &&
        !inFileMode &&
        textBaseName !== null &&
        (!textReview?.confirmed || state.reviewDraft !== null);
    // The result tab holds the masked artifact once a run has produced one.
    const canDownloadResult =
        error === null &&
        !needsTextReview &&
        !maskedNothing &&
        (inFileMode ? maskedFile !== null : result.length > 0);
    const canDownloadKeys = error === null && !needsTextReview && keys.length > 0;
    // The demasking result can be downloaded once a run produced one.
    const canDownloadRestored =
        error === null &&
        (inFileMode ? restoredFile !== null && !state.restoredFileStale : restored.length > 0);

    const editorVisible = format === "office" && !preview && !state.reviewDraft;
    useSyncedScroll(
        inputTextRef,
        resultTextRef,
        editorVisible && !inFileMode && resultTab === "result",
    );
    useSyncedScroll(
        sourceDocRef,
        maskedDocRef,
        editorVisible && showResultPreview && resultTab === "result",
    );
    useSyncedScroll(sourceDocRef, restoredDocRef, showRestoredPreview && inputTab === "data");

    function onTextChange(value: string) {
        cancelRead();
        update({
            input: value,
            selectedFile: null,
            recoveryArchive: null,
            textBaseName: value ? textBaseName : null,
            textFile: null,
        });
        resetResult();
    }

    function onDemaskKeysChange(value: string) {
        cancelRead();
        // Keep the DOCX surface mounted for debounced highlights. Only a fresh
        // recovery can make a result from changed keys downloadable again.
        update({
            demaskKeys: value,
            keysFile: null,
            restored: "",
            restoredFileStale: restoredFile !== null,
            demaskUnused: null,
            error: null,
        });
    }

    async function runMask(resolveSnapshot?: () => Promise<ProfileSnapshot>) {
        if (busy || format !== "office" || preview) return;
        if (
            protection === "strict" &&
            !window.confirm("Для маскировки будет использован одноразовый обработчик. Продолжить?")
        )
            return;
        cancelRead();
        update({ error: null });
        if (!hasText && !hasFile) return;

        update({ busy: true });
        let snapshot: ProfileSnapshot | undefined;
        if (resolveSnapshot) {
            try {
                snapshot = await resolveSnapshot();
            } catch (requestError) {
                update({
                    error: operationError(requestError, "Не удалось проверить профиль маскировки."),
                });
                finish();
                return;
            }
        }
        resetResult();
        if (hasFile) {
            await handleFileMask(snapshot);
        } else {
            await handleTextMask(snapshot);
        }
    }

    async function handleTextMask(snapshot?: ProfileSnapshot) {
        try {
            const response = await postMaskText(input, snapshot, protection);
            if (!response.ok) {
                throw new Error(await readErrorDetail(response));
            }
            const data = await resolveMaskResponse(response, jobs);
            update(textMaskResult(input, data, textBaseName !== null));
        } catch (requestError) {
            update({
                result: "",
                keys: "",
                stats: null,
                error: operationError(requestError, "Не удалось выполнить маскирование."),
            });
        } finally {
            finish();
        }
    }

    function applyTextReview(draft: TextReview): boolean {
        if (!inMaskMode || busy || error || !textReview || draft.original !== textReview.original)
            return false;
        const outcome = confirmReview(input, draft);
        if (!outcome) return false;
        setStateByMode((current) => {
            const mask = current.mask;
            if (mask.busy || mask.textReview !== textReview || mask.input !== input) return current;
            return {
                ...current,
                mask: {
                    ...mask,
                    ...outcome,
                    reviewDraft: null,
                    resultTab: "result",
                    textReview: { ...draft, confirmed: true },
                },
            };
        });
        return true;
    }

    async function handleFileMask(snapshot?: ProfileSnapshot) {
        // Use the selected file from state so a dropped file (which never lands
        // in the hidden input) masks just like a picked one.
        const file = selectedFile;
        if (!file) return;
        try {
            const response = await postMaskFile(file, snapshot);
            if (!response.ok) {
                throw new Error(await readErrorDetail(response));
            }
            // The flat ZIP holds the masked .docx, keys and manifest.json.
            const bundle = await resolveMaskBundle(response, jobs);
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
                maskedFile: null,
                keys: "",
                stats: null,
                error: operationError(requestError, "Не удалось обработать файл."),
            });
        } finally {
            finish();
        }
    }

    async function handleUnmask() {
        if (recoveryArchive) {
            if (busy) return;
            const controller = new AbortController();
            batchRecovery.current = controller;
            cancelRead();
            update({ error: null, busy: true });
            setRecoveryProgress({ done: 0, total: 0, kind: "pairs" });
            try {
                const { recoverPairsArchive } = await import("@/features/protection/archive");
                const blob = await recoverPairsArchive(
                    recoveryArchive,
                    askPassword ??
                        (() => Promise.reject(new Error("Для открытия комплекта нужен пароль."))),
                    controller.signal,
                    (done, total) => {
                        if (!controller.signal.aborted)
                            setRecoveryProgress({ done, total, kind: "pairs" });
                    },
                    protection,
                    (id) => {
                        pdfRecoveryJob.current = id;
                    },
                );
                if (!controller.signal.aborted)
                    update({
                        restoredFile: { blob, name: "оригиналы.zip" },
                        restoredFileStale: false,
                        demaskUnused: null,
                    });
            } catch (requestError) {
                if (
                    !(requestError instanceof DOMException && requestError.name === "AbortError") &&
                    !controller.signal.aborted
                )
                    update({
                        restoredFile: null,
                        error: operationError(requestError, "Не удалось восстановить комплект."),
                    });
            } finally {
                if (batchRecovery.current === controller) {
                    batchRecovery.current = null;
                    setRecoveryProgress(null);
                    finish();
                }
            }
            return;
        }
        // Revalidate at the operation boundary: a visual `isDisabled` state is
        // not a guard against Enter/Space or a direct handler invocation.
        if (
            !canDemask({
                busy,
                hasText,
                hasFile,
                hasKeys: hasDemaskKeys,
                keysError,
            })
        ) {
            // Keep the existing UX: a malformed keys string shows the reason,
            // while empty input or a busy state is a silent no-op.
            if (keysError !== null) update({ error: keysError });
            return;
        }
        const dataFile = selectedFile;
        if (inFileMode && !dataFile) return;
        if (portablePair && dataFile) {
            if (
                protection === "strict" &&
                !window.confirm(
                    "Для восстановления будет использован одноразовый обработчик. Продолжить?",
                )
            )
                return;
            const controller = new AbortController();
            batchRecovery.current = controller;
            cancelRead();
            update({ error: null, busy: true });
            setRecoveryProgress({ done: 0, total: 100, kind: "office" });
            try {
                const restoredOffice = await recoverOffice(
                    dataFile,
                    demaskKeys,
                    controller.signal,
                    protection,
                    (id) => {
                        pdfRecoveryJob.current = id;
                    },
                    (done) => {
                        if (!controller.signal.aborted)
                            setRecoveryProgress({ done, total: 100, kind: "office" });
                    },
                );
                if (!controller.signal.aborted)
                    update({
                        restoredFile: restoredOffice,
                        restoredFileStale: false,
                        demaskUnused: null,
                    });
            } catch (requestError) {
                if (!controller.signal.aborted)
                    update({
                        restoredFile: null,
                        error: operationError(requestError, "Не удалось восстановить пару."),
                    });
            } finally {
                if (batchRecovery.current === controller) {
                    batchRecovery.current = null;
                    pdfRecoveryJob.current = null;
                    setRecoveryProgress(null);
                    finish();
                }
            }
            return;
        }
        if (pdfPair && dataFile) {
            if (
                protection === "strict" &&
                !window.confirm(
                    "Для восстановления будет использован одноразовый обработчик. Продолжить?",
                )
            )
                return;
            const controller = new AbortController();
            batchRecovery.current = controller;
            cancelRead();
            update({ error: null, busy: true });
            setRecoveryProgress({ done: 0, total: 100, kind: "pdf" });
            try {
                const accepted = await startPdfRecovery(
                    dataFile,
                    demaskKeys,
                    controller.signal,
                    protection,
                );
                pdfRecoveryJob.current = accepted.job_id;
                while (!controller.signal.aborted) {
                    const status = await pdfStatus(accepted.job_id, controller.signal);
                    setRecoveryProgress({ done: status.progress, total: 100, kind: "pdf" });
                    if (status.status === "succeeded") {
                        const blob = await pdfFile(
                            accepted.job_id,
                            "restored.pdf",
                            controller.signal,
                        );
                        if (!controller.signal.aborted)
                            update({
                                restoredFile: { blob, name: "восстановленный.pdf" },
                                restoredFileStale: false,
                                demaskUnused: null,
                            });
                        break;
                    }
                    if (["failed", "cancelled", "expired"].includes(status.status))
                        throw new Error(status.error_detail ?? "Не удалось восстановить PDF.");
                    await new Promise<void>((resolve, reject) => {
                        const timer = setTimeout(() => {
                            controller.signal.removeEventListener("abort", abort);
                            resolve();
                        }, 800);
                        function abort() {
                            clearTimeout(timer);
                            reject(new DOMException("Отменено", "AbortError"));
                        }
                        controller.signal.addEventListener("abort", abort, { once: true });
                    });
                }
            } catch (requestError) {
                if (!controller.signal.aborted)
                    update({
                        restoredFile: null,
                        error: operationError(requestError, "Не удалось восстановить PDF."),
                    });
            } finally {
                if (batchRecovery.current === controller) {
                    batchRecovery.current = null;
                    pdfRecoveryJob.current = null;
                    setRecoveryProgress(null);
                    finish();
                }
            }
            return;
        }
        if (
            !inFileMode &&
            protection === "strict" &&
            !window.confirm(
                "Для восстановления будет использован одноразовый обработчик. Продолжить?",
            )
        )
            return;
        cancelRead();
        update({ error: null, busy: true });
        try {
            if (inFileMode && dataFile) {
                const response = await postUnmaskFile(dataFile, demaskKeys);
                if (!response.ok) {
                    throw new Error(await readErrorDetail(response));
                }
                // The backend returns a ZIP: restored .docx + a report manifest.
                const bundle = await resolveRestoreBundle(response, jobs);
                update({
                    restoredFile: { blob: bundle.docx, name: bundle.docxName },
                    restoredFileStale: false,
                    demaskUnused: bundle.manifest.statistics.unused_keys ?? [],
                });
            } else {
                const response = await postUnmaskText(input, demaskKeys, protection);
                if (!response.ok) {
                    throw new Error(await readErrorDetail(response));
                }
                const data = await resolveUnmaskResponse(response, jobs);
                update({ restored: data.text });
            }
        } catch (requestError) {
            update({
                restored: "",
                restoredFile: null,
                error: operationError(requestError, "Не удалось выполнить демаскирование."),
            });
        } finally {
            finish();
        }
    }

    /** Download the masked artifact, whichever mode produced it. */
    function downloadResult() {
        if (!canDownloadResult) return;
        if (inFileMode) {
            saveMaskedFile(maskedFile);
        } else {
            saveMaskedText(result, textBaseName);
        }
    }

    /** Download the restored (demasked) artifact, text or document. */
    function downloadRestored() {
        if (!canDownloadRestored) return;
        saveRestored(restored, restoredFile, textBaseName);
    }

    function downloadKeys() {
        if (!canDownloadKeys || strongerProfile(protection, state.resultProtection) !== "basic")
            return;
        saveKeys(keys, maskedFile, textBaseName);
    }

    return {
        mode,
        inMaskMode,
        onModeChange,
        input,
        selectedFile,
        recoveryArchive,
        recoveryProgress,
        resultProtection: state.resultProtection,
        cancelBatchRecovery: async () => {
            const controller = batchRecovery.current;
            if (!controller) return;
            try {
                if (pdfRecoveryJob.current) await cancelPdf(pdfRecoveryJob.current);
                controller.abort();
            } catch (cause) {
                update({ error: operationError(cause, "Не удалось отменить восстановление.") });
            }
        },
        inFileMode,
        busy,
        activeJob,
        jobProgress: activeJob ? state.jobProgress : null,
        maskEnabled,
        textReview: busy || error || inFileMode ? null : textReview,
        needsTextReview,
        applyTextReview,
        unmaskEnabled,
        keysInvalid,
        demaskKeys,
        parsedDemaskKeys,
        inputTab,
        demaskStats,
        drag,
        format,
        selectFormat,
        preview,
        previewFile,
        clearPreview,
        formatError,
        chooseFiles,
        textBaseName,
        textFile: state.textFile,
        keysFile: state.keysFile,
        resumedProfile: state.resumedProfile,
        reviewDraft: state.reviewDraft,
        onDemaskKeysChange,
        onTextChange,
        onMaskFileActionPress,
        onDataFileActionPress,
        onKeysFileActionPress,
        onCancelJob,
        handleMask: () => runMask(),
        handleProfileMask: runMask,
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
        restoredFileStale: state.restoredFileStale && restoredFile !== null && !busy && !error,
        downloadResult,
        downloadKeys,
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
