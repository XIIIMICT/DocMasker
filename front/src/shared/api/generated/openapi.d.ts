// GENERATED FILE — do not edit.
// Source: live app.openapi() exported by back/src/openapi_export.py
// Regenerate with: bun run --cwd front gen:openapi
/* eslint-disable */
/* tslint:disable */
// @ts-nocheck
/*
 * ---------------------------------------------------------------
 * ## THIS FILE WAS GENERATED VIA SWAGGER-TYPESCRIPT-API        ##
 * ##                                                           ##
 * ## AUTHOR: acacode                                           ##
 * ## SOURCE: https://github.com/acacode/swagger-typescript-api ##
 * ---------------------------------------------------------------
 */

/** Accepted */
export interface Accepted {
    /** Job Id */
    job_id: string;
    /** Status Url */
    status_url: string;
}

/**
 * ApiErrorResponse
 * The one error envelope documented in OpenAPI; never carries submitted data.
 */
export interface ApiErrorResponse {
    /**
     * Code
     * Stable machine-readable error code.
     */
    code: string;
    /**
     * Detail
     * Russian user-facing detail; no PII, keys or local paths.
     */
    detail: string;
    /**
     * Request Id
     * Opaque id, identical to the X-Request-ID header.
     */
    request_id: string;
}

/** BatchAccepted */
export interface BatchAccepted {
    /** Items */
    items: BatchItem[];
}

/** BatchItem */
export interface BatchItem {
    /** Detail */
    detail: string | null;
    /** Id */
    id: string | null;
    /** Index */
    index: number;
    /** Kind */
    kind: "docx" | "rtf" | "xlsx" | "xlsm" | null;
    /** Name */
    name: string;
    /** Status */
    status: "accepted" | "skipped" | "error";
}

/** Body_create_batch_api_office_batches_post */
export interface BodyCreateBatchApiOfficeBatchesPost {
    /**
     * File
     * @format binary
     */
    file: File;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Profile Snapshot */
    profile_snapshot: string;
}

/** Body_create_document_api_office_documents_post */
export interface BodyCreateDocumentApiOfficeDocumentsPost {
    /**
     * File
     * @format binary
     */
    file: File;
    /** Pdf Handoff */
    pdf_handoff?: string | null;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Profile Snapshot */
    profile_snapshot: string;
}

/** Body_create_review_api_pdf_reviews_post */
export interface BodyCreateReviewApiPdfReviewsPost {
    /**
     * File
     * @format binary
     */
    file: File;
    /**
     * Mode
     * @default "mask"
     */
    mode?: "mask" | "convert";
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Profile Snapshot */
    profile_snapshot?: string | null;
}

/** Body_mask_file_endpoint_api_mask_file_post */
export interface BodyMaskFileEndpointApiMaskFilePost {
    /**
     * File
     * DOCX file to mask
     * @format binary
     */
    file: File;
    /**
     * Profile Snapshot
     * JSON category snapshot validated for DOCX
     */
    profile_snapshot?: string | null;
}

/** Body_recover_api_office_recover_post */
export interface BodyRecoverApiOfficeRecoverPost {
    /**
     * File
     * @format binary
     */
    file: File;
    /**
     * Keys
     * @format binary
     */
    keys: File;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
}

/** Body_recover_pdf_api_pdf_recover_post */
export interface BodyRecoverPdfApiPdfRecoverPost {
    /**
     * File
     * @format binary
     */
    file: File;
    /**
     * Keys
     * @format binary
     */
    keys: File;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
}

/** Body_submit_job_api_jobs_post */
export interface BodySubmitJobApiJobsPost {
    /**
     * File
     * DOCX file to mask/restore
     */
    file?: File | null;
    /**
     * Filename
     * Original file name for the result archive
     */
    filename?: string | null;
    /**
     * Keys
     * Demasking keys YAML (unmask only)
     */
    keys?: string | null;
    /**
     * Kind
     * Job kind: mask_text | mask_file | unmask_text | unmask_file
     * @default "mask_text"
     */
    kind?: "mask_text" | "mask_file" | "unmask_text" | "unmask_file";
    /**
     * Profile Snapshot
     * JSON category snapshot for mask operations only
     */
    profile_snapshot?: string | null;
    /**
     * Text
     * Text to mask/restore
     */
    text?: string | null;
}

/** Body_unmask_file_endpoint_api_unmask_file_post */
export interface BodyUnmaskFileEndpointApiUnmaskFilePost {
    /**
     * File
     * Masked DOCX file to restore
     * @format binary
     */
    file: File;
    /**
     * Keys
     * Demasking keys as YAML
     */
    keys: string;
}

/** ClearResult */
export interface ClearResult {
    /** Deleted */
    deleted: number;
    /** Failed */
    failed: number;
    /** Pending */
    pending: number;
}

/** ConfirmRequest */
export interface ConfirmRequest {
    /**
     * Allow No Matches
     * @default false
     */
    allow_no_matches?: boolean;
    /**
     * Revision
     * @min 1
     */
    revision: number;
}

/** DecisionRequest */
export interface DecisionRequest {
    /**
     * Decisions
     * @maxItems 10000
     */
    decisions: Record<string, any>[];
    /**
     * Revision
     * @min 1
     */
    revision: number;
}

/** DraftRequest */
export interface DraftRequest {
    /** Draft */
    draft: Record<string, any>;
    /**
     * Revision
     * @min 0
     */
    revision: number;
}

/** DraftStatus */
export interface DraftStatus {
    /** Draft */
    draft: Record<string, any> | null;
    /** Revision */
    revision: number;
}

/**
 * HealthResponse
 * Liveness body; no dependency state is exposed.
 */
export interface HealthResponse {
    /** Status */
    status: "ok";
}

/**
 * JobAccepted
 * Response to a submitted job (202).
 */
export interface JobAccepted {
    /** Job Id */
    job_id: string;
    /**
     * Result Url
     * Download the result here once succeeded.
     */
    result_url: string;
    /** Status */
    status:
        | "staging"
        | "queued"
        | "running"
        | "cancelling"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "expired";
    /**
     * Status Url
     * Poll this URL for status/progress.
     */
    status_url: string;
}

/**
 * JobStatusResponse
 * Client-visible job state — never carries input values, keys or errors text.
 */
export interface JobStatusResponse {
    /** Attempt */
    attempt: number;
    /**
     * Cancel Requested
     * @default false
     */
    cancel_requested?: boolean;
    /** Created At */
    created_at?: number | null;
    /** Error Code */
    error_code?: string | null;
    /** Finished At */
    finished_at?: number | null;
    /** Job Id */
    job_id: string;
    /** Phase */
    phase:
        | "queued"
        | "validation"
        | "detection"
        | "rewrite"
        | "archive"
        | "completed"
        | "cancelled";
    /**
     * Progress
     * @min 0
     * @max 100
     */
    progress: number;
    /** Result Url */
    result_url?: string | null;
    /** Status */
    status:
        | "staging"
        | "queued"
        | "running"
        | "cancelling"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "expired";
}

/**
 * LabelInfo
 * One canonical label (id + Russian keys-section title).
 */
export interface LabelInfo {
    /** Id */
    id: string;
    /** Title */
    title: string;
}

/**
 * LabelsResponse
 * The single canonical label catalogue, in output order.
 */
export interface LabelsResponse {
    /** Labels */
    labels: LabelInfo[];
    /** Schema Version */
    schema_version: number;
}

/**
 * MaskRequest
 * Incoming text to mask.
 */
export interface MaskRequest {
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Validated category selection for text or TXT. */
    profile_snapshot?: ProfileSnapshot | null;
    /**
     * Text
     * Source text to mask sensitive information in.
     * @minLength 1
     */
    text: string;
}

/**
 * MaskResponse
 * The masked text, aggregate statistics and the demasking keys (YAML).
 *
 * Raw entity spans (original values + offsets) are deliberately not part of
 * the response: the UI only needs aggregates, so original PII values are not
 * duplicated over the wire (the keys file already carries the originals).
 */
export interface MaskResponse {
    /**
     * Keys
     * Demasking keys as YAML (empty when nothing was masked).
     */
    keys: string;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Explicit selection for this analysis, including after a job is resumed. */
    profile_snapshot?: ProfileSnapshot | null;
    /** Aggregate counts per label — the client never receives raw entity values. */
    stats: MaskStats;
    /** Text */
    text: string;
}

/**
 * MaskStats
 * Aggregate counts per label — the client never receives raw entity values.
 */
export interface MaskStats {
    /**
     * Occurrences By Label
     * Masked occurrence count per label.
     */
    occurrences_by_label: Record<string, number>;
    /**
     * Total
     * Total masked occurrences across all labels.
     */
    total: number;
    /**
     * Unique By Label
     * Distinct masked values per label.
     */
    unique_by_label: Record<string, number>;
}

/**
 * NotReadyResponse
 * Readiness body on dependency failure; never a DSN or DB message.
 */
export interface NotReadyResponse {
    /**
     * Reason
     * Safe Russian reason; no DSN, path or exception text.
     */
    reason: string;
    /** Status */
    status: "not_ready";
}

/** PdfAction */
export interface PdfAction {
    /** Action */
    action:
        | "mask_export"
        | "mask_rotate"
        | "convert_docx"
        | "convert_xlsx"
        | "convert_rotate"
        | "convert_spelling"
        | "convert_reocr";
    /** Draft Revision */
    draft_revision?: number | null;
    /** Request */
    request?: Record<string, any>;
    /**
     * Reversible
     * @default false
     */
    reversible?: boolean;
}

/** PdfStatus */
export interface PdfStatus {
    /** Error Code */
    error_code: string | null;
    /** Error Detail */
    error_detail: string | null;
    /** Job Id */
    job_id: string;
    /** Kind */
    kind: string;
    /** Phase */
    phase: string;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Progress */
    progress: number;
    /** Review */
    review?: Record<string, any> | null;
    /** Status */
    status: string;
}

/** ProfileSnapshot */
export interface ProfileSnapshot {
    /**
     * Attribute Ids
     * @maxItems 32
     * @minItems 1
     */
    attribute_ids: string[];
    /**
     * Engine Version
     * @maxLength 128
     */
    engine_version: string;
    /** Format */
    format: "text" | "docx" | "xlsx" | "pdf";
    /**
     * Profile Id
     * @pattern ^(ai|external|public|custom-[0-9a-f-]{36})$
     */
    profile_id: string;
    /**
     * Profile Version
     * @min 1
     */
    profile_version: number;
    /** Registry Version */
    registry_version: number;
    /** Schema Version */
    schema_version: number;
    /**
     * Snapshot Id
     * @pattern ^[a-f0-9]{64}$
     */
    snapshot_id: string;
}

/** QueueItem */
export interface QueueItem {
    /** Category */
    category: string;
    /**
     * Created At
     * @format date-time
     */
    created_at: string;
    /** Error Detail */
    error_detail: string | null;
    /** Expires At */
    expires_at: string | null;
    /** Has Result */
    has_result: boolean;
    /** Id */
    id: string;
    /** Kind */
    kind: string;
    /** Name */
    name: string | null;
    /** Phase */
    phase: string | null;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /** Progress */
    progress: number;
    /** Retryable */
    retryable: boolean;
    /** State */
    state: string;
    /** Type */
    type: "office" | "job" | "pdf";
}

/** QueuePage */
export interface QueuePage {
    /** Counts */
    counts: Record<string, number>;
    /** Items */
    items: QueueItem[];
    /** Next Cursor */
    next_cursor: string | null;
}

/**
 * ReadyResponse
 * Readiness body when PostgreSQL is reachable.
 */
export interface ReadyResponse {
    /**
     * Labels
     * Number of canonical labels in the loaded config.
     */
    labels: number;
    /** Status */
    status: "ready";
}

/** RestoreAccepted */
export interface RestoreAccepted {
    /** Job Id */
    job_id: string;
    /** Status Url */
    status_url: string;
}

/** ReviewState */
export interface ReviewState {
    /** Decisions */
    decisions: Record<string, any>[];
    /** Error Code */
    error_code: string | null;
    /** Error Detail */
    error_detail: string | null;
    /** Expires At */
    expires_at: string | null;
    /** Id */
    id: string;
    /** Kind */
    kind: "docx" | "rtf" | "xlsx" | "xlsm";
    /** Processing */
    processing: Record<string, any> | null;
    /** Processing Profile */
    processing_profile: "basic" | "enhanced" | "strict";
    /** Profile Snapshot */
    profile_snapshot: Record<string, any>;
    /** Review */
    review: Record<string, any> | null;
    /** Revision */
    revision: number;
    /** State */
    state: string;
}

/**
 * SnapshotRequest
 * No document values, profile names or free-text descriptions enter session snapshots.
 */
export interface SnapshotRequest {
    /**
     * Attribute Ids
     * @maxItems 32
     * @minItems 1
     */
    attribute_ids: string[];
    /** Format */
    format: "text" | "docx" | "xlsx" | "pdf";
    /**
     * Profile Id
     * @pattern ^(ai|external|public|custom-[0-9a-f-]{36})$
     */
    profile_id: string;
    /**
     * Profile Version
     * @min 1
     */
    profile_version: number;
    /** Registry Version */
    registry_version: number;
}

/** ThemeUpdateRequest */
export interface ThemeUpdateRequest {
    /** Theme */
    theme: "system" | "light" | "dark";
}

/**
 * UnmaskRequest
 * A masked text plus the keys that restore it.
 */
export interface UnmaskRequest {
    /**
     * Keys
     * Demasking keys as YAML.
     * @minLength 1
     */
    keys: string;
    /**
     * Processing Profile
     * @default "basic"
     */
    processing_profile?: "basic" | "enhanced" | "strict";
    /**
     * Text
     * Masked text to restore.
     * @minLength 1
     */
    text: string;
}

/**
 * UnmaskResponse
 * The restored text.
 */
export interface UnmaskResponse {
    /** Text */
    text: string;
}

/** UserProfileResponse */
export interface UserProfileResponse {
    /** Theme */
    theme: "system" | "light" | "dark";
}
