import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import { readErrorDetail } from "@/features/masking/mask-requests";
import type { ProtectionProfile } from "@/features/protection/profile";
import type { BatchAccepted } from "@/shared/api/generated/openapi";

export type OfficeKind = "docx" | "rtf" | "xlsx" | "xlsm";
export type Block = {
    part: string;
    category: string;
    container_index: number;
    text: string;
    sheet?: string;
    cell?: string;
    hidden?: boolean;
    formula_target?: boolean;
};
export type Proposal = {
    id: string;
    part: string;
    container_index: number;
    label: string;
    text: string;
    start: number;
    end: number;
    sheet?: string;
    cell?: string;
    hidden?: boolean;
    formula_target?: boolean;
    rejection_reason?: string;
};
export type Decision = {
    id: string;
    accepted: boolean;
    review_kind?: "manual";
    part?: string;
    container_index?: number;
    label?: string;
    text?: string;
    start?: number;
    end?: number;
};
export type Review = { blocks: Block[]; proposals: Proposal[] };
export type OfficeDocument = {
    id: string;
    kind: OfficeKind;
    state: "queued" | "processing" | "read" | "ready" | "confirmed" | "error";
    revision: number;
    review: Review | null;
    decisions: Decision[];
    error_code: string | null;
    error_detail: string | null;
    processing: { operation: "review" | "confirm"; phase: string; progress: number } | null;
    profile_snapshot: ProfileSnapshot;
    processing_profile: ProtectionProfile;
};

async function checked(response: Response) {
    if (!response.ok) throw new Error(await readErrorDetail(response));
    return response;
}
export async function uploadOffice(
    file: File,
    profile: ProfileSnapshot,
    signal: AbortSignal,
    protection: ProtectionProfile = "basic",
    handoff?: unknown,
) {
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("profile_snapshot", JSON.stringify(profile));
    body.append("processing_profile", protection);
    if (handoff !== undefined) body.append("pdf_handoff", JSON.stringify(handoff));
    return (await (
        await checked(await fetch("/api/office/documents", { method: "POST", body, signal }))
    ).json()) as OfficeDocument;
}

export async function uploadOfficeBatch(
    file: File,
    profile: ProfileSnapshot,
    signal: AbortSignal,
    protection: ProtectionProfile = "basic",
) {
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("profile_snapshot", JSON.stringify(profile));
    body.append("processing_profile", protection);
    return (await (
        await checked(await fetch("/api/office/batches", { method: "POST", body, signal }))
    ).json()) as BatchAccepted;
}
export async function getOffice(id: string, signal?: AbortSignal) {
    return (await (
        await checked(
            await fetch(`/api/office/documents/${id}`, {
                cache: "no-store",
                signal: signal ?? null,
            }),
        )
    ).json()) as OfficeDocument;
}
export async function saveOffice(id: string, revision: number, decisions: Decision[]) {
    const body = JSON.stringify({ revision, decisions });
    return (await (
        await checked(
            await fetch(`/api/office/documents/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body,
            }),
        )
    ).json()) as OfficeDocument;
}
export async function confirmOffice(id: string, revision: number, allowNoMatches: boolean) {
    const body = JSON.stringify({ revision, allow_no_matches: allowNoMatches });
    return (await (
        await checked(
            await fetch(`/api/office/documents/${id}/confirm`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body,
            }),
        )
    ).json()) as OfficeDocument;
}
export async function deleteOffice(id: string) {
    const response = await fetch(`/api/office/documents/${id}`, { method: "DELETE" });
    if (response.status !== 404) await checked(response);
}
export async function officeArtifact(id: string, kind: "result" | "keys" | "pair") {
    return (await checked(await fetch(`/api/office/documents/${id}/artifacts/${kind}`))).blob();
}
export async function officeFeatures(signal: AbortSignal) {
    return (await (
        await checked(await fetch("/api/office/features", { signal, cache: "no-store" }))
    ).json()) as Record<OfficeKind | ProtectionProfile, boolean>;
}

/** Detect the portable pair; the server validates every field and the authentication tag. */
export function isOfficeCapsule(value: string) {
    if (!value.startsWith("{")) return false;
    try {
        const payload: unknown = JSON.parse(value);
        if (!payload || typeof payload !== "object" || !("header" in payload)) return false;
        const header = payload.header;
        return (
            !!header &&
            typeof header === "object" &&
            "format" in header &&
            header.format === "docmasker-original-recovery" &&
            "version" in header &&
            header.version === 2
        );
    } catch {
        return false;
    }
}

export async function recoverOffice(
    file: File,
    keys: string,
    signal?: AbortSignal,
    protection: ProtectionProfile = "basic",
    onJob?: (id: string | null) => void,
    onProgress?: (progress: number) => void,
) {
    const body = new FormData();
    body.append("file", file, file.name);
    body.append("keys", new Blob([keys], { type: "application/yaml" }), "keys.yaml");
    body.append("processing_profile", protection);
    const accepted = (await (
        await checked(
            await fetch("/api/office/recover", { method: "POST", body, signal: signal ?? null }),
        )
    ).json()) as { job_id: string };
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(accepted.job_id))
        throw new Error("Не удалось начать восстановление.");
    onJob?.(accepted.job_id);
    let response: Response;
    try {
        while (true) {
            signal?.throwIfAborted();
            const status = (await (
                await checked(
                    await fetch(`/api/jobs/${accepted.job_id}`, {
                        cache: "no-store",
                        signal: signal ?? null,
                    }),
                )
            ).json()) as { status: string; progress: number };
            onProgress?.(status.progress);
            if (status.status === "succeeded") break;
            if (["failed", "cancelled", "expired"].includes(status.status))
                throw new Error("Не удалось восстановить пару. Проверьте документ и ключи.");
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                    signal?.removeEventListener("abort", abort);
                    resolve();
                }, 800);
                function abort() {
                    clearTimeout(timer);
                    reject(new DOMException("Отменено", "AbortError"));
                }
                signal?.addEventListener("abort", abort, { once: true });
            });
        }
        response = await checked(
            await fetch(`/api/office/recover/${accepted.job_id}`, {
                cache: "no-store",
                signal: signal ?? null,
            }),
        );
    } finally {
        onJob?.(null);
    }
    const name = response.headers
        .get("Content-Disposition")
        ?.match(/filename="(original\.(?:docx|xlsx|xlsm|rtf))"/)?.[1];
    if (!name) throw new Error("Сервер вернул неизвестный формат документа.");
    return { blob: await response.blob(), name };
}
