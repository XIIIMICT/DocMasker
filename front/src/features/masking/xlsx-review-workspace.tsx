"use client";

import { Card, Chip, Dropdown, Input, Label, ProgressBar, Spinner, Tabs } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
    profilesEnabled,
    type ProfileChoice,
    type ProfileSnapshot,
} from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import { mergePdfMoneyHints, type PdfMoneyHints } from "@/features/pdf-ocr/import-review";
import { createReviewSession } from "@/shared/api/docx-review";
import { waitForJob, type JobAccepted, type JobStatus } from "@/shared/api/jobs";
import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";
import { unpackMaskArchive, type MaskedBundle } from "@/shared/api/mask-archive";
import { searchXlsxText, type XlsxSearchHit } from "@/shared/api/xlsx-review";
import { Button } from "@/shared/ui/button";
import { EditPencil, NavArrowDown, Search } from "@/shared/ui/icons";

import { AcceptedProposalsToggle } from "./accepted-proposals-toggle";
import { AppliedTypesSummary } from "./applied-types-summary";
import type { TextRange } from "./corrections";
import { ExceptionRequestAction } from "./exception-request-action";
import { conflictingIds } from "./review-conflicts";
import { openReviewEmail } from "./review-email";
import { ReviewPreparationProgress } from "./review-preparation-progress";
import { ReviewQualitySummary } from "./review-quality-summary";
import { ReviewResultActions } from "./review-result-actions";
import { ReviewTypePicker } from "./review-type-picker";
import { XlsxMoneyImpact, type MoneyImpact } from "./xlsx-money-impact";
import {
    XlsxMoneyReview,
    XlsxMoneyBulkAction,
    XlsxMoneySelection,
    moneyPreviewProposal,
    type MoneyItem,
    type ManualMoneySelection,
    type MoneyExportReview,
} from "./xlsx-money-review";
import { XlsxPreviewPane } from "./xlsx-preview-pane";
import { printXlsx } from "./xlsx-print";
import { XlsxRangeEditor } from "./xlsx-range-editor";
import {
    axisTitle,
    cellKey,
    columnName,
    proposalLabel,
    sameAxis,
    targetContains,
    type Decision,
    type MaskedPreview,
    type PreviewMode,
    type ReviewResponse,
    type XlsxAssignment,
    type XlsxTarget,
    type XlsxProposal as Proposal,
    type SheetPreview,
} from "./xlsx-review-data";

type Step = "1" | "2" | "3";
type Download = { bundle: MaskedBundle; archive: Blob; keysText: string };
type ProposalCard = { item: Proposal; number: number };
type StepJump = { from: number; to: number; id: number };
type DisplayPreview = {
    file: File;
    version: string;
    workbook: Blob;
};

const PROPOSAL_PAGE_SIZE = 80;

const DECISION_STATUS = {
    pending: { text: "На проверке", color: "warning" },
    accepted: { text: "Принято", color: "success" },
    rejected: { text: "Отклонено", color: "default" },
} as const;

function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

class WorkbookRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

async function postWorkbookRequest(
    path: string,
    file: File,
    signal: AbortSignal,
    failureMessage: string,
    options: {
        decisions?: Proposal[];
        assignments?: XlsxAssignment[];
        preview?: boolean;
        masked?: boolean;
        decorate?: boolean;
        asyncReview?: boolean;
        includeAmounts?: boolean;
        moneyReview?: MoneyExportReview;
        selectedTypes?: string[];
        profileSnapshot?: ProfileSnapshot;
        analysisId?: string;
        moneySelection?: ManualMoneySelection;
    } = {},
    sessionId?: string,
): Promise<Response> {
    const form = new FormData();
    if (sessionId) {
        form.append("session_id", sessionId);
        form.append("filename", file.name);
    } else {
        form.append("file", file, file.name);
    }
    const { decisions, assignments, preview, masked, decorate, asyncReview, includeAmounts } =
        options;
    if (options.profileSnapshot)
        form.append("profile_snapshot", JSON.stringify(options.profileSnapshot));
    if (options.selectedTypes !== undefined)
        form.append("selected_types", JSON.stringify(options.selectedTypes));
    if (options.moneySelection) form.append("selection", JSON.stringify(options.moneySelection));
    if (options.analysisId) form.append("analysis_id", options.analysisId);
    if (assignments?.length) form.append("assignments", JSON.stringify(assignments));
    if (preview) form.append("preview", "true");
    if (masked) form.append("masked", "true");
    if (decorate === false) form.append("decorate", "false");
    if (asyncReview) form.append("async_review", "true");
    if (includeAmounts !== undefined) form.append("include_amounts", String(includeAmounts));
    if (options.moneyReview) {
        form.append("money_review", JSON.stringify(options.moneyReview));
        if (includeAmounts === undefined) form.append("include_amounts", "true");
    }
    if (decisions) {
        form.append(
            "decisions",
            JSON.stringify(decisions.map(({ id, decision, range }) => ({ id, decision, range }))),
        );
    }
    const response = await fetch(path, { method: "POST", body: form, signal });
    if (!response.ok) {
        if (response.status === 413) {
            throw new Error(
                "Запрос превышает лимит сервера (413). Попробуйте уменьшить книгу или обратитесь к администратору.",
            );
        }
        throw new WorkbookRequestError(
            (await response.json().catch(() => null))?.detail ?? failureMessage,
            response.status,
        );
    }
    return response;
}

export function XlsxReviewWorkspace({
    file,
    onChooseAnotherFile,
    pdfImport,
    initialProfile,
}: {
    file: File;
    onChooseAnotherFile: () => void;
    pdfImport?: PdfMoneyHints;
    initialProfile?: ProfileChoice;
}) {
    const profiles = useProfileSetup(initialProfile, Boolean(initialProfile), initialProfile);
    const importedAnalysis = useRef<File | null>(null);
    const previewSource = useRef<File | null>(null);
    const [step, setStep] = useState<Step>("1");
    const [manualMoney, setManualMoney] = useState<Record<string, ManualMoneySelection>>({});
    const [moneyPanel, setMoneyPanel] = useState(false);
    const [moneyDecisions, setMoneyDecisions] = useState<Record<string, Decision>>({});
    const [impact, setImpact] = useState<{ version: string; report: MoneyImpact } | null>(null);
    const [impactError, setImpactError] = useState<string | null>(null);
    const [impactRetry, setImpactRetry] = useState(0);
    const [impactAcknowledged, setImpactAcknowledged] = useState(false);
    const [selectedMoney, setSelectedMoney] = useState<MoneyItem | null>(null);
    const [moneyNavigation, setMoneyNavigation] = useState(0);
    const [review, setReview] = useState<ReviewResponse | null>(null);
    const [initialSheets, setInitialSheets] = useState<SheetPreview[]>([]);
    const [sourceLoading, setSourceLoading] = useState(true);
    const [sourceError, setSourceError] = useState<string | null>(null);
    const [sourceRetry, setSourceRetry] = useState(0);
    const [proposals, setProposals] = useState<Proposal[]>([]);
    const [assignments, setAssignments] = useState<XlsxAssignment[]>([]);
    const [previewMode, setPreviewMode] = useState<PreviewMode>("original");
    const [maskedPreview, setMaskedPreview] = useState<{
        file: File;
        version: string;
        data: MaskedPreview;
    } | null>(null);
    const [displayPreview, setDisplayPreview] = useState<DisplayPreview | null>(null);
    const [displayPreviewError, setDisplayPreviewError] = useState<string | null>(null);
    const [previewError, setPreviewError] = useState<string | null>(null);
    const [previewRetry, setPreviewRetry] = useState(0);
    const [notice, setNotice] = useState<string | null>(null);
    const [cardLimit, setCardLimit] = useState(PROPOSAL_PAGE_SIZE);
    const [acceptedExpanded, setAcceptedExpanded] = useState(false);
    const [activeSheet, setActiveSheet] = useState("");
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [jobProgress, setJobProgress] = useState<JobStatus | null>(null);
    const [selectedTypes, setSelectedTypes] = useState<string[]>();
    const includeAmounts = selectedTypes?.includes("amount") ?? false;
    const [error, setError] = useState<string | null>(null);
    const [download, setDownload] = useState<Download | null>(null);
    const [searchExpanded, setSearchExpanded] = useState(false);
    const [searchText, setSearchText] = useState("");
    const [searchLabel, setSearchLabel] = useState("person");
    const [searchHits, setSearchHits] = useState<XlsxSearchHit[]>([]);
    const [selectedSearchHit, setSelectedSearchHit] = useState<XlsxSearchHit | null>(null);
    const [searchBusy, setSearchBusy] = useState(false);
    const [searchMessage, setSearchMessage] = useState("");
    const request = useRef<AbortController | null>(null);
    const reviewSessionId = useRef<string | null>(null);
    const proposalList = useRef<HTMLDivElement>(null);
    const printHost = useRef<HTMLDivElement>(null);
    const previousStep = useRef(Number(step));
    const [stepJump, setStepJump] = useState<StepJump | null>(null);

    useEffect(() => {
        const from = previousStep.current;
        const to = Number(step);
        previousStep.current = to;
        if (from === to) return;
        const id = Date.now();
        setStepJump({ from, to, id });
        const timeout = window.setTimeout(() => setStepJump(null), 4700);
        return () => window.clearTimeout(timeout);
    }, [step]);

    useEffect(() => {
        previewSource.current = null;
        setStep("1");
        setReview(null);
        setSelectedTypes(undefined);
        setMoneyPanel(false);
        setMoneyDecisions({});
        setManualMoney({});
        setImpact(null);
        setImpactAcknowledged(false);
        setImpactError(null);
        setSelectedMoney(null);
        setInitialSheets([]);
        setSourceLoading(true);
        setSourceError(null);
        setProposals([]);
        setAssignments([]);
        setPreviewMode("original");
        setMaskedPreview(null);
        setDisplayPreview(null);
        setDisplayPreviewError(null);
        setPreviewError(null);
        setNotice(null);
        setActiveSheet("");
        setCardLimit(PROPOSAL_PAGE_SIZE);
        setAcceptedExpanded(false);
        setSelectedId(null);
        setEditingId(null);
        setDownload(null);
        setSearchHits([]);
        setSelectedSearchHit(null);
        setSearchMessage("");
        setError(null);
        setBusy(false);
        setJobProgress(null);
        reviewSessionId.current = null;
        return () => request.current?.abort();
    }, [file]);

    useEffect(() => {
        const controller = new AbortController();
        setSourceLoading(true);
        setSourceError(null);
        (reviewSessionId.current
            ? Promise.resolve(reviewSessionId.current)
            : createReviewSession(file, controller.signal)
        )
            .then((sessionId) => {
                if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                reviewSessionId.current = sessionId;
                return postWorkbook(
                    "/api/preview-xlsx",
                    file,
                    controller.signal,
                    "Не удалось прочитать книгу Excel.",
                    {},
                    sessionId,
                );
            })
            .then((response) => response.json() as Promise<{ sheets: SheetPreview[] }>)
            .then((data) => {
                if (!controller.signal.aborted) {
                    previewSource.current = file;
                    setInitialSheets(data.sheets);
                    setActiveSheet((current) => current || data.sheets[0]?.name || "");
                }
            })
            .catch((reason: unknown) => {
                if (!controller.signal.aborted) {
                    setSourceError(
                        reason instanceof Error
                            ? reason.message
                            : "Не удалось прочитать книгу Excel.",
                    );
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setSourceLoading(false);
            });
        return () => controller.abort();
    }, [file, sourceRetry]);

    const selected = moneyPanel
        ? selectedMoney && !selectedMoney.hidden
            ? moneyPreviewProposal(selectedMoney, moneyDecisions[selectedMoney.id] ?? "pending")
            : null
        : (proposals.find((item) => item.id === selectedId) ?? null);
    const editing = proposals.find((item) => item.id === editingId) ?? null;
    const moneyExport = useMemo<MoneyExportReview | undefined>(
        () =>
            includeAmounts && review?.money_review
                ? {
                      source_sha256: review.money_review.source_sha256,
                      manual: Object.values(manualMoney),
                      decisions: review.money_review.candidates.map((item) => ({
                          id: item.id,
                          decision: moneyDecisions[item.id] ?? "pending",
                      })),
                  }
                : undefined,
        [review, moneyDecisions, includeAmounts, manualMoney],
    );
    const conflicts = useMemo(
        () =>
            conflictingIds([
                ...proposals,
                ...(review?.money_review?.candidates ?? []).map((item) =>
                    moneyPreviewProposal(item, moneyDecisions[item.id] ?? "pending"),
                ),
            ]),
        [proposals, review, moneyDecisions],
    );
    const moneyPending =
        moneyExport?.decisions.filter((item) => item.decision === "pending").length ?? 0;
    const hasMoneyMasks =
        moneyExport?.decisions.some((item) => item.decision === "accepted") ?? false;
    const impactVersion = JSON.stringify([
        assignments,
        proposals.map(({ id, decision, range }) => [id, decision, range]),
        moneyExport,
    ]);
    const currentImpact = impact?.version === impactVersion ? impact.report : null;
    const moneyExportReady =
        !hasMoneyMasks || (currentImpact?.status === "ready" && impactAcknowledged);

    useEffect(() => {
        setImpactAcknowledged(false);
        setImpactError(null);
        if (
            !hasMoneyMasks ||
            !moneyExport ||
            moneyPending > 0 ||
            proposals.some((item) => item.decision === "pending")
        )
            return;
        const controller = new AbortController();
        const prepare = async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
                if (controller.signal.aborted) return;
                try {
                    const response = await postWorkbook(
                        "/api/xlsx-money-impact",
                        file,
                        controller.signal,
                        "Не удалось проверить зависимости сумм.",
                        {
                            decisions: proposals,
                            assignments,
                            moneyReview: moneyExport,
                        },
                        reviewSessionId.current ?? undefined,
                    );
                    const report = (await response.json()) as MoneyImpact;
                    if (!controller.signal.aborted) setImpact({ version: impactVersion, report });
                    return;
                } catch (reason: unknown) {
                    if (
                        reason instanceof WorkbookRequestError &&
                        reason.status === 429 &&
                        attempt < 2
                    ) {
                        await new Promise<void>((resolve) =>
                            window.setTimeout(resolve, 400 * (attempt + 1)),
                        );
                        continue;
                    }
                    if (!controller.signal.aborted)
                        setImpactError(
                            reason instanceof Error
                                ? reason.message
                                : "Не удалось проверить зависимости сумм.",
                        );
                    return;
                }
            }
        };
        const timer = window.setTimeout(() => {
            void prepare();
        }, 180);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [file, impactVersion, impactRetry, hasMoneyMasks, moneyPending]);
    // Accepted and pending spans have identical provisional replacements.
    const previewVersion = useMemo(
        () =>
            JSON.stringify([
                assignments,
                proposals.map(({ id, decision, range }) => [id, decision === "rejected", range]),
                moneyExport?.decisions.map(({ id, decision }) => [id, decision === "accepted"]),
            ]),
        [assignments, proposals, moneyExport],
    );
    const currentPreview =
        maskedPreview?.file === file && maskedPreview.version === previewVersion
            ? maskedPreview.data
            : null;
    const currentDisplayPreview =
        displayPreview?.file === file && displayPreview.version === previewVersion
            ? displayPreview.workbook
            : null;

    const byCell = useMemo(() => {
        const grouped = new Map<string, Proposal[]>();
        const visibleItems = [
            ...proposals,
            ...(review?.money_review?.candidates ?? [])
                .filter((item) => !item.hidden)
                .map((item) => moneyPreviewProposal(item, moneyDecisions[item.id] ?? "pending")),
        ];
        for (const item of visibleItems) {
            const key = cellKey(item.sheet, item.cell);
            const group = grouped.get(key);
            if (group) group.push(item);
            else grouped.set(key, [item]);
        }
        return grouped;
    }, [proposals, moneyPanel, review, moneyDecisions]);
    const proposalGroups = useMemo(() => {
        const groups: Record<Decision, ProposalCard[]> = {
            accepted: [],
            pending: [],
            rejected: [],
        };
        proposals.forEach((item, index) => groups[item.decision].push({ item, number: index + 1 }));
        return groups;
    }, [proposals]);
    const pending = proposalGroups.pending.length;
    const occurrenceCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const item of proposals) {
            const key = JSON.stringify([item.label, item.text]);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return counts;
    }, [proposals]);
    const accepted = proposalGroups.accepted.length;
    const remaining = [...proposalGroups.pending, ...proposalGroups.rejected];
    const shownAccepted = acceptedExpanded ? proposalGroups.accepted.slice(0, cardLimit) : [];
    const shownProposals = [...shownAccepted, ...remaining.slice(0, cardLimit)];
    const hasMoreCards = remaining.length > cardLimit || (acceptedExpanded && accepted > cardLimit);
    if (
        selected &&
        (selected.decision !== "accepted" || acceptedExpanded) &&
        !shownProposals.some(({ item }) => item.id === selected.id)
    ) {
        shownProposals.splice(selected.decision === "accepted" ? 0 : shownAccepted.length, 0, {
            item: selected,
            number: proposals.indexOf(selected) + 1,
        });
    }

    useEffect(() => {
        if (!review || step === "1" || previewMode !== "keys" || busy || currentPreview) return;
        const controller = new AbortController();
        setPreviewError(null);
        const fallback = "Не удалось подготовить предпросмотр Excel.";
        const timer = window.setTimeout(() => {
            postWorkbook(
                "/api/apply-xlsx-review",
                file,
                controller.signal,
                fallback,
                {
                    decisions: proposals,
                    assignments,
                    preview: true,
                    moneyReview: moneyExport,
                },
                reviewSessionId.current ?? undefined,
            )
                .then((response) => response.json() as Promise<MaskedPreview>)
                .then((data) => {
                    if (!controller.signal.aborted)
                        setMaskedPreview({ file, version: previewVersion, data });
                })
                .catch((reason: unknown) => {
                    if (!controller.signal.aborted) {
                        setPreviewError(reason instanceof Error ? reason.message : fallback);
                    }
                });
        }, 160);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [file, review, previewVersion, step, previewMode, busy, currentPreview, previewRetry]);

    useEffect(() => {
        if (!review || step === "1" || previewMode !== "result" || busy || currentDisplayPreview)
            return;
        const controller = new AbortController();
        setDisplayPreviewError(null);
        const fallback = "Не удалось подготовить отображение книги Excel.";
        const timer = window.setTimeout(() => {
            postWorkbook(
                "/api/preview-xlsx-review",
                file,
                controller.signal,
                fallback,
                {
                    decisions: proposals,
                    assignments,
                    masked: true,
                    decorate: false,
                    moneyReview: moneyExport,
                },
                reviewSessionId.current ?? undefined,
            )
                .then((response) => response.blob())
                .then((workbook) => {
                    if (!controller.signal.aborted) {
                        setDisplayPreview({ file, version: previewVersion, workbook });
                    }
                })
                .catch((reason: unknown) => {
                    if (!controller.signal.aborted) {
                        setDisplayPreviewError(reason instanceof Error ? reason.message : fallback);
                    }
                });
        }, 160);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [
        file,
        review,
        previewVersion,
        step,
        previewMode,
        busy,
        currentDisplayPreview,
        previewRetry,
    ]);

    function selectMoney(item: MoneyItem) {
        setSelectedMoney(item);
        setMoneyNavigation((value) => value + 1);
        setPreviewMode("original");
        if (!item.hidden) setActiveSheet(item.sheet);
    }

    function openMoneyPanel() {
        setMoneyPanel(true);
        const candidates = review?.money_review?.candidates ?? [];
        const item =
            selectedMoney ??
            candidates.find((item) => (moneyDecisions[item.id] ?? "pending") === "pending") ??
            candidates[0];
        if (item) selectMoney(item);
    }

    function decideMoney(ids: string[], decision: Exclude<Decision, "pending">) {
        if (busy || !includeAmounts || !review?.money_review) return;
        const candidates = review.money_review.candidates;
        const requested = new Set(ids);
        const applicable = candidates.filter(
            (item) =>
                requested.has(item.id) && (decision !== "accepted" || !conflicts.has(item.id)),
        );
        if (!applicable.length) return;
        const updated = { ...moneyDecisions };
        for (const item of applicable) updated[item.id] = decision;
        setDownload(null);
        setNotice(null);
        setMoneyDecisions(updated);
        const index = candidates.findIndex(
            (item) => item.id === applicable[applicable.length - 1]?.id,
        );
        const ordered = [...candidates.slice(index + 1), ...candidates.slice(0, index + 1)];
        const next = ordered.find((item) => (updated[item.id] ?? "pending") === "pending");
        if (next) selectMoney(next);
    }

    function select(item: Proposal) {
        setSelectedId(item.id);
        setActiveSheet(item.sheet);
    }

    function toggleAccepted() {
        setAcceptedExpanded(!acceptedExpanded);
        proposalList.current?.scrollTo({ top: 0 });
        const nextPending = proposalGroups.pending[0]?.item;
        if (acceptedExpanded && selected?.decision === "accepted" && nextPending) {
            select(nextPending);
        }
    }

    function decide(item: Proposal, decision: Exclude<Decision, "pending">) {
        if (busy) return;
        if (
            decision === "accepted" &&
            proposals.some(
                (other) =>
                    other.id !== item.id &&
                    other.decision === "accepted" &&
                    other.sheet === item.sheet &&
                    other.cell === item.cell &&
                    item.start < other.end &&
                    other.start < item.end,
            )
        ) {
            setError("Конфликт типов: принятые фрагменты пересекаются.");
            return;
        }
        const updated = proposals.map((proposal) =>
            proposal.label === item.label && proposal.text === item.text
                ? { ...proposal, decision }
                : proposal,
        );
        const nextPending = updated.find((proposal) => proposal.decision === "pending");
        setProposals(updated);
        setDownload(null);
        setAcceptedExpanded(false);
        setEditingId(null);
        proposalList.current?.scrollTo({ top: 0 });
        if (nextPending) {
            // Preserve the reviewer's chosen preview tab. The next proposal is
            // still selected and centered in whichever workbook view is open.
            setStep("2");
            select(nextPending);
        } else {
            setPreviewMode("result");
            setStep("3");
            select(item);
        }
    }

    function saveRange(item: Proposal, range: TextRange) {
        const text = Array.from(item.value).slice(range.start, range.end).join("");
        setProposals(
            proposals.map((proposal) =>
                proposal.id === item.id
                    ? {
                          ...proposal,
                          ...range,
                          range,
                          text,
                          decision: "pending",
                          manuallyCorrected:
                              (proposal.origin ?? "automatic") === "automatic" ||
                              proposal.manuallyCorrected,
                      }
                    : proposal,
            ),
        );
        setDownload(null);
        setEditingId(null);
        setAcceptedExpanded(false);
        // Keep an edited proposal visibly unresolved; the result preview shows
        // provisional replacements even before the operator accepts them.
        setPreviewMode("original");
        select(item);
    }

    async function runRequest(fallback: string, action: (signal: AbortSignal) => Promise<void>) {
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            await action(controller.signal);
        } catch (reason) {
            if (!controller.signal.aborted) {
                setError(reason instanceof Error ? reason.message : fallback);
            }
        } finally {
            if (request.current === controller) {
                request.current = null;
                if (!controller.signal.aborted) {
                    setBusy(false);
                    setJobProgress(null);
                }
            }
        }
    }

    function postWorkbook(...args: Parameters<typeof postWorkbookRequest>) {
        const [path, original, signal, message, options = {}, session] = args;
        return postWorkbookRequest(
            path,
            original,
            signal,
            message,
            { ...options, selectedTypes, analysisId: review?.analysis?.id },
            session,
        );
    }

    function changeTypes(labels: string[]) {
        request.current?.abort();
        request.current = null;
        setBusy(false);
        setSelectedTypes(labels);
        setSearchLabel(labels.find((label) => label !== "amount") ?? "");
        setReview(null);
        setAssignments([]);
        setMoneyDecisions({});
        setManualMoney({});
        setSelectedMoney(null);
        setProposals([]);
        setMoneyPanel(false);
        setDownload(null);
        setMaskedPreview(null);
        setDisplayPreview(null);
        setImpact(null);
        setImpactAcknowledged(false);
        setError(null);
        setPreviewError(null);
        setDisplayPreviewError(null);
        setPreviewMode("original");
        setNotice(
            "Набор типов изменён. Выполните анализ оригинала заново; прежние решения не перенесены.",
        );
        setStep("1");
    }

    async function startReview(profile?: ProfileChoice) {
        const labels = profile?.attributes ?? selectedTypes;
        if (!labels?.length) return;
        if (review && !profile) {
            setStep("2");
            return;
        }
        if (profile) changeTypes(labels);
        const fallback = "Не удалось проверить Excel.";
        await runRequest(fallback, async (signal) => {
            setJobProgress(null);
            const response = await postWorkbookRequest(
                "/api/review-xlsx",
                file,
                signal,
                fallback,
                {
                    asyncReview: true,
                    assignments: profile ? [] : assignments,
                    includeAmounts: labels.includes("amount"),
                    selectedTypes: labels,
                    profileSnapshot: profile?.snapshot,
                },
                reviewSessionId.current ?? undefined,
            );
            let data: ReviewResponse;
            if (response.status === 202) {
                const accepted = (await response.json()) as JobAccepted;
                const result = await waitForJob(accepted, signal, setJobProgress);
                data = await result.json<ReviewResponse>();
                await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
            } else {
                data = (await response.json()) as ReviewResponse;
            }
            if (signal.aborted) return;
            const imported = mergePdfMoneyHints(data, pdfImport, labels.includes("amount"));
            data = imported.review;
            setManualMoney((current) => ({ ...current, ...imported.manual }));
            setReview(preserveManualMoney(data));
            setMoneyPanel(data.proposals.length === 0 && Boolean(data.money_review));
            if (data.proposals.length === 0 && data.money_review?.candidates[0])
                selectMoney(data.money_review.candidates[0]);
            setProposals(
                data.proposals.map((item) => ({
                    ...item,
                    origin: "automatic",
                    manuallyCorrected: false,
                })),
            );
            setSelectedId(data.proposals[0]?.id ?? null);
            setActiveSheet(
                data.proposals[0]?.sheet ??
                    data.money_review?.candidates[0]?.sheet ??
                    data.sheets[0]?.name ??
                    "",
            );
            setStep("2");
        });
    }

    useEffect(() => {
        if (
            !initialProfile ||
            sourceLoading ||
            sourceError ||
            previewSource.current !== file ||
            busy ||
            review ||
            importedAnalysis.current === file
        )
            return;
        const timer = window.setTimeout(() => {
            importedAnalysis.current = file;
            profiles.apply(initialProfile);
            void startReview(initialProfile);
        }, 0);
        return () => window.clearTimeout(timer);
    }, [file, initialProfile, sourceLoading, sourceError, busy, review]);

    function preserveManualMoney(data: ReviewResponse): ReviewResponse {
        if (
            !data.money_review ||
            data.money_review.source_sha256 !== review?.money_review?.source_sha256
        )
            return data;
        return {
            ...data,
            money_review: {
                ...data.money_review,
                candidates: [
                    ...data.money_review.candidates,
                    ...review.money_review.candidates.filter((item) => manualMoney[item.id]),
                ],
            },
        };
    }

    async function assignMoney(target: XlsxTarget) {
        const selection: ManualMoneySelection | null =
            target.axis === "text"
                ? {
                      sheet: target.sheet,
                      row: target.row,
                      column: target.column,
                      start: target.start,
                      end: target.end,
                      value: target.value,
                  }
                : target.axis === "range" &&
                    target.top === target.bottom &&
                    target.left === target.right
                  ? { sheet: target.sheet, row: target.top, column: target.left }
                  : null;
        if (!selection || !review?.money_review) {
            setError("Выделите одну ячейку или фрагмент текста и включите суммы на шаге 1.");
            return;
        }
        await runRequest("Не удалось добавить ручную сумму.", async (signal) => {
            const response = await postWorkbook(
                "/api/review-xlsx-money-selection",
                file,
                signal,
                "Не удалось добавить ручную сумму.",
                { assignments, moneySelection: selection },
                reviewSessionId.current ?? undefined,
            );
            const item = (await response.json()) as MoneyItem;
            if (signal.aborted) return;
            if (item.id.startsWith("money:manual:"))
                setManualMoney((current) => ({ ...current, [item.id]: selection }));
            setReview((current) =>
                current?.money_review
                    ? {
                          ...current,
                          money_review: {
                              ...current.money_review,
                              candidates: [
                                  ...current.money_review.candidates.filter(
                                      (c) => c.id !== item.id,
                                  ),
                                  item,
                              ],
                          },
                      }
                    : current,
            );
            setMoneyDecisions((current) => ({ ...current, [item.id]: "pending" }));
            setDownload(null);
            setMaskedPreview(null);
            setDisplayPreview(null);
            setImpact(null);
            setImpactAcknowledged(false);
            setMoneyPanel(true);
            selectMoney(item);
            setStep("2");
            setNotice(
                "Ручная сумма добавлена на проверку. Подтвердите её явно перед формированием результата.",
            );
        });
    }

    async function assignType(target: XlsxTarget, label: string | null) {
        if (label && !selectedTypes?.includes(label)) {
            setError("Выбранный тип данных выключен для этого анализа.");
            return;
        }
        if (busy) return;
        if (label === "amount") {
            await assignMoney(target);
            return;
        }
        const next = assignments.filter((item) => !sameAxis(item, target));
        if (label) next.push({ ...target, label });
        const fallback = "Не удалось назначить тип данным Excel.";
        await runRequest(fallback, async (signal) => {
            const response = await postWorkbook(
                "/api/review-xlsx",
                file,
                signal,
                fallback,
                {
                    assignments: next,
                    includeAmounts,
                },
                reviewSessionId.current ?? undefined,
            );
            const data = (await response.json()) as ReviewResponse;
            if (signal.aborted) return;
            const hits = data.proposals.filter(
                (item) => item.assigned && targetContains(target, item) && item.label === label,
            );
            if (label && !hits.length) {
                setNotice(`${axisTitle(target)} · нет ячеек для маскировки.`);
                return;
            }
            const previous = new Map(proposals.map((item) => [item.id, item]));
            const updated = data.proposals.map((item): Proposal => {
                const old =
                    previous.get(item.id) ??
                    proposals.find(
                        (proposal) =>
                            proposal.sheet === item.sheet &&
                            proposal.cell === item.cell &&
                            proposal.start === item.start &&
                            proposal.end === item.end &&
                            proposal.text === item.text,
                    );
                if (!old) {
                    return {
                        ...item,
                        decision: item.assigned ? "accepted" : item.decision,
                        origin: item.assigned ? "manual" : "automatic",
                        manuallyCorrected: false,
                    };
                }
                const changed = item.label !== old.label || item.text !== old.text;
                return {
                    ...item,
                    decision: old.decision,
                    origin: old.origin ?? "automatic",
                    manuallyCorrected:
                        old.manuallyCorrected ||
                        (changed && (old.origin ?? "automatic") === "automatic"),
                };
            });
            setAssignments(next);
            setReview(preserveManualMoney(data));
            setProposals(updated);
            setAcceptedExpanded(hits.length > 0);
            setActiveSheet(target.sheet);
            setSelectedId(
                hits[0]?.id ?? updated.find((item) => item.sheet === target.sheet)?.id ?? null,
            );
            setDownload(null);
            setStep("2");
            setNotice(
                label
                    ? `${axisTitle(target)} · ячеек с назначенным типом: ${hits.length}.`
                    : `${axisTitle(target)} · назначение снято.`,
            );
        });
    }

    async function runDocumentSearch() {
        const query = searchText.trim();
        if (!query || searchBusy || busy) return;
        setSearchBusy(true);
        setSearchMessage("");
        setSearchHits([]);
        setSelectedSearchHit(null);
        try {
            const hits = await searchXlsxText(file, query, reviewSessionId.current);
            setSearchHits(hits);
            setSelectedSearchHit(hits[0] ?? null);
            setSelectedId(null);
            if (hits[0]) setActiveSheet(hits[0].sheet);
            setPreviewMode("original");
            setSearchMessage(
                hits.length
                    ? `Найдено совпадений: ${hits.length}. Ячейки подсвечены в книге без учёта регистра.`
                    : "Совпадений не найдено.",
            );
            setSearchExpanded(false);
        } catch (reason) {
            setSearchMessage(
                reason instanceof Error ? reason.message : "Не удалось выполнить поиск.",
            );
        } finally {
            setSearchBusy(false);
        }
    }

    async function maskSearchMatches() {
        if (!searchHits.length || searchBusy || busy) return;
        setSearchBusy(true);
        const fallback = "Не удалось добавить найденные совпадения.";
        try {
            const textAssignments: XlsxAssignment[] = searchHits.map((hit): XlsxAssignment => ({
                sheet: hit.sheet,
                axis: "text",
                row: hit.row,
                column: hit.column,
                start: hit.start,
                end: hit.end,
                value: hit.value,
                label: searchLabel,
            }));
            const searchKeys = new Set(
                searchHits.map(
                    (hit) => `${hit.sheet}\u0000${hit.cell}\u0000${hit.start}:${hit.end}`,
                ),
            );
            const next = [
                ...assignments.filter(
                    (item) =>
                        item.axis !== "text" ||
                        !searchKeys.has(
                            `${item.sheet}\u0000${item.column > 0 ? `${columnName(item.column)}${item.row}` : ""}\u0000${item.start}:${item.end}`,
                        ),
                ),
                ...textAssignments,
            ];
            await runRequest(fallback, async (signal) => {
                const response = await postWorkbook(
                    "/api/review-xlsx",
                    file,
                    signal,
                    fallback,
                    { assignments: next, includeAmounts },
                    reviewSessionId.current ?? undefined,
                );
                const data = (await response.json()) as ReviewResponse;
                if (signal.aborted) return;
                const previous = new Map(proposals.map((item) => [item.id, item]));
                const matchedKeys = new Set(
                    searchHits.map(
                        (hit) => `${hit.sheet}\u0000${hit.cell}\u0000${hit.start}:${hit.end}`,
                    ),
                );
                const updated = data.proposals.map((item): Proposal => {
                    const isSearchMatch = matchedKeys.has(
                        `${item.sheet}\u0000${item.cell}\u0000${item.start}:${item.end}`,
                    );
                    const old =
                        previous.get(item.id) ??
                        proposals.find(
                            (proposal) =>
                                proposal.sheet === item.sheet &&
                                proposal.cell === item.cell &&
                                proposal.start === item.start &&
                                proposal.end === item.end &&
                                proposal.text === item.text,
                        );
                    return {
                        ...item,
                        decision: isSearchMatch ? "accepted" : (old?.decision ?? item.decision),
                        origin: isSearchMatch ? "manual" : (old?.origin ?? "automatic"),
                        manuallyCorrected: isSearchMatch
                            ? false
                            : (old?.manuallyCorrected ?? false),
                    };
                });
                const acceptedMatches = updated.filter(
                    (item) =>
                        item.decision === "accepted" &&
                        matchedKeys.has(
                            `${item.sheet}\u0000${item.cell}\u0000${item.start}:${item.end}`,
                        ),
                );
                setAssignments(next);
                setReview(preserveManualMoney(data));
                setProposals(updated);
                setAcceptedExpanded(true);
                setSelectedId(acceptedMatches[0]?.id ?? null);
                setActiveSheet(acceptedMatches[0]?.sheet ?? activeSheet);
                setDownload(null);
                setSearchHits([]);
                setSelectedSearchHit(null);
                setSearchMessage(`Добавлено и принято совпадений: ${acceptedMatches.length}.`);
                setSearchExpanded(false);
            });
        } finally {
            setSearchBusy(false);
        }
    }

    async function exportAccepted(decisions = proposals) {
        const fallback = "Не удалось сформировать Excel.";
        await runRequest(fallback, async (signal) => {
            const response = await postWorkbook(
                "/api/apply-xlsx-review",
                file,
                signal,
                fallback,
                {
                    decisions,
                    assignments,
                    moneyReview: moneyExport,
                },
                reviewSessionId.current ?? undefined,
            );
            const archive = await response.blob();
            const bundle = await unpackMaskArchive(archive);
            const keysText = await bundle.keys.text();
            if (!signal.aborted) setDownload({ archive, bundle, keysText });
        });
    }

    function downloadDocument() {
        if (!download || busy) return;
        downloadBlob(download.bundle.result, download.bundle.resultName);
    }

    function emailResult() {
        if (!download || busy) return;
        openReviewEmail("XLSX", file.name, download.bundle.resultName);
        downloadDocument();
    }

    function printResult() {
        const host = printHost.current;
        if (!download || busy || previewMode !== "result" || !host) return;
        void runRequest("Не удалось подготовить книгу Excel к печати.", (signal) =>
            printXlsx(download.bundle.result, host, signal),
        );
    }

    function goToStep(next: Step, decisions = proposals) {
        if (busy || (next !== "1" && !review)) return;
        if (
            next === "3" &&
            (moneyPending > 0 ||
                !moneyExportReady ||
                decisions.some((item) => item.decision === "pending"))
        )
            return;
        setError(null);
        setStep(next);
        if (next !== "3") setPreviewMode("original");
        if (next === "3") {
            setPreviewMode("result");
            if (!download || decisions !== proposals) void exportAccepted(decisions);
        }
    }

    function acceptRemaining() {
        if (busy || pending === 0) return;
        if (conflicts.size) {
            setError("Конфликт типов: сначала отклоните пересекающиеся предложения.");
            return;
        }
        const updated = proposals.map((item): Proposal =>
            item.decision === "pending" ? { ...item, decision: "accepted" } : item,
        );
        setProposals(updated);
        setAcceptedExpanded(false);
        setDownload(null);
        if (moneyPending > 0) {
            setMoneyPanel(true);
            setNotice(
                `Осталось проверить сумм: ${moneyPending}. Примите или отклоните каждую сумму перед сохранением.`,
            );
            return;
        }
        if (hasMoneyMasks) {
            setMoneyPanel(true);
            setNotice(
                "Проверьте план изменений расчётов, диаграмм и возможных повторов перед формированием файла.",
            );
            return;
        }
        goToStep("3", updated);
    }

    const previewPane = review ? (
        <XlsxPreviewPane
            originalFile={file}
            reviewSessionId={reviewSessionId.current}
            source={
                step === "1" || previewMode === "original"
                    ? file
                    : previewMode === "keys"
                      ? null
                      : currentDisplayPreview
            }
            sheets={review.sheets}
            activeSheet={activeSheet}
            onSheetChange={setActiveSheet}
            mode={previewMode}
            onMode={setPreviewMode}
            masked={
                download
                    ? { markers: currentPreview?.markers ?? {}, keys: download.keysText }
                    : currentPreview
            }
            previewError={previewMode === "keys" ? previewError : displayPreviewError}
            onRetry={() => setPreviewRetry((value) => value + 1)}
            selected={selected}
            navigationToken={moneyNavigation}
            selectionDetails={
                moneyPanel && selectedMoney ? <XlsxMoneySelection item={selectedMoney} /> : null
            }
            byCell={byCell}
            searchHits={searchHits}
            selectedSearchHit={selectedSearchHit}
            onSelect={(item) => {
                const money = review.money_review?.candidates.find(
                    (candidate) => candidate.id === item.id,
                );
                if (moneyPanel && money) {
                    selectMoney(money);
                    return;
                }
                if (item.decision === "accepted") setAcceptedExpanded(true);
                select(item);
            }}
            onSearchHitSelect={(hit) => {
                setSelectedId(null);
                setSelectedSearchHit(hit);
                setActiveSheet(hit.sheet);
            }}
            assignments={assignments}
            onAssign={(target, label) => void assignType(target, label)}
            allowedTypes={selectedTypes}
            busy={busy}
            pending={pending}
            loading={false}
            loadError={null}
            interactive
        />
    ) : (
        <XlsxPreviewPane
            originalFile={file}
            reviewSessionId={reviewSessionId.current}
            source={file}
            sheets={initialSheets}
            activeSheet={activeSheet || initialSheets[0]?.name || ""}
            onSheetChange={setActiveSheet}
            mode="original"
            onMode={() => {}}
            masked={null}
            previewError={null}
            onRetry={() => setSourceRetry((value) => value + 1)}
            selected={null}
            byCell={new Map()}
            searchHits={[]}
            selectedSearchHit={null}
            onSelect={() => {}}
            onSearchHitSelect={() => {}}
            assignments={[]}
            onAssign={() => {}}
            busy={sourceLoading}
            pending={0}
            loading={sourceLoading}
            loadError={sourceError}
            interactive={false}
        />
    );

    if (profiles.open)
        return (
            <ProfileScreen
                fileName={file.name}
                format="xlsx"
                initialChoice={profiles.draft}
                hasReview={review !== null}
                onDraft={profiles.setDraft}
                onBack={() => profiles.setOpen(false)}
                onAnalyze={(choice) => {
                    profiles.apply(choice);
                    void startReview(choice);
                }}
            />
        );

    return (
        <section className="xlsx-review" aria-label="Проверка Excel">
            {profilesEnabled ? (
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3">
                    <span className="text-muted text-sm">
                        {profiles.applied
                            ? `Профиль: ${profiles.applied.profile.name} · Категорий: ${profiles.applied.attributes.length}`
                            : "Профиль ещё не применён"}
                    </span>
                    <Button
                        variant="ghost"
                        size="sm"
                        isDisabled={busy}
                        onPress={() => profiles.setOpen(true)}
                    >
                        Изменить профиль
                    </Button>
                </div>
            ) : null}
            <Tabs
                className="flex min-h-0 flex-1 flex-col gap-3"
                selectedKey={step}
                onSelectionChange={(key) => {
                    if (key === "1" || key === "2" || key === "3") goToStep(key);
                }}
            >
                {review ? (
                    <p className="text-muted px-3 text-sm">
                        Принято:{" "}
                        {proposals.filter((item) => item.decision === "accepted").length +
                            Object.values(moneyDecisions).filter((value) => value === "accepted")
                                .length}{" "}
                        · На проверке: {pending + moneyPending} · Отклонено:{" "}
                        {proposals.filter((item) => item.decision === "rejected").length +
                            Object.values(moneyDecisions).filter((value) => value === "rejected")
                                .length}{" "}
                        · Конфликтов: {conflicts.size}
                    </p>
                ) : null}
                {conflicts.size > 0 ? (
                    <p className="text-warning px-3 text-sm" role="alert">
                        Конфликт типов: фрагменты пересекаются. Отклоните одно из пересекающихся
                        предложений перед выгрузкой.
                    </p>
                ) : null}
                <Card className="xlsx-review__step-card shrink-0">
                    <Card.Header className="xlsx-review__step-header flex flex-row flex-wrap items-center justify-between gap-3">
                        <div className="xlsx-review__step-control">
                            <Tabs.ListContainer className="xlsx-review__step-track">
                                <Tabs.List aria-label="Переход между шагами Excel">
                                    <Tabs.Tab
                                        id="1"
                                        className="xlsx-review__step-tab"
                                        isDisabled={busy && step !== "1"}
                                    >
                                        Шаг 1 <Tabs.Indicator />
                                    </Tabs.Tab>
                                    <Tabs.Tab
                                        id="2"
                                        className="xlsx-review__step-tab"
                                        isDisabled={!review || (busy && step !== "2")}
                                    >
                                        Шаг 2 <Tabs.Indicator />
                                    </Tabs.Tab>
                                    <Tabs.Tab
                                        id="3"
                                        className="xlsx-review__step-tab"
                                        isDisabled={
                                            !review ||
                                            pending > 0 ||
                                            moneyPending > 0 ||
                                            !moneyExportReady ||
                                            (busy && step !== "3")
                                        }
                                    >
                                        Шаг 3 <Tabs.Indicator />
                                    </Tabs.Tab>
                                </Tabs.List>
                            </Tabs.ListContainer>
                            {stepJump ? (
                                <span
                                    key={stepJump.id}
                                    className="xlsx-review__paw-trail"
                                    aria-hidden="true"
                                    style={{
                                        left: `${((Math.min(stepJump.from, stepJump.to) - 0.5) * 100) / 3}%`,
                                        width: `${(Math.abs(stepJump.to - stepJump.from) * 100) / 3}%`,
                                    }}
                                >
                                    {[0, 1, 2, 3, 4].map((index) => (
                                        <svg
                                            key={index}
                                            className={`xlsx-review__paw xlsx-review__paw--${index + 1}`}
                                            viewBox="0 0 24 24"
                                            fill="currentColor"
                                        >
                                            <ellipse cx="12" cy="16" rx="5" ry="4.2" />
                                            <ellipse cx="5.5" cy="8" rx="2.4" ry="3" />
                                            <ellipse cx="10.5" cy="5.7" rx="2.3" ry="3" />
                                            <ellipse cx="15.6" cy="6.4" rx="2.3" ry="3" />
                                            <ellipse cx="19.4" cy="10" rx="2.2" ry="2.8" />
                                        </svg>
                                    ))}
                                </span>
                            ) : null}
                            <span
                                className={
                                    "xlsx-review__dog-position" +
                                    (stepJump && stepJump.to < stepJump.from ? " is-backward" : "")
                                }
                                aria-hidden="true"
                                style={{ left: `${((Number(step) - 0.5) * 100) / 3}%` }}
                            >
                                <img key={step} src="/kashtanka-jump.png" alt="" />
                            </span>
                        </div>
                        <Button
                            className="review__choose-file"
                            size="sm"
                            variant="tertiary"
                            onPress={onChooseAnotherFile}
                        >
                            Выбрать другой файл
                        </Button>
                    </Card.Header>
                </Card>

                {error ? (
                    <p className="text-danger text-sm" role="alert">
                        {error}
                    </p>
                ) : null}
                {notice && step === "2" ? (
                    <p role="status" className="text-muted px-2 text-sm">
                        {notice}
                    </p>
                ) : null}

                <Tabs.Panel id="1" className="xlsx-review__stage p-0">
                    <div className="xlsx-review__layout">
                        {previewPane}
                        <Card className="min-h-0 min-w-0 overflow-auto">
                            <Card.Header>
                                <Chip
                                    className="self-start"
                                    size="sm"
                                    color="accent"
                                    variant="soft"
                                >
                                    ШАГ 1 · ПРОВЕРКА
                                </Chip>
                                <Card.Title>Проверка обезличивания</Card.Title>
                                <Card.Description>
                                    Просмотрите книгу и проверьте найденные значения в ячейках перед
                                    сохранением Excel.
                                </Card.Description>
                            </Card.Header>
                            <Card.Content className="min-w-0 flex-none">
                                {!profilesEnabled ? (
                                    <ReviewTypePicker
                                        format="xlsx"
                                        value={selectedTypes}
                                        onChange={changeTypes}
                                    />
                                ) : null}
                            </Card.Content>
                            {sourceError ? (
                                <Card.Content>
                                    <p className="text-danger text-sm" role="alert">
                                        {sourceError}
                                    </p>
                                </Card.Content>
                            ) : null}
                            {busy ? (
                                <Card.Content>
                                    {includeAmounts ? (
                                        <XlsxMoneyReview
                                            decisions={{}}
                                            selectedId={null}
                                            busy
                                            onSelect={() => {}}
                                            onDecision={() => {}}
                                        />
                                    ) : null}
                                    <ProgressBar
                                        aria-label="Ход проверки книги Excel"
                                        color="accent"
                                        size="sm"
                                        value={
                                            jobProgress &&
                                            ["detection", "archive", "completed"].includes(
                                                jobProgress.phase,
                                            )
                                                ? jobProgress.progress
                                                : undefined
                                        }
                                        isIndeterminate={
                                            !jobProgress ||
                                            !["detection", "archive", "completed"].includes(
                                                jobProgress.phase,
                                            )
                                        }
                                    >
                                        <div className="flex items-center justify-between gap-3">
                                            <Label>
                                                {jobProgress?.phase === "detection"
                                                    ? "Анализируем строки книги…"
                                                    : jobProgress?.phase === "archive"
                                                      ? "Формируем предложения…"
                                                      : jobProgress?.phase === "completed"
                                                        ? "Получаем результат проверки…"
                                                        : jobProgress?.status === "queued" ||
                                                            jobProgress?.status === "staging"
                                                          ? "Задание в очереди…"
                                                          : jobProgress?.phase === "validation"
                                                            ? "Загружаем книгу Excel…"
                                                            : "Подготавливаем проверку…"}
                                            </Label>
                                            {jobProgress &&
                                            ["detection", "archive", "completed"].includes(
                                                jobProgress.phase,
                                            ) ? (
                                                <ProgressBar.Output />
                                            ) : null}
                                        </div>
                                        <ProgressBar.Track>
                                            <ProgressBar.Fill />
                                        </ProgressBar.Track>
                                    </ProgressBar>
                                </Card.Content>
                            ) : null}
                            <Card.Footer>
                                <Button
                                    variant="primary"
                                    fullWidth
                                    isDisabled={
                                        busy ||
                                        sourceLoading ||
                                        (!profilesEnabled && !selectedTypes?.length)
                                    }
                                    onPress={() =>
                                        profilesEnabled
                                            ? profiles.setOpen(true)
                                            : void startReview()
                                    }
                                >
                                    {busy ? <Spinner size="sm" /> : null}
                                    {busy
                                        ? "Проверяем книгу…"
                                        : review
                                          ? "Вернуться к предложениям"
                                          : "Начать проверку предложений"}
                                </Button>
                            </Card.Footer>
                        </Card>
                    </div>
                </Tabs.Panel>

                <Tabs.Panel id="2" className="xlsx-review__stage p-0">
                    {review ? (
                        <div className="xlsx-review__layout">
                            {previewPane}
                            <Card className="min-h-0 min-w-0" aria-label="Найденные предложения">
                                <Card.Header className="shrink-0">
                                    <Chip
                                        className="self-start"
                                        size="sm"
                                        color="accent"
                                        variant="soft"
                                    >
                                        ШАГ 2 · ПРОВЕРКА
                                    </Chip>
                                    <Card.Title>
                                        {moneyPanel
                                            ? "Проверка денежных значений"
                                            : "Проверка найденных чувствительных данных"}
                                    </Card.Title>
                                    <Card.Description>
                                        {moneyPanel ? (
                                            "Принятые суммы будут замаскированы. Перед выгрузкой проверьте влияние на расчёты и диаграммы."
                                        ) : (
                                            <>
                                                Найдено: {proposals.length} · Осталось проверить:{" "}
                                                {pending} · По словарю:{" "}
                                                {
                                                    proposals.filter(
                                                        (item) => item.dictionary_match,
                                                    ).length
                                                }
                                            </>
                                        )}
                                    </Card.Description>
                                </Card.Header>
                                {review.money_review ? (
                                    <div className="flex gap-2 px-4 pb-2">
                                        <Button
                                            size="sm"
                                            variant={moneyPanel ? "tertiary" : "secondary"}
                                            aria-pressed={!moneyPanel}
                                            onPress={() => setMoneyPanel(false)}
                                        >
                                            <span className="xlsx-review__section-label">
                                                Маскировка данных
                                            </span>
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant={moneyPanel ? "secondary" : "tertiary"}
                                            aria-pressed={moneyPanel}
                                            onPress={openMoneyPanel}
                                        >
                                            <span className="xlsx-review__section-label">
                                                Поиск сумм
                                            </span>
                                        </Button>
                                    </div>
                                ) : null}
                                {moneyPanel ? (
                                    <XlsxMoneyReview
                                        report={review.money_review}
                                        decisions={moneyDecisions}
                                        selectedId={selectedMoney?.id ?? null}
                                        busy={busy}
                                        onSelect={selectMoney}
                                        conflicts={conflicts}
                                        onDecision={(id, decision) => {
                                            if (decision !== "pending") decideMoney([id], decision);
                                        }}
                                    />
                                ) : null}
                                <div className={moneyPanel ? "hidden" : "contents"}>
                                    <div className="px-4 pb-2">
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            aria-expanded={searchExpanded}
                                            aria-controls="xlsx-document-search"
                                            onPress={() => setSearchExpanded((value) => !value)}
                                        >
                                            <Search aria-hidden="true" />
                                            Поиск по документу
                                            {searchHits.length ? (
                                                <Chip size="sm" variant="soft">
                                                    {searchHits.length}
                                                </Chip>
                                            ) : null}
                                        </Button>
                                        {searchExpanded ? (
                                            <Card
                                                id="xlsx-document-search"
                                                className="mt-2"
                                                variant="secondary"
                                                role="region"
                                                aria-label="Поиск по документу Excel"
                                            >
                                                <Card.Header>
                                                    <Card.Title>Искать по книге</Card.Title>
                                                    <Card.Description>
                                                        Найдёт совпадения во всех листах без учёта
                                                        регистра.
                                                    </Card.Description>
                                                </Card.Header>
                                                <Card.Content className="flex flex-col gap-2">
                                                    <Input
                                                        aria-label="Искать текст по книге Excel"
                                                        placeholder="Например, Каштанов"
                                                        value={searchText}
                                                        onChange={(event) => {
                                                            setSearchText(event.target.value);
                                                            setSearchHits([]);
                                                            setSelectedSearchHit(null);
                                                            setSearchMessage("");
                                                        }}
                                                        onKeyDown={(event) => {
                                                            if (event.key === "Enter")
                                                                void runDocumentSearch();
                                                        }}
                                                    />
                                                    <Dropdown>
                                                        <Button
                                                            variant="tertiary"
                                                            aria-label={`Тип найденных совпадений. ${LABEL_CATALOGUE.find((item) => item.id === searchLabel)?.title ?? searchLabel}`}
                                                        >
                                                            <span className="truncate">
                                                                {LABEL_CATALOGUE.find(
                                                                    (item) =>
                                                                        item.id === searchLabel,
                                                                )?.title ?? searchLabel}
                                                            </span>
                                                            <NavArrowDown aria-hidden="true" />
                                                        </Button>
                                                        <Dropdown.Popover>
                                                            <Dropdown.Menu
                                                                aria-label="Тип найденных совпадений"
                                                                selectedKeys={
                                                                    new Set([searchLabel])
                                                                }
                                                                selectionMode="single"
                                                                disallowEmptySelection
                                                                onSelectionChange={(keys) => {
                                                                    if (keys === "all") return;
                                                                    const [key] = keys;
                                                                    if (key !== undefined)
                                                                        setSearchLabel(String(key));
                                                                }}
                                                            >
                                                                {LABEL_CATALOGUE.filter(
                                                                    (item) => item.id !== "amount",
                                                                ).map((item) => (
                                                                    <Dropdown.Item
                                                                        key={item.id}
                                                                        id={item.id}
                                                                        textValue={item.title}
                                                                    >
                                                                        {item.id === "person"
                                                                            ? "ФИО"
                                                                            : item.title}
                                                                    </Dropdown.Item>
                                                                ))}
                                                            </Dropdown.Menu>
                                                        </Dropdown.Popover>
                                                    </Dropdown>
                                                    <Button
                                                        variant="primary"
                                                        isDisabled={
                                                            !searchText.trim() || searchBusy
                                                        }
                                                        onPress={() => void runDocumentSearch()}
                                                    >
                                                        {searchBusy ? "Ищем…" : "Найти"}
                                                    </Button>
                                                    {searchMessage ? (
                                                        <Card.Description role="status">
                                                            {searchMessage}
                                                        </Card.Description>
                                                    ) : null}
                                                    {searchHits.length ? (
                                                        <>
                                                            <div className="flex max-h-40 flex-col gap-1 overflow-auto">
                                                                {searchHits
                                                                    .slice(0, 8)
                                                                    .map((hit) => (
                                                                        <Button
                                                                            key={`${hit.sheet}:${hit.cell}:${hit.start}:${hit.end}`}
                                                                            variant={
                                                                                selectedSearchHit ===
                                                                                hit
                                                                                    ? "secondary"
                                                                                    : "tertiary"
                                                                            }
                                                                            size="sm"
                                                                            className="justify-start truncate"
                                                                            onPress={() => {
                                                                                setSelectedId(null);
                                                                                setSelectedSearchHit(
                                                                                    hit,
                                                                                );
                                                                                setActiveSheet(
                                                                                    hit.sheet,
                                                                                );
                                                                            }}
                                                                        >
                                                                            {hit.sheet}!{hit.cell} ·{" "}
                                                                            {hit.value}
                                                                        </Button>
                                                                    ))}
                                                            </div>
                                                            {searchHits.length > 8 ? (
                                                                <Card.Description>
                                                                    Показаны первые 8 из{" "}
                                                                    {searchHits.length}; все
                                                                    совпадения подсвечены.
                                                                </Card.Description>
                                                            ) : null}
                                                            <Button
                                                                variant="primary"
                                                                fullWidth
                                                                isDisabled={searchBusy || busy}
                                                                onPress={() =>
                                                                    void maskSearchMatches()
                                                                }
                                                            >
                                                                Маскировать все совпадения (
                                                                {searchHits.length})
                                                            </Button>
                                                        </>
                                                    ) : null}
                                                </Card.Content>
                                            </Card>
                                        ) : null}
                                        {!searchExpanded && searchMessage ? (
                                            <Card
                                                className="mx-4 mb-2"
                                                variant="secondary"
                                                aria-label="Результаты поиска по книге Excel"
                                            >
                                                <Card.Content className="flex flex-col gap-2">
                                                    <Card.Description role="status">
                                                        {searchMessage}
                                                    </Card.Description>
                                                    {searchHits.length ? (
                                                        <>
                                                            <div className="flex max-h-32 flex-col gap-1 overflow-auto">
                                                                {searchHits
                                                                    .slice(0, 8)
                                                                    .map((hit) => (
                                                                        <Button
                                                                            key={`${hit.sheet}:${hit.cell}:${hit.start}:${hit.end}`}
                                                                            variant={
                                                                                selectedSearchHit ===
                                                                                hit
                                                                                    ? "secondary"
                                                                                    : "tertiary"
                                                                            }
                                                                            size="sm"
                                                                            className="justify-start truncate"
                                                                            onPress={() => {
                                                                                setSelectedId(null);
                                                                                setSelectedSearchHit(
                                                                                    hit,
                                                                                );
                                                                                setActiveSheet(
                                                                                    hit.sheet,
                                                                                );
                                                                            }}
                                                                        >
                                                                            {hit.sheet}!{hit.cell} ·{" "}
                                                                            {hit.value}
                                                                        </Button>
                                                                    ))}
                                                            </div>
                                                            {searchHits.length > 8 ? (
                                                                <Card.Description>
                                                                    Показаны первые 8 из{" "}
                                                                    {searchHits.length}; все
                                                                    совпадения подсвечены.
                                                                </Card.Description>
                                                            ) : null}
                                                            <Button
                                                                variant="primary"
                                                                fullWidth
                                                                isDisabled={searchBusy || busy}
                                                                onPress={() =>
                                                                    void maskSearchMatches()
                                                                }
                                                            >
                                                                Маскировать все совпадения (
                                                                {searchHits.length})
                                                            </Button>
                                                        </>
                                                    ) : null}
                                                </Card.Content>
                                            </Card>
                                        ) : null}
                                    </div>
                                    {accepted > 0 ? (
                                        <div className="review-accepted-stack">
                                            <AcceptedProposalsToggle
                                                count={accepted}
                                                expanded={acceptedExpanded}
                                                onToggle={toggleAccepted}
                                            />
                                        </div>
                                    ) : null}
                                    <Card.Content
                                        ref={proposalList}
                                        className="flex min-h-0 flex-col gap-2 overflow-auto p-1"
                                    >
                                        {shownProposals.map(({ item, number }) => {
                                            const active = selectedId === item.id;
                                            const status = DECISION_STATUS[item.decision];
                                            return (
                                                <Card
                                                    key={item.id}
                                                    className={
                                                        "xlsx-review__proposal shrink-0 cursor-pointer " +
                                                        (active ? "is-selected" : "")
                                                    }
                                                    variant="secondary"
                                                    onClick={(event) => {
                                                        if (
                                                            event.target instanceof Element &&
                                                            !event.target.closest("button")
                                                        )
                                                            select(item);
                                                    }}
                                                >
                                                    <Button
                                                        className="xlsx-review__select"
                                                        variant="ghost"
                                                        fullWidth
                                                        aria-expanded={active}
                                                        onPress={() => select(item)}
                                                    >
                                                        <span className="text-muted">{number}</span>
                                                        <span className="min-w-0">
                                                            <strong className="block [overflow-wrap:anywhere]">
                                                                {item.text}
                                                            </strong>
                                                            <small className="text-muted block">
                                                                {item.sheet} · {item.cell}
                                                            </small>
                                                            {(occurrenceCounts.get(
                                                                JSON.stringify([
                                                                    item.label,
                                                                    item.text,
                                                                ]),
                                                            ) ?? 0) > 1 ? (
                                                                <small className="text-muted block">
                                                                    Совпадений в книге:{" "}
                                                                    {occurrenceCounts.get(
                                                                        JSON.stringify([
                                                                            item.label,
                                                                            item.text,
                                                                        ]),
                                                                    )}{" "}
                                                                    · решение применяется ко всем
                                                                </small>
                                                            ) : null}
                                                        </span>
                                                    </Button>
                                                    <div className="flex flex-wrap gap-2">
                                                        <Chip
                                                            className="xlsx-review__type"
                                                            size="sm"
                                                            color="accent"
                                                            variant="soft"
                                                        >
                                                            {proposalLabel(item)}
                                                        </Chip>
                                                        {item.dictionary_match ? (
                                                            <Chip
                                                                size="sm"
                                                                color="accent"
                                                                variant="soft"
                                                            >
                                                                По словарю
                                                            </Chip>
                                                        ) : null}
                                                        <Chip
                                                            size="sm"
                                                            color={status.color}
                                                            variant="soft"
                                                        >
                                                            {status.text}
                                                        </Chip>
                                                    </div>
                                                    {active ? (
                                                        <div className="flex flex-wrap gap-2">
                                                            <Button
                                                                size="sm"
                                                                isDisabled={busy}
                                                                onPress={() =>
                                                                    decide(item, "accepted")
                                                                }
                                                            >
                                                                Принять
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="danger-soft"
                                                                isDisabled={busy}
                                                                onPress={() =>
                                                                    decide(item, "rejected")
                                                                }
                                                            >
                                                                Отклонить
                                                            </Button>
                                                            <Button
                                                                size="sm"
                                                                variant="secondary"
                                                                isDisabled={busy}
                                                                onPress={() =>
                                                                    setEditingId(item.id)
                                                                }
                                                            >
                                                                <EditPencil aria-hidden="true" />
                                                                Изменить фрагмент
                                                            </Button>
                                                            {item.label === "organization" ? (
                                                                <ExceptionRequestAction
                                                                    value={item.text}
                                                                    label={item.label}
                                                                    labelTitle={proposalLabel(item)}
                                                                />
                                                            ) : null}
                                                        </div>
                                                    ) : null}
                                                </Card>
                                            );
                                        })}
                                        {hasMoreCards ? (
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                className="shrink-0"
                                                onPress={() =>
                                                    setCardLimit(
                                                        (count) => count + PROPOSAL_PAGE_SIZE,
                                                    )
                                                }
                                            >
                                                Показать ещё предложения
                                            </Button>
                                        ) : null}
                                        {!proposals.length ? (
                                            <p className="text-muted text-sm">
                                                Находок нет. Книгу можно скачать без замен.
                                            </p>
                                        ) : null}
                                    </Card.Content>
                                    <Card.Footer className="shrink-0 flex-col gap-2">
                                        <Button
                                            variant="secondary"
                                            fullWidth
                                            isDisabled={pending === 0 || busy}
                                            onPress={acceptRemaining}
                                        >
                                            Принять все оставшиеся
                                        </Button>
                                        <Button
                                            fullWidth
                                            isDisabled={
                                                pending > 0 ||
                                                moneyPending > 0 ||
                                                !moneyExportReady ||
                                                busy
                                            }
                                            onPress={() => goToStep("3")}
                                        >
                                            Сформировать результат
                                        </Button>
                                    </Card.Footer>
                                </div>
                                {hasMoneyMasks && pending === 0 && moneyPending === 0 ? (
                                    <XlsxMoneyImpact
                                        report={currentImpact}
                                        error={impactError}
                                        acknowledged={impactAcknowledged}
                                        onAcknowledge={setImpactAcknowledged}
                                        onRetry={() => setImpactRetry((value) => value + 1)}
                                        onGenerate={() => goToStep("3")}
                                    />
                                ) : null}
                                {moneyPanel ? (
                                    <Card.Footer className="shrink-0 flex-col gap-2">
                                        <XlsxMoneyBulkAction
                                            key={
                                                review.analysis?.id ??
                                                review.money_review?.source_sha256
                                            }
                                            report={review.money_review}
                                            decisions={moneyDecisions}
                                            conflicts={conflicts}
                                            busy={busy}
                                            onAccept={(ids) => decideMoney(ids, "accepted")}
                                        />
                                        <Card.Description>
                                            Осталось проверить: {pending} находок и {moneyPending}{" "}
                                            сумм.
                                        </Card.Description>
                                        {pending > 0 ? (
                                            <Button
                                                fullWidth
                                                variant="tertiary"
                                                onPress={() => setMoneyPanel(false)}
                                            >
                                                Проверить остальные данные ({pending})
                                            </Button>
                                        ) : null}
                                        {pending === 0 && moneyPending === 0 && hasMoneyMasks ? (
                                            <p role="status" className="text-muted text-sm">
                                                {impactError
                                                    ? "Не удалось подготовить комплект. Повторите проверку зависимостей выше."
                                                    : !currentImpact
                                                      ? "Решения сохранены. Проверяем формулы, итоги и диаграммы перед созданием комплекта…"
                                                      : currentImpact.status === "blocked"
                                                        ? "Выгрузка заблокирована. Причины указаны в плане выше."
                                                        : !impactAcknowledged
                                                          ? "Для перехода на шаг 3 подтвердите план изменений выше."
                                                          : "Всё готово: сформируйте результат для просмотра статистики и скачивания."}
                                            </p>
                                        ) : null}
                                        <Button
                                            fullWidth
                                            isDisabled={
                                                pending > 0 ||
                                                moneyPending > 0 ||
                                                !moneyExportReady ||
                                                busy
                                            }
                                            onPress={() => goToStep("3")}
                                        >
                                            Сформировать результат
                                        </Button>
                                    </Card.Footer>
                                ) : null}
                            </Card>
                        </div>
                    ) : null}
                </Tabs.Panel>

                <Tabs.Panel id="3" className="xlsx-review__stage p-0">
                    <div className="xlsx-review__layout">
                        {previewPane}
                        <Card className="min-h-0 min-w-0 overflow-auto">
                            <Card.Header>
                                <Chip className="self-start" size="sm" variant="soft">
                                    ШАГ 3 · ИТОГОВАЯ КНИГА
                                </Chip>
                                <Card.Title>
                                    {download ? "Результат готов" : "Итоговая книга"}
                                </Card.Title>
                                {download ? (
                                    <Card.Description>
                                        Принято: {accepted} · отклонено:{" "}
                                        {proposalGroups.rejected.length}. Подсветка в предпросмотре
                                        останется только на экране.
                                    </Card.Description>
                                ) : null}
                            </Card.Header>
                            <Card.Content className="flex flex-col gap-3">
                                {download ? (
                                    <AppliedTypesSummary
                                        counts={
                                            download.bundle.manifest.statistics.occurrences_by_label
                                        }
                                    />
                                ) : null}
                                {download ? (
                                    <ReviewQualitySummary
                                        proposals={[
                                            ...proposals,
                                            ...(review?.money_review?.candidates ?? []).map(
                                                (item) =>
                                                    moneyPreviewProposal(
                                                        item,
                                                        moneyDecisions[item.id] ?? "pending",
                                                    ),
                                            ),
                                        ]}
                                    />
                                ) : null}
                                {busy ? (
                                    <ReviewPreparationProgress
                                        label={
                                            download
                                                ? "Готовим книгу к печати…"
                                                : "Формируем результат…"
                                        }
                                    />
                                ) : !download ? (
                                    <Button onPress={() => void exportAccepted()}>
                                        Повторить формирование
                                    </Button>
                                ) : null}
                                {selectedTypes?.includes("organization") ? (
                                    <p className="text-warning text-sm">
                                        Названия листов Excel не проверяются и не меняются.
                                    </p>
                                ) : null}
                                <p className="text-foreground text-sm">
                                    YAML содержит исходные данные для восстановления. Не передавайте
                                    его вместе с замаскированным XLSX
                                </p>
                                <ReviewResultActions
                                    format="XLSX"
                                    ready={download !== null && !busy}
                                    hasKeys={Boolean(download?.bundle.keys.size)}
                                    hasArchive={download !== null}
                                    showingResult={previewMode === "result"}
                                    onDownloadDocument={downloadDocument}
                                    onDownloadKeys={() => {
                                        if (download)
                                            downloadBlob(
                                                download.bundle.keys,
                                                download.bundle.keysName,
                                            );
                                    }}
                                    onDownloadArchive={() => {
                                        if (download)
                                            downloadBlob(
                                                download.archive,
                                                file.name.replace(/\.xls[xm]$/i, " (комплект).zip"),
                                            );
                                    }}
                                    onPrint={printResult}
                                    onEmail={emailResult}
                                />
                            </Card.Content>
                        </Card>
                    </div>
                </Tabs.Panel>
            </Tabs>
            <div
                ref={printHost}
                className="pointer-events-none fixed inset-0 size-px overflow-hidden opacity-0"
                aria-hidden="true"
            />
            {editing ? (
                <XlsxRangeEditor
                    key={editing.id}
                    value={editing.value}
                    range={editing}
                    neighbors={(byCell.get(cellKey(editing.sheet, editing.cell)) ?? []).filter(
                        (item) => item.id !== editing.id,
                    )}
                    onSave={(range) => saveRange(editing, range)}
                    onClose={() => setEditingId(null)}
                />
            ) : null}
        </section>
    );
}
