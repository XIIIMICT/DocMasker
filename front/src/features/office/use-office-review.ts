"use client";

import { useEffect, useRef, useState } from "react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import type { ProtectionProfile } from "@/features/protection/profile";

import {
    confirmOffice,
    deleteOffice,
    getOffice,
    saveOffice,
    uploadOffice,
    type Decision,
    type OfficeDocument,
} from "./api";

const STORAGE_KEY = "docmasker.officeReview";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function remember(id: string | null) {
    try {
        if (id) sessionStorage.setItem(STORAGE_KEY, id);
        else sessionStorage.removeItem(STORAGE_KEY);
    } catch {
        /* The in-memory review still works in private mode. */
    }
}

export function useOfficeReview() {
    const [document, setDocument] = useState<OfficeDocument | null>(null);
    const [visible, setVisible] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [pollError, setPollError] = useState("");
    const upload = useRef<AbortController | null>(null);
    const currentId = useRef<string | null>(null);
    const mutation = useRef(0);

    useEffect(() => {
        let id: string | null = null;
        try {
            id = sessionStorage.getItem(STORAGE_KEY);
        } catch {
            /* no storage */
        }
        if (!id || !UUID.test(id)) return;
        const controller = new AbortController();
        currentId.current = id;
        void getOffice(id, controller.signal)
            .then((value) => {
                if (controller.signal.aborted || currentId.current !== id) return;
                setDocument(value);
                setVisible(true);
            })
            .catch(() => {
                if (!controller.signal.aborted && currentId.current === id) remember(null);
            });
        return () => controller.abort();
    }, []);

    useEffect(() => {
        if (!document || !["queued", "processing", "read"].includes(document.state)) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            const startedAt = mutation.current;
            try {
                const value = await getOffice(document.id, controller.signal);
                if (controller.signal.aborted || currentId.current !== document.id) return;
                if (startedAt !== mutation.current) {
                    timer = setTimeout(poll, 700);
                    return;
                }
                setPollError("");
                // A save/confirm response carries a newer revision; a poll that
                // started before it must never roll that state back.
                setDocument((current) =>
                    current && value.revision < current.revision ? current : value,
                );
                if (["queued", "processing", "read"].includes(value.state))
                    timer = setTimeout(poll, 700);
            } catch (cause) {
                if (!controller.signal.aborted && currentId.current === document.id) {
                    if (startedAt === mutation.current) {
                        setPollError(
                            cause instanceof Error
                                ? cause.message
                                : "Не удалось обновить состояние документа.",
                        );
                    }
                    timer = setTimeout(poll, 1500);
                }
            }
        };
        timer = setTimeout(poll, 400);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [document?.id, document?.state]);

    async function start(
        file: File,
        profile: ProfileSnapshot,
        protection: ProtectionProfile = "basic",
        handoff?: unknown,
    ) {
        if (busy) return;
        mutation.current += 1;
        setBusy(true);
        setError("");
        setPollError("");
        const controller = new AbortController();
        upload.current = controller;
        try {
            const value = await uploadOffice(file, profile, controller.signal, protection, handoff);
            if (controller.signal.aborted) {
                void deleteOffice(value.id).catch(() => {});
                return;
            }
            currentId.current = value.id;
            remember(value.id);
            setDocument(value);
            setVisible(true);
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось загрузить документ.");
        } finally {
            if (upload.current === controller) upload.current = null;
            setBusy(false);
        }
    }

    async function openById(id: string) {
        if (busy || !UUID.test(id)) return false;
        mutation.current += 1;
        const previous = currentId.current;
        currentId.current = id;
        setBusy(true);
        setError("");
        setPollError("");
        try {
            const value = await getOffice(id);
            if (currentId.current !== id) return false;
            setDocument(value);
            setVisible(true);
            remember(id);
            return true;
        } catch (cause) {
            if (currentId.current === id) currentId.current = previous;
            setError(cause instanceof Error ? cause.message : "Не удалось открыть документ.");
            return false;
        } finally {
            setBusy(false);
        }
    }

    function forget(id: string) {
        if (currentId.current !== id) return;
        mutation.current += 1;
        currentId.current = null;
        setDocument(null);
        setVisible(false);
        setError("");
        setPollError("");
        remember(null);
    }

    async function save(decisions: Decision[]) {
        if (!document || busy) return;
        mutation.current += 1;
        setBusy(true);
        setError("");
        try {
            const value = await saveOffice(document.id, document.revision, decisions);
            if (currentId.current === document.id) setDocument(value);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось сохранить решения.");
        } finally {
            setBusy(false);
        }
    }

    async function confirm(allowNoMatches: boolean) {
        if (!document || busy) return;
        if (
            document.processing_profile === "strict" &&
            !window.confirm(
                "Для подготовки документа будет использован одноразовый обработчик. Продолжить?",
            )
        )
            return;
        mutation.current += 1;
        setBusy(true);
        setError("");
        try {
            const value = await confirmOffice(document.id, document.revision, allowNoMatches);
            if (currentId.current === document.id) setDocument(value);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось подтвердить документ.");
        } finally {
            setBusy(false);
        }
    }

    async function cancel() {
        mutation.current += 1;
        upload.current?.abort();
        const id = currentId.current;
        setError("");
        if (id) {
            setBusy(true);
            try {
                await deleteOffice(id);
            } catch (cause) {
                setError(cause instanceof Error ? cause.message : "Не удалось удалить проверку.");
                return;
            } finally {
                setBusy(false);
            }
        }
        if (currentId.current === id) {
            currentId.current = null;
            setDocument(null);
            setVisible(false);
            setPollError("");
            remember(null);
        }
    }

    return {
        document,
        visible,
        busy,
        error: error || pollError,
        start,
        save,
        confirm,
        cancel,
        openById,
        forget,
        open: () => setVisible(true),
        close: () => setVisible(false),
    };
}
