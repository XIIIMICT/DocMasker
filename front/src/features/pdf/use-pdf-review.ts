"use client";

import { useEffect, useRef, useState } from "react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import type { ProtectionProfile } from "@/features/protection/profile";

import {
    cancelPdf,
    pdfAction,
    pdfFile,
    pdfStatus,
    startPdf,
    type PdfAction,
    type PdfReview,
    type PdfStatus,
    type PdfTarget,
} from "./api";

const KEY = "docmasker.pdfReview";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type Active = { id: string; action: PdfAction | "analyze"; reversible?: boolean };
type Saved = {
    reviewId: string | null;
    active: Active | null;
    output: Active | null;
    target: PdfTarget;
    protection?: ProtectionProfile;
};

function saved(): Saved | null {
    try {
        const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
        if (!value || typeof value !== "object") return null;
        const data = value as Partial<Saved>;
        if (!["pdf", "docx", "xlsx"].includes(data.target ?? "")) return null;
        if (
            data.reviewId !== null &&
            (typeof data.reviewId !== "string" || !UUID.test(data.reviewId))
        )
            return null;
        if (
            data.active &&
            (!UUID.test(data.active.id) ||
                ![
                    "analyze",
                    "mask_export",
                    "mask_rotate",
                    "convert_docx",
                    "convert_xlsx",
                    "convert_rotate",
                ].includes(data.active.action))
        )
            return null;
        if (
            data.output &&
            (!UUID.test(data.output.id) ||
                !["mask_export", "convert_docx", "convert_xlsx"].includes(data.output.action))
        )
            return null;
        const protection =
            data.protection && ["basic", "enhanced", "strict"].includes(data.protection)
                ? data.protection
                : "basic";
        return {
            reviewId: data.reviewId ?? null,
            active: data.active ?? null,
            output: data.output ?? null,
            target: data.target ?? "pdf",
            protection,
        };
    } catch {
        return null;
    }
}

export function usePdfReview() {
    const [hydrated, setHydrated] = useState(false);
    const [reviewId, setReviewId] = useState<string | null>(null);
    const [review, setReview] = useState<PdfReview | null>(null);
    const [active, setActive] = useState<Active | null>(null);
    const [target, setTarget] = useState<PdfTarget>("pdf");
    const [protection, setProtection] = useState<ProtectionProfile>("basic");
    const [status, setStatus] = useState<PdfStatus | null>(null);
    const [output, setOutput] = useState<Active | null>(null);
    const [visible, setVisible] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const request = useRef<AbortController | null>(null);
    const helperJob = useRef<string | null>(null);

    useEffect(() => {
        const initial = saved();
        if (initial) {
            setReviewId(initial.reviewId);
            setActive(initial.active);
            setOutput(initial.output);
            setTarget(initial.target);
            setProtection(initial.protection ?? "basic");
            setVisible(true);
        }
        setHydrated(true);
    }, []);

    useEffect(() => {
        if (!hydrated) return;
        try {
            if (reviewId || active || output)
                sessionStorage.setItem(
                    KEY,
                    JSON.stringify({ reviewId, active, output, target, protection }),
                );
            else sessionStorage.removeItem(KEY);
        } catch {
            /* The in-memory session remains available. */
        }
    }, [hydrated, reviewId, active, output, target, protection]);

    useEffect(() => {
        if (!reviewId) {
            setReview(null);
            return;
        }
        const controller = new AbortController();
        void pdfStatus(reviewId, controller.signal)
            .then((value) => {
                if (!controller.signal.aborted && value.review) {
                    setReview(value.review);
                    setProtection(value.processing_profile);
                }
            })
            .catch((cause: unknown) => {
                if (!controller.signal.aborted)
                    setError(
                        cause instanceof Error ? cause.message : "Не удалось открыть проверку PDF.",
                    );
            });
        return () => controller.abort();
    }, [reviewId]);

    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            try {
                const value = await pdfStatus(active.id, controller.signal);
                if (controller.signal.aborted) return;
                setStatus(value);
                setProtection(value.processing_profile);
                if (["staging", "queued", "running", "cancelling"].includes(value.status)) {
                    timer = setTimeout(poll, 800);
                    return;
                }
                if (value.status === "succeeded") {
                    if (
                        active.action === "analyze" ||
                        active.action === "mask_rotate" ||
                        active.action === "convert_rotate"
                    ) {
                        if (!value.review) {
                            setError("Результат проверки PDF недоступен.");
                            setActive(null);
                            return;
                        }
                        setReview(value.review);
                        setReviewId(active.id);
                        setOutput(null);
                    } else setOutput(active);
                    setError("");
                } else setError(value.error_detail ?? "Обработка PDF не завершена.");
                setActive(null);
            } catch (cause) {
                if (!controller.signal.aborted) {
                    setError(
                        cause instanceof Error
                            ? cause.message
                            : "Не удалось обновить состояние PDF.",
                    );
                    timer = setTimeout(poll, 2000);
                }
            }
        };
        void poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [active?.id]);

    useEffect(() => () => request.current?.abort(), []);

    async function start(
        file: File,
        nextTarget: PdfTarget,
        profile: ProfileSnapshot | null,
        nextProtection: ProtectionProfile = "basic",
    ) {
        if (busy || active) return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        setStatus(null);
        try {
            const accepted = await startPdf(
                file,
                nextTarget,
                profile,
                controller.signal,
                nextProtection,
            );
            if (controller.signal.aborted) return;
            setTarget(nextTarget);
            setProtection(nextProtection);
            setReviewId(null);
            setReview(null);
            setOutput(null);
            setActive({ id: accepted.job_id, action: "analyze" });
            setVisible(true);
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось загрузить PDF.");
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    async function openById(id: string, nextTarget: PdfTarget): Promise<boolean> {
        if (busy || active || !UUID.test(id)) return false;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        try {
            const value = await pdfStatus(id, controller.signal);
            if (value.status !== "succeeded" || !value.review) return false;
            setTarget(nextTarget);
            setProtection(value.processing_profile);
            setReview(value.review);
            setReviewId(id);
            setOutput(null);
            setVisible(true);
            return true;
        } catch {
            return false;
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    async function submit(
        action: PdfAction,
        data: object,
        reversible = false,
        draftRevision?: number,
    ) {
        if (!reviewId || busy || active) return;
        if (
            protection === "strict" &&
            !window.confirm("Для операции будет использован одноразовый обработчик. Продолжить?")
        )
            return;
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        setStatus(null);
        try {
            const accepted = await pdfAction(
                reviewId,
                action,
                data,
                reversible,
                controller.signal,
                draftRevision,
            );
            if (!controller.signal.aborted) {
                setActive({ id: accepted.job_id, action, reversible });
                setOutput(null);
            }
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось обработать PDF.");
        } finally {
            if (request.current === controller) {
                request.current = null;
                setBusy(false);
            }
        }
    }

    async function helper(
        action: "convert_spelling" | "convert_reocr",
        data: object,
    ): Promise<unknown> {
        if (!reviewId || busy || active) throw new Error("Дождитесь завершения текущей операции.");
        if (
            protection === "strict" &&
            !window.confirm("Для проверки будет использован одноразовый обработчик. Продолжить?")
        )
            throw new DOMException("Отменено", "AbortError");
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        setStatus(null);
        try {
            const accepted = await pdfAction(reviewId, action, data, false, controller.signal);
            helperJob.current = accepted.job_id;
            while (!controller.signal.aborted) {
                const value = await pdfStatus(accepted.job_id, controller.signal);
                setStatus(value);
                if (value.status === "succeeded")
                    return JSON.parse(
                        await (
                            await pdfFile(accepted.job_id, "helper.json", controller.signal)
                        ).text(),
                    ) as unknown;
                if (["failed", "cancelled", "expired"].includes(value.status))
                    throw new Error(value.error_detail ?? "Не удалось проверить фрагмент.");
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
            throw new DOMException("Отменено", "AbortError");
        } finally {
            if (request.current === controller) {
                request.current = null;
                helperJob.current = null;
                setBusy(false);
            }
        }
    }

    async function cancel() {
        const identifier = active?.id ?? helperJob.current;
        if (!identifier) {
            request.current?.abort();
            return;
        }
        try {
            await cancelPdf(identifier);
            request.current?.abort();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось отменить обработку.");
        }
    }

    return {
        reviewId,
        review,
        active,
        status,
        output,
        target,
        protection,
        visible,
        busy,
        error,
        start,
        submit,
        helper,
        cancel,
        openById,
        setDestination: (value: "docx" | "xlsx") => {
            setTarget(value);
            setOutput(null);
        },
        forget: (id?: string) => {
            if (id && ![reviewId, active?.id, output?.id].includes(id)) return;
            request.current?.abort();
            setReviewId(null);
            setReview(null);
            setActive(null);
            setOutput(null);
            setVisible(false);
        },
        open: () => setVisible(true),
        close: () => setVisible(false),
    };
}
