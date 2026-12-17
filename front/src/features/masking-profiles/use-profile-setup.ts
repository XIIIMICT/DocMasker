"use client";
import { useState } from "react";

import { profilesEnabled, type ProfileChoice } from "./model";

/** Draft preferences and the immutable applied snapshot have separate lifetimes. */
export function useProfileSetup(
    initial?: ProfileChoice,
    hasReview = false,
    appliedChoice?: ProfileChoice,
) {
    const [open, setOpen] = useState(profilesEnabled && !hasReview);
    const [draft, setDraft] = useState<ProfileChoice | null>(initial ?? null);
    const [applied, setApplied] = useState<ProfileChoice | null>(
        hasReview ? (appliedChoice ?? initial ?? null) : null,
    );
    function apply(choice: ProfileChoice) {
        setDraft(choice);
        setApplied(choice);
        setOpen(false);
    }
    return { open, setOpen, draft, setDraft, applied, apply };
}
