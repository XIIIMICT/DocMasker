import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import { readErrorDetail } from "@/features/masking/mask-requests";
import type { ProtectionProfile } from "@/features/protection/profile";

export type PdfTarget = "pdf" | "docx" | "xlsx";
export type PdfAction =
    | "mask_export"
    | "mask_rotate"
    | "convert_docx"
    | "convert_xlsx"
    | "convert_rotate"
    | "convert_spelling"
    | "convert_reocr";
export type PdfStatus = {
    job_id: string;
    kind: string;
    status:
        | "staging"
        | "queued"
        | "running"
        | "cancelling"
        | "succeeded"
        | "failed"
        | "cancelled"
        | "expired";
    phase: string;
    progress: number;
    error_code: string | null;
    error_detail: string | null;
    review: PdfReview | null;
    processing_profile: ProtectionProfile;
};
export type PdfCandidate = {
    id: string;
    page: number;
    label: string;
    label_title: string;
    text: string;
    raster_sha256: string;
    regions: number[][];
    decision?: "pending" | "accepted" | "rejected";
    review_kind?: "manual";
    merged_into?: string;
};
type Source = { source_box?: number[]; placement_status?: string };
export type PdfBlock =
    | (Source & { kind: "paragraph"; text: string })
    | (Source & {
          kind: "table";
          rows: string[][];
          merges?: number[][];
          source_cells?: { row: number; column: number; box: number[] }[];
      });
export type PdfPage = {
    page: number;
    width: number;
    height: number;
    raster_sha256: string;
    ocr_status?: string;
    status?: string;
    warnings?: string[];
    manual_review_required?: boolean;
    candidates?: PdfCandidate[];
    blocks?: PdfBlock[];
};
export type PdfReview = {
    analysis_id: string;
    source_sha256: string;
    runtime_digest: string;
    selected_types?: string[];
    pages: PdfPage[];
    profile_snapshot?: ProfileSnapshot;
};
export type PdfDraft = {
    analysis_id: string;
    source_sha256: string;
    checked: Record<number, boolean>;
    decisions: PdfCandidate[];
    pages: { page: number; raster_sha256: string; blocks: PdfBlock[] }[];
    reversible: boolean;
};
type Accepted = { job_id: string; status_url: string };

async function checked(response: Response) {
    if (!response.ok) throw new Error(await readErrorDetail(response));
    return response;
}

export async function pdfFeatures(signal: AbortSignal) {
    return (await (
        await checked(await fetch("/api/pdf/features", { cache: "no-store", signal }))
    ).json()) as { mask: boolean; convert: boolean } & Record<ProtectionProfile, boolean>;
}

export async function startPdf(
    file: File,
    target: PdfTarget,
    profile: ProfileSnapshot | null,
    signal: AbortSignal,
    protection: ProtectionProfile = "basic",
) {
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("mode", target === "pdf" ? "mask" : "convert");
    body.append("processing_profile", protection);
    if (profile) body.append("profile_snapshot", JSON.stringify(profile));
    return (await (
        await checked(await fetch("/api/pdf/reviews", { method: "POST", body, signal }))
    ).json()) as Accepted;
}

export async function pdfStatus(id: string, signal?: AbortSignal) {
    return (await (
        await checked(
            await fetch(`/api/pdf/jobs/${id}`, { cache: "no-store", signal: signal ?? null }),
        )
    ).json()) as PdfStatus;
}

export async function pdfAction(
    id: string,
    action: PdfAction,
    request: object,
    reversible: boolean,
    signal: AbortSignal,
    draftRevision?: number,
) {
    return (await (
        await checked(
            await fetch(`/api/pdf/jobs/${id}/actions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action,
                    request,
                    reversible,
                    ...(draftRevision === undefined ? {} : { draft_revision: draftRevision }),
                }),
                signal,
            }),
        )
    ).json()) as Accepted;
}

export async function getPdfDraft(id: string, signal?: AbortSignal) {
    return (await (
        await checked(
            await fetch(`/api/pdf/jobs/${id}/draft`, { cache: "no-store", signal: signal ?? null }),
        )
    ).json()) as { revision: number; draft: PdfDraft | null };
}

export async function savePdfDraft(id: string, revision: number, draft: PdfDraft) {
    return (await (
        await checked(
            await fetch(`/api/pdf/jobs/${id}/draft`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ revision, draft }),
            }),
        )
    ).json()) as { revision: number; draft: PdfDraft };
}

export async function pdfFile(id: string, name: string, signal?: AbortSignal) {
    return (
        await checked(
            await fetch(`/api/pdf/jobs/${id}/files/${name}`, {
                cache: "no-store",
                signal: signal ?? null,
            }),
        )
    ).blob();
}

export async function cancelPdf(id: string) {
    const response = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
    if (!response.ok && response.status !== 404) throw new Error(await readErrorDetail(response));
}

export async function startPdfRecovery(
    file: File,
    keys: string,
    signal: AbortSignal,
    protection: ProtectionProfile = "basic",
) {
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("keys", new Blob([keys], { type: "application/yaml" }), "keys.yaml");
    body.append("processing_profile", protection);
    return (await (
        await checked(await fetch("/api/pdf/recover", { method: "POST", body, signal }))
    ).json()) as Accepted;
}

export function isPdfPixelKeys(value: string) {
    if (!value.trimStart().startsWith("{")) return false;
    try {
        const data: unknown = JSON.parse(value);
        return (
            !!data &&
            typeof data === "object" &&
            "format" in data &&
            data.format === "docmasker-pdf-pixel-patches"
        );
    } catch {
        return false;
    }
}
