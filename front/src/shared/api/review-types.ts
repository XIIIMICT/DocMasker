import type { ProfileSnapshot } from "@/features/masking-profiles/model";
export type ReviewAnalysis = {
    id: string;
    source_sha256: string;
    selected_types: string[];
    format: "docx" | "xlsx";
    profile_snapshot?: ProfileSnapshot;
};
export type ReviewTypeContext = {
    selectedTypes?: string[];
    analysis?: ReviewAnalysis;
    profileSnapshot?: ProfileSnapshot;
};
export type ReviewTypeCatalogue = {
    format: "docx" | "xlsx" | "pdf";
    labels: { id: string; title: string }[];
    default_types: string[];
    personal_types: string[];
    limitations: string[];
};

export function appendReviewContext(form: FormData, context?: ReviewTypeContext) {
    if (context?.selectedTypes !== undefined)
        form.append("selected_types", JSON.stringify(context.selectedTypes));
    if (context?.profileSnapshot)
        form.append("profile_snapshot", JSON.stringify(context.profileSnapshot));
    if (context?.analysis) form.append("analysis_id", context.analysis.id);
}
