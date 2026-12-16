import { createRoot } from "react-dom/client";

import { OperatorQueue } from "../../src/features/office/operator-queue";

import "./style.css";
const admittedAt = Date.now();
const expires = new Date(admittedAt + 3600000).toISOString();
const pdfExpiresAt = (admittedAt + 420000) / 1000;
const document = (id: string, state: string, profile = "basic") => ({
    id,
    filename: "Синтетический.docx",
    kind: "docx",
    state,
    revision: 1,
    bytes: 100,
    download_profile: profile,
    selected_types: [],
    expires_at: expires,
    error_code: null,
    decisions: [],
    review: null,
    processing: {
        phase: "detection",
        operation: "review",
        progress: 0,
    },
});
let reverse = false;
const original = window.fetch;
window.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (!path.startsWith("/api/")) return original(input, init);
        if (init?.method && init.method !== "GET") {
            window.document.body.dataset.mutationCalls = String(
                Number(window.document.body.dataset.mutationCalls ?? 0) + 1,
            );
        }
        if (init?.method === "DELETE") return Response.json({ pending: true });
        if (path.endsWith("documents-overview")) {
            reverse = !reverse;
            const documents = [
                document("office-a", "ready"),
                document("office-b", "confirmed", "enhanced"),
                document("office-c", "processing"),
            ];
            return Response.json({ documents: reverse ? documents : documents.reverse() });
        }
        if (path === "/api/review-pdf")
            return Response.json({
                documents: [
                    {
                        id: "pdf-a",
                        filename: "Синтетический.pdf",
                        status: "running",
                        phase: "detection",
                        progress: 62,
                        error_code: null,
                        profile: "strict",
                        expires_at: pdfExpiresAt,
                    },
                ],
            });
        if (path.endsWith("batches"))
            return Response.json({
                batches: [
                    {
                        id: "zip-a",
                        filename: "Синтетический.zip",
                        state: "error",
                        expires_at: expires,
                        processing_policy: { profile: "strict" },
                        entries: [],
                    },
                ],
            });
        return Response.json({});
    },
    { preconnect: original.preconnect },
);
createRoot(window.document.getElementById("root")!).render(
    <OperatorQueue
        active
        profile="basic"
        features={{
            confirmation: true,
            original_recovery: true,
            batch: true,
            rtf: true,
            xlsm: true,
            basic_pdf: true,
        }}
        onBack={() => {}}
        onReview={(id) => {
            const result = window.document.getElementById("review-result")!;
            result.textContent = `Открыт ${id}`;
            result.dataset.calls = String(Number(result.dataset.calls ?? 0) + 1);
        }}
    />,
);
window.document.body.insertAdjacentHTML("beforeend", '<p id="review-result" role="status"></p>');
