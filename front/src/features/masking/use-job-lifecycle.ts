"use client";

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { JobSession } from "@/features/masking/mask-requests";
import { restoreReviewInput, textMaskResult } from "@/features/masking/text-review";
import type { ModeState, StateByMode } from "@/features/masking/types";
import {
    ACTIVE_JOB_KEY,
    cancelJob,
    type JobAccepted,
    type JobStatus,
    JobFailedError,
    waitForJob,
} from "@/shared/api/jobs";
import type { MaskResponse } from "@/shared/api/mask";
import { statsFromAggregate } from "@/shared/mask-stats";
import type { AppMode } from "@/shared/ui/brand";

type Update = (patch: Partial<ModeState>) => void;

/** The full lifecycle surface; `JobSession` is the read-only slice for requests. */
export interface JobLifecycle extends JobSession {
    finish(): void;
    onCancelJob(): Promise<void>;
}

interface JobLifecycleInput {
    mode: AppMode;
    reviewTxt?: boolean;
    activeJob: JobAccepted | null;
    update: Update;
    setStateByMode: Dispatch<SetStateAction<StateByMode>>;
}

/**
 * Owns the active job's lifecycle: the sessionStorage handle, the polling
 * AbortController, cancellation and reload-resume. The opaque 202 handle and
 * mode can carry a TXT flag. Never store inputs, keys or filenames here.
 */
export function useJobLifecycle({
    mode,
    reviewTxt = false,
    activeJob,
    update,
    setStateByMode,
}: JobLifecycleInput): JobLifecycle {
    const maskPolling = useRef<AbortController | null>(null);
    const unmaskPolling = useRef<AbortController | null>(null);
    const pollingController = mode === "mask" ? maskPolling : unmaskPolling;

    function reportProgress(jobMode: AppMode, status: JobStatus) {
        setStateByMode((current) => {
            const slice = current[jobMode];
            if (!slice.activeJob || slice.activeJob.job_id !== status.job_id) return current;
            const { phase, progress } = status;
            if (slice.jobProgress?.phase === phase && slice.jobProgress.progress === progress)
                return current;
            return { ...current, [jobMode]: { ...slice, jobProgress: { phase, progress } } };
        });
    }

    /** Remember the active job so Cancel and reload-resume can find it. */
    async function trackAccepted(response: Response): Promise<JobAccepted> {
        const accepted = (await response.json()) as JobAccepted;
        update({ activeJob: accepted, jobProgress: null });
        try {
            window.sessionStorage.setItem(
                ACTIVE_JOB_KEY,
                JSON.stringify({
                    mode,
                    accepted,
                    ...(reviewTxt ? { reviewTxt: true } : {}),
                }),
            );
        } catch {
            /* private mode: in-memory state still supports Cancel this session */
        }
        return accepted;
    }

    /** Drop the active job after a terminal state or explicit dismissal. */
    function endJob() {
        update({ activeJob: null, jobProgress: null });
        clearStoredJob(mode);
    }

    /** Release polling state after any run (success, failure or cancellation). */
    function finish() {
        pollingController.current = null;
        endJob();
        update({ busy: false });
    }

    /** Cancel the server-side job (AbortController only stops local polling). */
    async function onCancelJob() {
        if (!activeJob) return;
        const outcome = await cancelJob(activeJob);
        if (outcome.kind === "accepted") {
            pollingController.current?.abort();
            endJob();
            update({ busy: false, error: "Задание отменено." });
            return;
        }
        if (outcome.kind === "already_terminal") {
            // The job won the race and finished before the DELETE arrived.
            pollingController.current?.abort();
            endJob();
            update({ busy: false, error: "Задание уже завершено. Проверьте результат." });
            return;
        }
        // Server/network failure: keep the active job and polling so the user
        // can retry; never claim the worker was stopped.
        update({ error: "Не удалось подтвердить отмену задания. Повторите попытку." });
    }

    // Never follow a URL supplied by browser storage. Only the authenticated
    // job result can restore a review, and it belongs to its original mode.
    useEffect(() => {
        const stored = readStoredJob();
        if (!stored) return;
        const { mode: jobMode, accepted, reviewTxt: resumeTxt } = stored;
        setStateByMode((current) => ({
            ...current,
            [jobMode]: { ...current[jobMode], activeJob: accepted, busy: true },
        }));
        const controller = new AbortController();
        const owner = jobMode === "mask" ? maskPolling : unmaskPolling;
        owner.current = controller;
        void waitForJob(accepted, controller.signal, (status) => reportProgress(jobMode, status))
            .then(async (result) => {
                if (controller.signal.aborted) return;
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
                            jobProgress: null,
                            busy: false,
                            error: "Задание завершено. Повторите операцию, чтобы скачать файл.",
                        },
                    }));
                    clearStoredJob(jobMode);
                    return;
                }
                const json = await jsonEntry.text();
                if (controller.signal.aborted) return;
                const payload = JSON.parse(json) as Partial<MaskResponse> & {
                    processing_profile?: "basic" | "enhanced" | "strict";
                };
                // Rebuild the review from the owner's authenticated job result.
                // The original file name was deliberately never persisted.
                const resumedTxt = jobMode === "mask" && resumeTxt ? resumeTextFile(payload) : null;
                setStateByMode((current) => {
                    const slice = {
                        ...current[jobMode],
                        activeJob: null,
                        busy: false,
                        jobProgress: null,
                        resumedProfile:
                            jobMode === "mask" ? (payload.profile_snapshot ?? null) : null,
                        resultProtection:
                            jobMode === "mask" ? (payload.processing_profile ?? "basic") : "basic",
                    };
                    if (resumedTxt) return { ...current, mask: { ...slice, ...resumedTxt } };
                    if (jobMode === "mask" && payload.stats !== undefined) {
                        return {
                            ...current,
                            [jobMode]: {
                                ...slice,
                                result: payload.text ?? "",
                                keys: payload.keys ?? "",
                                stats: statsFromAggregate(payload.stats),
                            },
                        };
                    }
                    return { ...current, [jobMode]: { ...slice, restored: payload.text ?? "" } };
                });
                clearStoredJob(jobMode);
            })
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                setStateByMode((current) => ({
                    ...current,
                    [jobMode]: {
                        ...current[jobMode],
                        activeJob: null,
                        jobProgress: null,
                        busy: false,
                        error:
                            error instanceof JobFailedError
                                ? error.message
                                : resumeTxt
                                  ? "Не удалось восстановить проверку TXT."
                                  : "Не удалось обработать задание.",
                    },
                }));
                clearStoredJob(jobMode);
            });
        return () => {
            controller.abort();
            if (owner.current === controller) owner.current = null;
        };
    }, [setStateByMode]);

    // A page unmount cannot wait for a running job. Stop local polling (and
    // any in-flight unpack/checks) without cancelling the server job: only a
    // confirmed DELETE does that. Each mode owns an independent controller.
    useEffect(
        () => () => {
            for (const owner of [maskPolling, unmaskPolling]) {
                owner.current?.abort();
                owner.current = null;
            }
        },
        [],
    );

    return {
        trackAccepted,
        endJob,
        finish,
        pollingController,
        onCancelJob,
        onStatus: (status) => reportProgress(mode, status),
    };
}

function resumeTextFile(
    payload: Partial<MaskResponse> & { processing_profile?: "basic" | "enhanced" | "strict" },
) {
    const { text, keys, stats } = payload;
    if (typeof text !== "string" || typeof keys !== "string" || !stats)
        throw new Error("Не удалось восстановить проверку TXT.");
    const input = restoreReviewInput(text, keys);
    return {
        input,
        textBaseName: "текст",
        ...textMaskResult(input, { text, keys, stats }, true),
        resultProtection: payload.processing_profile ?? "basic",
    };
}

type StoredJob = { mode: AppMode; accepted: JobAccepted; reviewTxt?: boolean };

function readStoredJob(): StoredJob | null {
    try {
        const raw = window.sessionStorage.getItem(ACTIVE_JOB_KEY);
        if (!raw) return null;
        const { mode, accepted, reviewTxt } = JSON.parse(raw) as StoredJob;
        if (mode !== "mask" && mode !== "unmask") return null;
        if (reviewTxt !== undefined && (reviewTxt !== true || mode !== "mask")) return null;
        const id = accepted?.job_id;
        if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
            return null;
        const path = "/api/jobs/" + id;
        if (accepted.status_url !== path || accepted.result_url !== path + "/result") return null;
        return { mode, accepted, ...(reviewTxt ? { reviewTxt: true } : {}) };
    } catch {
        return null;
    }
}

function clearStoredJob(mode: AppMode) {
    try {
        if (readStoredJob()?.mode === mode) window.sessionStorage.removeItem(ACTIVE_JOB_KEY);
    } catch {
        /* Private browsing can block storage independently of job polling. */
    }
}
