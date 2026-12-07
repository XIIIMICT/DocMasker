"use client";

import { Button, Card, Chip, Label, ProgressBar, Spinner, Tabs } from "@heroui/react";
import { EditPencil } from "iconoir-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { waitForJob, type JobAccepted, type JobStatus } from "@/shared/api/jobs";
import { unpackMaskArchive, type MaskedBundle } from "@/shared/api/mask-archive";

import { AcceptedProposalsToggle } from "./accepted-proposals-toggle";
import type { TextRange } from "./corrections";
import { ExceptionRequestAction } from "./exception-request-action";
import { openReviewEmail } from "./review-email";
import { ReviewQualitySummary } from "./review-quality-summary";
import { ReviewResultActions } from "./review-result-actions";
import { XlsxMoneyReview, moneyPreviewProposal, type MoneyItem } from "./xlsx-money-review";
import { XlsxPreviewPane } from "./xlsx-preview-pane";
import { printXlsx } from "./xlsx-print";
import { XlsxRangeEditor } from "./xlsx-range-editor";
import {
    axisTitle,
    cellKey,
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
type Download = { bundle: MaskedBundle; archive: Blob };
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

async function postWorkbook(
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
    } = {},
): Promise<Response> {
    const form = new FormData();
    form.append("file", file, file.name);
    const { decisions, assignments, preview, masked, decorate, asyncReview } = options;
    if (assignments?.length) form.append("assignments", JSON.stringify(assignments));
    if (preview) form.append("preview", "true");
    if (masked) form.append("masked", "true");
    if (decorate === false) form.append("decorate", "false");
    if (asyncReview) form.append("async_review", "true");
    if (decisions) {
        form.append(
            "decisions",
            JSON.stringify(decisions.map(({ id, decision, range }) => ({ id, decision, range }))),
        );
    }
    const response = await fetch(path, { method: "POST", body: form, signal });
    if (!response.ok) {
        throw new Error((await response.json().catch(() => null))?.detail ?? failureMessage);
    }
    return response;
}

export function XlsxReviewWorkspace({
    file,
    onChooseAnotherFile,
}: {
    file: File;
    onChooseAnotherFile: () => void;
}) {
    const [step, setStep] = useState<Step>("1");
    const [moneyPanel, setMoneyPanel] = useState(false);
    const [moneyDecisions, setMoneyDecisions] = useState<Record<string, Decision>>({});
    const [selectedMoney, setSelectedMoney] = useState<MoneyItem | null>(null);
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
    const [error, setError] = useState<string | null>(null);
    const [download, setDownload] = useState<Download | null>(null);
    const request = useRef<AbortController | null>(null);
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
        setStep("1");
        setReview(null);
        setMoneyPanel(false);
        setMoneyDecisions({});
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
        setError(null);
        setBusy(false);
        setJobProgress(null);
        return () => request.current?.abort();
    }, [file]);

    useEffect(() => {
        const controller = new AbortController();
        setSourceLoading(true);
        setSourceError(null);
        postWorkbook(
            "/api/preview-xlsx",
            file,
            controller.signal,
            "Не удалось прочитать книгу Excel.",
        )
            .then((response) => response.json() as Promise<{ sheets: SheetPreview[] }>)
            .then((data) => {
                if (!controller.signal.aborted) {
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
    // Accepted and pending spans have identical provisional replacements.
    const previewVersion = useMemo(
        () =>
            JSON.stringify([
                assignments,
                proposals.map(({ id, decision, range }) => [id, decision === "rejected", range]),
            ]),
        [assignments, proposals],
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
        const visibleItems = moneyPanel
            ? (review?.money_review?.candidates ?? [])
                  .filter((item) => !item.hidden)
                  .map((item) => moneyPreviewProposal(item, moneyDecisions[item.id] ?? "pending"))
            : proposals;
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
            postWorkbook("/api/apply-xlsx-review", file, controller.signal, fallback, {
                decisions: proposals,
                assignments,
                preview: true,
            })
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
            postWorkbook("/api/preview-xlsx-review", file, controller.signal, fallback, {
                decisions: proposals,
                assignments,
                masked: true,
                decorate: false,
            })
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
        setPreviewMode("original");
        if (!item.hidden) setActiveSheet(item.sheet);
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

    async function startReview() {
        if (review) {
            setStep("2");
            return;
        }
        const fallback = "Не удалось проверить Excel.";
        await runRequest(fallback, async (signal) => {
            setJobProgress(null);
            const response = await postWorkbook("/api/review-xlsx", file, signal, fallback, {
                asyncReview: true,
                assignments,
            });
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
            setReview(data);
            setProposals(
                data.proposals.map((item) => ({
                    ...item,
                    origin: "automatic",
                    manuallyCorrected: false,
                })),
            );
            setSelectedId(data.proposals[0]?.id ?? null);
            setActiveSheet(data.proposals[0]?.sheet ?? data.sheets[0]?.name ?? "");
            setStep("2");
        });
    }

    async function assignType(target: XlsxTarget, label: string | null) {
        if (busy) return;
        const next = assignments.filter((item) => !sameAxis(item, target));
        if (label) next.push({ ...target, label });
        const fallback = "Не удалось назначить тип данным Excel.";
        await runRequest(fallback, async (signal) => {
            const response = await postWorkbook("/api/review-xlsx", file, signal, fallback, {
                assignments: next,
            });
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
            setReview(data);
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

    async function exportAccepted(decisions = proposals) {
        const fallback = "Не удалось сформировать Excel.";
        await runRequest(fallback, async (signal) => {
            const response = await postWorkbook("/api/apply-xlsx-review", file, signal, fallback, {
                decisions,
                assignments,
            });
            const archive = await response.blob();
            const bundle = await unpackMaskArchive(archive);
            if (!signal.aborted) setDownload({ archive, bundle });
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
        if (next === "3" && decisions.some((item) => item.decision === "pending")) return;
        setError(null);
        setStep(next);
        if (next === "3") {
            setPreviewMode("result");
            if (!download || decisions !== proposals) void exportAccepted(decisions);
        }
    }

    function acceptRemaining() {
        if (busy || pending === 0) return;
        const updated = proposals.map((item): Proposal =>
            item.decision === "pending" ? { ...item, decision: "accepted" } : item,
        );
        setProposals(updated);
        setAcceptedExpanded(false);
        setDownload(null);
        goToStep("3", updated);
    }

    const previewPane = review ? (
        <XlsxPreviewPane
            originalFile={file}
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
            masked={currentPreview}
            previewError={previewMode === "keys" ? previewError : displayPreviewError}
            onRetry={() => setPreviewRetry((value) => value + 1)}
            selected={selected}
            byCell={byCell}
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
            assignments={assignments}
            onAssign={(target, label) => void assignType(target, label)}
            busy={busy}
            pending={pending}
            loading={false}
            loadError={null}
            interactive
        />
    ) : (
        <XlsxPreviewPane
            originalFile={file}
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
            onSelect={() => {}}
            assignments={[]}
            onAssign={() => {}}
            busy={sourceLoading}
            pending={0}
            loading={sourceLoading}
            loadError={sourceError}
            interactive={false}
        />
    );

    return (
        <section className="xlsx-review" aria-label="Проверка Excel">
            <Tabs
                className="flex min-h-0 flex-1 flex-col gap-3"
                selectedKey={step}
                onSelectionChange={(key) => {
                    if (key === "1" || key === "2" || key === "3") goToStep(key);
                }}
            >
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
                                            !review || pending > 0 || (busy && step !== "3")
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
                            {sourceError ? (
                                <Card.Content>
                                    <p className="text-danger text-sm" role="alert">
                                        {sourceError}
                                    </p>
                                </Card.Content>
                            ) : null}
                            {busy ? (
                                <Card.Content>
                                    <XlsxMoneyReview
                                        decisions={{}}
                                        selectedId={null}
                                        busy
                                        onSelect={() => {}}
                                        onDecision={() => {}}
                                    />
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
                                    isDisabled={busy || sourceLoading}
                                    onPress={() => void startReview()}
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
                                            "Отдельное ревью: без маскирования и изменения книги."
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
                                <div className="flex gap-2 px-4 pb-2">
                                    <Button
                                        size="sm"
                                        variant={moneyPanel ? "tertiary" : "secondary"}
                                        aria-pressed={!moneyPanel}
                                        onPress={() => setMoneyPanel(false)}
                                    >
                                        Маскировка данных
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant={moneyPanel ? "secondary" : "tertiary"}
                                        aria-pressed={moneyPanel}
                                        onPress={() => setMoneyPanel(true)}
                                    >
                                        Поиск сумм
                                    </Button>
                                </div>
                                {moneyPanel ? (
                                    <XlsxMoneyReview
                                        report={review.money_review}
                                        decisions={moneyDecisions}
                                        selectedId={selectedMoney?.id ?? null}
                                        busy={busy}
                                        onSelect={selectMoney}
                                        onDecision={(id, decision) => {
                                            if (!busy)
                                                setMoneyDecisions((current) => ({
                                                    ...current,
                                                    [id]: decision,
                                                }));
                                        }}
                                    />
                                ) : null}
                                <div className={moneyPanel ? "hidden" : "contents"}>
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
                                            isDisabled={pending > 0 || busy}
                                            onPress={() => goToStep("3")}
                                        >
                                            Сформировать результат
                                        </Button>
                                    </Card.Footer>
                                </div>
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
                                {download ? <ReviewQualitySummary proposals={proposals} /> : null}
                                {busy ? (
                                    <p className="flex items-center gap-2 text-sm" role="status">
                                        <Spinner size="sm" />
                                        {download
                                            ? "Готовим книгу к печати…"
                                            : "Формируем результат…"}
                                    </p>
                                ) : !download ? (
                                    <Button onPress={() => void exportAccepted()}>
                                        Повторить формирование
                                    </Button>
                                ) : null}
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
                                                file.name.replace(/\.xlsx$/i, " (комплект).zip"),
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
