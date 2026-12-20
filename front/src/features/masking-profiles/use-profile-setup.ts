"use client";

import { useEffect, useRef, useState } from "react";

import { loadProfileCatalogue, validateProfileChoice } from "./api";
import {
    browserStore,
    choiceFromSnapshot,
    type Profile,
    type ProfileSnapshot,
    profilesEnabled,
    type DocumentFormat,
    type ProfileCatalogue,
    type ProfileChoice,
    type ValidatedChoice,
} from "./model";

type Loaded = { catalogue: ProfileCatalogue; profiles: Profile[]; initial: ProfileChoice };

/** A draft belongs to the editor. Only validated choices can replace the active selection. */
export function useProfileSetup(
    format: DocumentFormat,
    active: boolean,
    resumed: ProfileSnapshot | null,
) {
    const [editing, setEditing] = useState(false);
    const [applied, setApplied] = useState<ValidatedChoice | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const trigger = useRef<HTMLButtonElement>(null);
    const restoreFocus = useRef(false);
    const enabled = profilesEnabled && active;

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const { signal } = controller;
        void loadProfileCatalogue(format, signal)
            .then((catalogue) => {
                if (signal.aborted) return;
                const saved = browserStore(catalogue.storage_scope);
                const profiles = [...catalogue.profiles, ...saved.profiles];
                const profile =
                    profiles.find((item) => item.id === saved.lastProfileId) ??
                    catalogue.profiles[0]!;
                setLoaded({
                    catalogue,
                    profiles,
                    initial: { profile, attributes: [...profile.attribute_ids] },
                });
                setError("");
            })
            .catch((cause) => {
                if (signal.aborted) return;
                setLoaded(null);
                setError(
                    cause instanceof Error && !(cause instanceof TypeError)
                        ? cause.message
                        : "Не удалось загрузить профили маскировки.",
                );
            });
        return () => controller.abort();
    }, [enabled, format, attempt]);

    const current = loaded?.catalogue.format === format ? loaded : null;
    const choice = current
        ? (applied ?? (resumed ? choiceFromSnapshot(resumed, current.profiles) : current.initial))
        : null;
    const open = enabled && editing && !!current;
    useEffect(() => {
        if (open || !restoreFocus.current) return;
        restoreFocus.current = false;
        trigger.current?.focus();
    }, [open]);

    function close() {
        restoreFocus.current = true;
        setEditing(false);
    }
    function apply(validated: ValidatedChoice) {
        setApplied(validated);
        close();
    }
    function configure() {
        if (error) {
            setError("");
            setAttempt((value) => value + 1);
        } else if (current) setEditing(true);
    }
    async function resolveSnapshot() {
        if (!current || !choice) throw new Error("Выберите профиль маскировки.");
        const { catalogue } = current;
        if (
            choice.snapshot?.format === format &&
            choice.snapshot.registry_version === catalogue.registry_version
        )
            return choice.snapshot;
        // Switching between TXT and Word keeps the categories, never the other format's snapshot.
        const validated = await validateProfileChoice(choice, format, catalogue.registry_version);
        setApplied(validated);
        return validated.snapshot;
    }
    return {
        enabled,
        open,
        trigger,
        configure,
        close,
        apply,
        error,
        choice,
        catalogue: current?.catalogue,
        resolveSnapshot,
    };
}
