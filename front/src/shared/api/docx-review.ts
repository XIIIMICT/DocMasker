import JSZip from "jszip";

import type { DocxReviewProposal } from "@/features/masking/types";
import { waitForJob, type JobAccepted, type JobStatus } from "@/shared/api/jobs";

import { appendReviewContext, type ReviewTypeContext, type ReviewAnalysis } from "./review-types";

export type ReviewCandidate = Omit<DocxReviewProposal, "decision" | "editing">;

export interface ReviewTextSelection {
    part?: string;
    containerIndex?: number;
    text: string;
    containerText: string;
    start: number;
    end: number;
    x: number;
    y: number;
}

export async function createReviewSession(file: File, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append("file", file, file.name);
    const response = await fetch("/api/review-session", { method: "POST", body: form, signal });
    if (!response.ok) throw new Error(await errorDetail(response));
    const payload = (await response.json()) as { session_id: string };
    return payload.session_id;
}

async function errorDetail(response: Response): Promise<string> {
    if (response.status === 413) {
        return "Запрос превышает лимит сервера (413). Попробуйте уменьшить документ или обратитесь к администратору.";
    }
    const body = (await response.json().catch(() => null)) as { detail?: string } | null;
    return body?.detail ?? `Ошибка сервера (${response.status}).`;
}

export async function fetchReviewCandidates(
    file: File,
    includeAmounts: boolean,
    onProgress?: (status: JobStatus) => void,
    sessionId?: string,
    context?: ReviewTypeContext,
    signal?: AbortSignal,
): Promise<{ proposals: ReviewCandidate[]; analysis?: ReviewAnalysis }> {
    const form = new FormData();
    if (sessionId) {
        form.append("session_id", sessionId);
        form.append("filename", file.name);
    } else {
        form.append("file", file, file.name);
    }
    form.append("include_amounts", String(includeAmounts));
    appendReviewContext(form, context);
    const response = await fetch("/api/review-docx", { method: "POST", body: form, signal });
    if (!response.ok) throw new Error(await errorDetail(response));
    const payload = await response.json();
    if (Array.isArray(payload)) return { proposals: payload };
    if (payload.analysis) return payload;
    const result = await waitForJob(payload as JobAccepted, signal, onProgress);
    const reviewed = await result.json<
        ReviewCandidate[] | { proposals: ReviewCandidate[]; analysis: ReviewAnalysis }
    >();
    return Array.isArray(reviewed) ? { proposals: reviewed } : reviewed;
}

export async function applyReviewDecisions(
    file: File,
    proposals: DocxReviewProposal[],
    sessionId?: string,
    context?: ReviewTypeContext,
    signal?: AbortSignal,
): Promise<Blob> {
    const form = new FormData();
    appendReviewContext(form, context);
    if (sessionId) {
        form.append("session_id", sessionId);
        form.append("filename", file.name);
    } else {
        form.append("file", file, file.name);
    }
    form.append(
        "decisions",
        JSON.stringify(
            proposals.map(
                ({
                    id,
                    part,
                    container_index,
                    label,
                    text,
                    start,
                    end,
                    decision,
                    mask_ranges,
                    origin,
                    manuallyCorrected,
                }) => ({
                    id,
                    part,
                    container_index,
                    label,
                    text,
                    start,
                    end,
                    accepted: decision === "accepted",
                    review_kind: origin === "manual" || manuallyCorrected ? "manual" : "automatic",
                    mask_ranges: origin === "manual" || manuallyCorrected ? [] : mask_ranges,
                }),
            ),
        ),
    );
    const response = await fetch("/api/apply-review", { method: "POST", body: form, signal });
    if (!response.ok) throw new Error(await errorDetail(response));
    if (response.headers.get("content-type")?.includes("application/json")) {
        const accepted = (await response.json()) as JobAccepted;
        const result = await waitForJob(accepted, signal);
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
    sessionId?: string,
    context?: ReviewTypeContext,
): Promise<ReviewCandidate> {
    const form = new FormData();
    appendReviewContext(form, context);
    if (sessionId) {
        form.append("session_id", sessionId);
        form.append("filename", file.name);
    } else {
        form.append("file", file, file.name);
    }
    form.append("container_text", selection.containerText);
    form.append("text", selection.text);
    form.append("start", String(selection.start));
    form.append("end", String(selection.end));
    form.append("label", label);
    if (selection.part !== undefined) form.append("part", selection.part);
    if (selection.containerIndex !== undefined)
        form.append("container_index", String(selection.containerIndex));
    const response = await fetch("/api/review-selection", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    return (await response.json()) as ReviewCandidate;
}

export async function searchReviewText(
    file: File,
    text: string,
    label: string,
    sessionId?: string,
    context?: ReviewTypeContext,
): Promise<ReviewCandidate[]> {
    const form = new FormData();
    appendReviewContext(form, context);
    if (sessionId) {
        form.append("session_id", sessionId);
    } else {
        form.append("file", file, file.name);
    }
    form.append("text", text);
    form.append("label", label);
    const response = await fetch("/api/review-search", { method: "POST", body: form });
    if (!response.ok) throw new Error(await errorDetail(response));
    return (await response.json()) as ReviewCandidate[];
}
