import type { ProfileSnapshot, ProfileChoice } from "@/features/masking-profiles/model";
import type {
    CorrectionSelection,
    CorrectionSnapshot,
    MaskedEntity,
} from "@/features/masking/corrections";
/**
 * State and value types for the masking/demasking workflows.
 *
 * Both modes keep independent drafts (`Record<AppMode, ModeState>`), so
 * switching flows never discards either. Extracted from `masker-page.tsx`
 * during the stage-5 frontend decomposition.
 */
import type { JobAccepted } from "@/shared/api/jobs";
import type { ReviewAnalysis } from "@/shared/api/review-types";
import type { MaskStats } from "@/shared/mask-stats";
import type { AppMode } from "@/shared/ui/brand";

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

export interface DocxReviewProposal {
    id: string;
    part: string;
    category: string;
    container_index: number;
    paragraph_index: number | null;
    container_text: string;
    node_ranges: Array<{ node_index: number; start: number; end: number }>;
    label: string;
    text: string;
    start: number;
    end: number;
    mask_ranges?: Array<{ start: number; end: number }>;
    money_reason?: string | null;
    money_role?: string | null;
    money_status?: string | null;
    money_canonical?: string | null;
    money_currency?: string | null;
    money_warning?: string | null;
    checksum_valid?: boolean | null;
    context_found?: boolean | null;
    detail_kind?: string | null;
    dictionary_match?: boolean;
    decision: "pending" | "accepted" | "rejected";
    editing: boolean;
    /** Local review metadata; never included in backend requests. */
    origin?: "automatic" | "manual";
    manuallyCorrected?: boolean;
}

export interface DocxReviewState {
    loaded: boolean;
    proposals: DocxReviewProposal[];
    selectedId: string | null;
    filter: string;
    selectedTypes?: string[];
    profileSnapshot?: ProfileSnapshot;
    profileChoice?: ProfileChoice;
    profileDraft?: ProfileChoice;
    analysis?: ReviewAnalysis;
}

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const TEXT_MIME = "text/plain";
export const XLSM_REVIEW_IMPORT = process.env.NEXT_PUBLIC_XLSM_REVIEW_IMPORT === "true";
export const XLSM_IMPORT = process.env.NEXT_PUBLIC_XLSM_IMPORT === "true";
export const RTF_IMPORT = process.env.NEXT_PUBLIC_RTF_IMPORT === "true";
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
    docxReview: DocxReviewState | null;
    textBaseName: string | null;
    textReviewDecisions: Record<string, boolean>;
    textReviewConfirmed: boolean;
    // Masking result.
    result: string;
    keys: string;
    stats: MaskStats | null;
    maskedFile: MaskedFileResult | null;
    resultTab: string;
    // Client-only manual correction in text mode. `corrections` is null for
    // file results and whenever the backend result cannot be aligned with the
    // original input; `correctionBaseline` keeps the unedited result so reset
    // does not have to call the backend again.
    corrections: MaskedEntity[] | null;
    correctionBaseline: CorrectionSnapshot | null;
    selectedEntityId: string | null;
    selection: CorrectionSelection | null;
    // Demasking input and result.
    demaskKeys: string;
    recoveryKeysFile: File | null;
    recoveryArchive: File | null;
    recoveryBatch: import("./recovery-upload").RecoveryBatch | null;
    batchProgress: import("./batch-recovery-progress").BatchRecoveryState | null;
    jobStatus: import("@/shared/api/jobs-types").JobStatus | null;
    recoveryFormat: "office" | "pdf" | "text" | null;
    selectingFiles: boolean;
    inputTab: string;
    restored: string;
    restoredFile: DocxResult | null;
    // Keys the backend reported as unused after a file demasking (a `.docx`
    // text is only known server-side). `null` → derive live from the input.
    demaskUnused: string[] | null;
    // Shared UI state.
    busy: boolean;
    dragging: boolean;
    error: string | null;
    // The 202 body of the job currently being polled (for Cancel / resume).
    activeJob: JobAccepted | null;
}

export function emptyModeState(): ModeState {
    return {
        input: "",
        selectedFile: null,
        docxReview: null,
        textBaseName: null,
        textReviewDecisions: {},
        textReviewConfirmed: false,
        result: "",
        keys: "",
        stats: null,
        maskedFile: null,
        resultTab: "result",
        corrections: null,
        correctionBaseline: null,
        selectedEntityId: null,
        selection: null,
        demaskKeys: "",
        recoveryKeysFile: null,
        recoveryArchive: null,
        recoveryBatch: null,
        batchProgress: null,
        jobStatus: null,
        recoveryFormat: null,
        selectingFiles: false,
        inputTab: "data",
        restored: "",
        restoredFile: null,
        demaskUnused: null,
        busy: false,
        dragging: false,
        error: null,
        activeJob: null,
    };
}

export type FileKind = "docx" | "xlsx" | "txt";

export type OfficeImports = Readonly<{ rtf: boolean; xlsm: boolean }>;
export const LEGACY_OFFICE_IMPORTS: OfficeImports = {
    rtf: RTF_IMPORT,
    xlsm: XLSM_REVIEW_IMPORT || XLSM_IMPORT,
};

export function fileKind(file: File, imports = LEGACY_OFFICE_IMPORTS): FileKind | null {
    const name = file.name.toLowerCase();
    if (name.endsWith(".xlsm")) return imports.xlsm ? "xlsx" : null;
    if (name.endsWith(".rtf")) return imports.rtf ? "docx" : null;
    if (name.endsWith(".docx") || file.type === DOCX_MIME) return "docx";
    if (name.endsWith(".xlsx") || file.type === XLSX_MIME) return "xlsx";
    if (name.endsWith(".txt") || file.type === TEXT_MIME) return "txt";
    return null;
}

/** Per-mode state container used by the workflow hook. */
export type StateByMode = Record<AppMode, ModeState>;

export function emptyStateByMode(): StateByMode {
    return { mask: emptyModeState(), unmask: emptyModeState() };
}
