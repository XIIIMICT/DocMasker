/**
 * State and value types for the masking/demasking workflows.
 *
 * Both modes keep independent drafts (`Record<AppMode, ModeState>`), so
 * switching flows never discards either. Extracted from `masker-page.tsx`
 * during the stage-5 frontend decomposition.
 */

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import type { ProtectionProfile } from "@/features/protection/profile";
import type { JobAccepted, JobStatus } from "@/shared/api/jobs";
import type { MaskStats } from "@/shared/mask-stats";
import type { AppMode } from "@/shared/ui/brand";

import type { FileInfo } from "./document-formats";
import type { TextReview } from "./text-review";

/** The two downloadable artifacts of a masking run. */
export interface MaskedFileResult {
    result: Blob;
    resultName: string;
    keys: Blob;
    keysName: string;
}

/** A downloadable document produced by a run (masked or restored). */
export interface DocxResult {
    blob: Blob;
    name: string;
}

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const TEXT_MIME = "text/plain";
/** localStorage key for the last active mode (persisted across reloads). */
export const MODE_STORAGE_KEY = "docmasker.mode";

/**
 * All editable/renderable state of one mode. Keeping every field under its mode
 * is what lets the user switch flows without losing either draft, while the two
 * drafts stay independent.
 */
export interface ModeState {
    input: string;
    selectedFile: File | null;
    recoveryArchive: File | null;
    textBaseName: string | null;
    textFile: FileInfo | null;
    keysFile: FileInfo | null;
    reviewDraft: TextReview | null;
    // Masking result.
    result: string;
    keys: string;
    stats: MaskStats | null;
    textReview: TextReview | null;
    resumedProfile: ProfileSnapshot | null;
    resultProtection: ProtectionProfile;
    maskedFile: MaskedFileResult | null;
    resultTab: string;
    // Demasking input and result.
    demaskKeys: string;
    inputTab: string;
    restored: string;
    restoredFile: DocxResult | null;
    restoredFileStale: boolean;
    // Keys the backend reported as unused after a file demasking (a `.docx`
    // text is only known server-side). `null` → derive live from the input.
    demaskUnused: string[] | null;
    // Placeholder occurrences counted from the masked DOCX input; lets the
    // demasking tooltip show "с повторами" just like the masking tooltip.
    demaskOccurrences: Record<string, number> | null;
    // Shared UI state.
    busy: boolean;
    dragging: boolean;
    error: string | null;
    // The 202 body of the job currently being polled (for Cancel / resume).
    activeJob: JobAccepted | null;
    jobProgress: Pick<JobStatus, "phase" | "progress"> | null;
}

export function emptyModeState(): ModeState {
    return {
        input: "",
        selectedFile: null,
        recoveryArchive: null,
        textBaseName: null,
        textFile: null,
        keysFile: null,
        reviewDraft: null,
        result: "",
        keys: "",
        stats: null,
        textReview: null,
        resumedProfile: null,
        resultProtection: "basic",
        maskedFile: null,
        resultTab: "result",
        demaskKeys: "",
        inputTab: "data",
        restored: "",
        restoredFile: null,
        restoredFileStale: false,
        demaskUnused: null,
        demaskOccurrences: null,
        busy: false,
        dragging: false,
        error: null,
        activeJob: null,
        jobProgress: null,
    };
}

export type FileKind = "docx" | "txt";

export function fileKind(file: File): FileKind | null {
    const name = file.name.toLowerCase();
    if (name.endsWith(".docx")) return "docx";
    if (name.endsWith(".txt")) return "txt";
    if (!name.includes(".")) {
        if (file.type === DOCX_MIME) return "docx";
        if (file.type === TEXT_MIME) return "txt";
    }
    return null;
}

/** Per-mode state container used by the workflow hook. */
export type StateByMode = Record<AppMode, ModeState>;

export function emptyStateByMode(): StateByMode {
    return { mask: emptyModeState(), unmask: emptyModeState() };
}
