import JSZip from "jszip";

import type { DocxReviewProposal } from "@/features/masking/types";
import { waitForJob, type JobAccepted, type JobStatus } from "@/shared/api/jobs";

export type ReviewCandidate = Omit<DocxReviewProposal, "decision" | "editing">;

export interface ReviewTextSelection {
    text: string;
    containerText: string;
    start: number;
    end: number;
    x: number;
    y: number;
}

async function errorDetail(response: Response): Promise<string> {
    const body = (await response.json().catch(() => null)) as { detail?: string } | null;
    return body?.detail ?? `Ошибка сервера (${response.status}).`;
}

export async function fetchReviewCandidates(
    file: File,
    includeAmounts: boolean,
    onProgress?: (status: JobStatus) => void,
): Promise<ReviewCandidate[]> {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("include_amounts", String(includeAmounts));
    const response = await fetch("/api/review-docx", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    const payload = (await response.json()) as ReviewCandidate[] | JobAccepted;
    if (Array.isArray(payload)) return payload;
    const result = await waitForJob(payload, undefined, onProgress);
    return result.json<ReviewCandidate[]>();
}

export async function applyReviewDecisions(
    file: File,
    proposals: DocxReviewProposal[],
): Promise<Blob> {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append(
        "decisions",
        JSON.stringify(
            proposals.map(({ id, part, container_index, label, text, start, end, decision }) => ({
                id,
                part,
                container_index,
                label,
                text,
                start,
                end,
                accepted: decision === "accepted",
            })),
        ),
    );
    const response = await fetch("/api/apply-review", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    if (response.headers.get("content-type")?.includes("application/json")) {
        const accepted = (await response.json()) as JobAccepted;
        const result = await waitForJob(accepted);
        const zip = new JSZip();
        for (const [name, blob] of result.entries) zip.file(name, blob);
        return zip.generateAsync({ type: "blob" });
    }
    return response.blob();
}

export async function locateManualReviewSelection(
    file: File,
    selection: ReviewTextSelection,
    label: string,
): Promise<ReviewCandidate> {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("container_text", selection.containerText);
    form.append("text", selection.text);
    form.append("start", String(selection.start));
    form.append("end", String(selection.end));
    form.append("label", label);
    const response = await fetch("/api/review-selection", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    return (await response.json()) as ReviewCandidate;
}

export async function searchReviewText(
    file: File,
    text: string,
    label: string,
): Promise<ReviewCandidate[]> {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("text", text);
    form.append("label", label);
    const response = await fetch("/api/review-search", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    return (await response.json()) as ReviewCandidate[];
}
