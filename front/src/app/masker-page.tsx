"use client";

import { Avatar, Button } from "@heroui/react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { ProfileSummary } from "@/features/masking-profiles/profile-summary";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import { ACCEPT_BY_FORMAT, RECOVERY_ACCEPT } from "@/features/masking/document-formats";
import { FormatEntry, FormatMenu } from "@/features/masking/format-menu";
import { JobProgress } from "@/features/masking/job-progress";
import { downloadBlob } from "@/features/masking/result-download";
import { TextFileReview } from "@/features/masking/text-file-review";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { officeFeatures, uploadOfficeBatch, type OfficeKind } from "@/features/office/api";
import { BatchReport } from "@/features/office/batch-report";
import { OfficeReview } from "@/features/office/office-review";
import { useOfficeReview } from "@/features/office/use-office-review";
import { pdfFeatures, type PdfTarget } from "@/features/pdf/api";
import { usePdfReview } from "@/features/pdf/use-pdf-review";
import { PdfWorkspace } from "@/features/pdf/workspace";
import { ProfileModal } from "@/features/profile/profile-modal";
import { openKeys, protectKeys } from "@/features/protection/crypto";
import { PasswordDialog, usePasswordPrompt } from "@/features/protection/password-dialog";
import {
    ProtectionProfileChoice,
    strongerProfile,
    type ProtectionAvailability,
    type ProtectionProfile,
} from "@/features/protection/profile";
import { QueueDashboard } from "@/features/queue/queue-dashboard";
import type { BatchAccepted } from "@/shared/api/generated/openapi";
import { useApplyProfileTheme } from "@/shared/hooks/use-apply-profile-theme";
import type { ThemePreference } from "@/shared/theme-preference";
import { Brand } from "@/shared/ui/brand";
import { DemaskInputPane, MaskInputPane } from "@/shared/ui/input-panes";
import { MaskResultPane, UnmaskResultPane } from "@/shared/ui/result-panes";
import { SupportButton } from "@/shared/ui/support-button";

export function MaskerPage({
    supportMail,
    userName = "",
    userEmail = "",
    userTheme = "system",
}: {
    supportMail: string;
    userName?: string;
    userEmail?: string;
    userTheme?: ThemePreference;
}) {
    const passwords = usePasswordPrompt();
    const askOpenPassword = useCallback(() => passwords.ask({ action: "open" }), [passwords.ask]);
    const unlockKeys = useCallback(
        (file: File) => openKeys(file, askOpenPassword),
        [askOpenPassword],
    );
    const [protection, setProtection] = useState<ProtectionProfile>("basic");
    const w = useMaskerWorkflow(unlockKeys, askOpenPassword, protection);
    const office = useOfficeReview();
    const pdf = usePdfReview();
    const [pdfTarget, setPdfTarget] = useState<PdfTarget>("pdf");
    const [pdfReady, setPdfReady] = useState<
        ({ mask: boolean; convert: boolean } & ProtectionAvailability) | null
    >(null);
    const [pdfStarting, setPdfStarting] = useState(false);
    const pdfResumeHandled = useRef(false);
    const [queueOpen, setQueueOpen] = useState(false);
    const [switchToOffice, setSwitchToOffice] = useState(false);
    const [switchToPdf, setSwitchToPdf] = useState(false);
    const [batchBusy, setBatchBusy] = useState(false);
    const [batchError, setBatchError] = useState("");
    const [batchResult, setBatchResult] = useState<BatchAccepted | null>(null);
    const batchRequest = useRef<AbortController | null>(null);
    const [features, setFeatures] = useState<Record<
        OfficeKind | ProtectionProfile,
        boolean
    > | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        const load = () =>
            void officeFeatures(controller.signal)
                .then(setFeatures)
                .catch(() => {});
        load();
        const timer = setInterval(load, 5000);
        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, []);
    useEffect(() => {
        const controller = new AbortController();
        const load = () =>
            void pdfFeatures(controller.signal)
                .then(setPdfReady)
                .catch(() => {});
        load();
        const timer = setInterval(load, 5000);
        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, []);
    const officeFile = w.preview
        ? w.format === "office"
            ? w.previewFile
            : undefined
        : w.selectedFile;
    const batchFile = w.format === "batch" ? w.previewFile : undefined;
    const pdfFile = w.format === "pdf" ? w.previewFile : undefined;
    useEffect(() => {
        setBatchError("");
        setBatchResult(null);
        return () => batchRequest.current?.abort();
    }, [batchFile]);
    const officeFormat =
        w.preview?.extension === "xlsx" || w.preview?.extension === "xlsm" ? "xlsx" : "docx";
    const recoveryPdf = !w.inMaskMode && !!w.selectedFile && /\.pdf$/i.test(w.selectedFile.name);
    const availableProtection: ProtectionAvailability =
        (w.inMaskMode && w.format === "pdf") || recoveryPdf
            ? {
                  basic: !!pdfReady?.basic,
                  enhanced: !!pdfReady?.enhanced,
                  strict: !!pdfReady?.strict,
              }
            : officeFile || batchFile || (!w.inMaskMode && !!w.recoveryArchive)
              ? {
                    basic: !!features?.basic,
                    enhanced: !!features?.enhanced,
                    strict: !!features?.strict,
                }
              : { basic: true, enhanced: !!features?.enhanced, strict: !!features?.strict };
    const officeSupported = !!features?.[protection];
    const inOfficeReview =
        !!office.document && office.visible && w.inMaskMode && w.format === "office";
    const inPdfReview =
        pdf.visible &&
        w.inMaskMode &&
        w.format === "pdf" &&
        (!!pdf.reviewId || !!pdf.active || pdf.busy);
    const reviewTrigger = useRef<HTMLButtonElement>(null);
    const returnToReviewTrigger = useRef(false);
    const officeReturnRef = useRef<HTMLButtonElement>(null);
    const officeAnalyzeRef = useRef<HTMLButtonElement>(null);
    const returnToOfficeTrigger = useRef(false);
    const reviewing =
        !!w.textReview && !!w.reviewDraft && w.inMaskMode && w.format === "office" && !w.preview;
    const profiles = useProfileSetup(
        w.format === "pdf" ? "pdf" : officeFile || batchFile ? officeFormat : "text",
        w.inMaskMode,
        pdf.review?.profile_snapshot ?? w.resumedProfile,
    );
    useEffect(() => {
        if (pdfResumeHandled.current || !pdf.visible || !w.inMaskMode) return;
        pdfResumeHandled.current = true;
        if (w.format !== "pdf") w.selectFormat("pdf");
    }, [pdf.visible, w.inMaskMode, w.format]);
    useEffect(() => {
        if (!switchToOffice || !w.inMaskMode || w.busy) return;
        if (w.format !== "office") w.selectFormat("office");
        setSwitchToOffice(false);
    }, [switchToOffice, w.inMaskMode, w.format, w.busy]);
    useEffect(() => {
        if (!switchToPdf || !w.inMaskMode || w.busy) return;
        if (w.format !== "pdf") w.selectFormat("pdf");
        setSwitchToPdf(false);
    }, [switchToPdf, w.inMaskMode, w.format, w.busy]);

    async function openQueuedOffice(id: string) {
        if (w.busy || office.busy) return false;
        const opened = await office.openById(id);
        if (opened) {
            profiles.close();
            if (!w.inMaskMode) w.onModeChange("mask");
            setSwitchToOffice(true);
            setQueueOpen(false);
        }
        return opened;
    }

    async function openQueuedPdf(id: string, target: "pdf" | "docx") {
        if (w.busy || office.busy || pdf.busy || pdf.active) return false;
        const opened = await pdf.openById(id, target);
        if (opened) {
            profiles.close();
            if (!w.inMaskMode) w.onModeChange("mask");
            setSwitchToPdf(true);
            setQueueOpen(false);
        }
        return opened;
    }

    async function downloadProtectedKeys() {
        if (!w.canDownloadKeys) return;
        try {
            const minimum = strongerProfile(protection, w.resultProtection) === "strict" ? 12 : 8;
            const password = await passwords.ask({ action: "protect", minimum });
            const blob = w.maskedFile?.keys ?? new Blob([w.keys], { type: "application/yaml" });
            const name =
                w.maskedFile?.keysName ?? `${w.textBaseName ?? "текст"} (ключи демаскировки).yaml`;
            downloadBlob(await protectKeys(blob, password, minimum), name);
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError"))
                w.update({ error: "Не удалось защитить ключи. Скачивание отменено." });
        }
    }

    async function startPdfReview(existing?: ProfileSnapshot) {
        if (!pdfFile || pdfStarting || pdf.busy || pdf.active) return;
        if (!pdfReady?.[protection]) return;
        if (
            protection === "strict" &&
            !window.confirm("Для анализа будет использован одноразовый обработчик. Продолжить?")
        )
            return;
        setPdfStarting(true);
        try {
            const profile =
                pdfTarget === "pdf" ? (existing ?? (await profiles.resolveSnapshot())) : null;
            await pdf.start(pdfFile, pdfTarget, profile, protection);
        } catch (error) {
            w.update({
                error: error instanceof Error ? error.message : "Не удалось проверить профиль.",
            });
        } finally {
            setPdfStarting(false);
        }
    }

    async function handoffPdf(blob: Blob, format: "docx" | "xlsx", handoff?: unknown) {
        if (!profiles.choice || !profiles.catalogue)
            throw new Error("Выберите профиль маскировки.");
        const { validateProfileChoice } = await import("@/features/masking-profiles/api");
        const choice = await validateProfileChoice(
            profiles.choice,
            format,
            profiles.catalogue.registry_version,
        );
        const file = new File([blob], `распознанный.${format}`, {
            type: "application/octet-stream",
        });
        const nextProtection = strongerProfile(protection, pdf.protection);
        if (
            nextProtection === "strict" &&
            !window.confirm(
                "Для маскировки будет использован одноразовый обработчик Office. Продолжить?",
            )
        )
            return;
        pdf.close();
        w.selectFormat("office");
        await office.start(file, choice.snapshot, nextProtection, handoff);
    }

    async function startBatch(existing?: ProfileSnapshot) {
        if (!batchFile || !profiles.choice || batchBusy || !availableProtection[protection]) return;
        if (
            protection === "strict" &&
            !window.confirm(
                "Каждому файлу понадобится отдельный одноразовый обработчик. Продолжить?",
            )
        )
            return;
        const controller = new AbortController();
        batchRequest.current = controller;
        setBatchBusy(true);
        setBatchError("");
        setBatchResult(null);
        try {
            const snapshot = existing ?? (await profiles.resolveSnapshot());
            controller.signal.throwIfAborted();
            const report = await uploadOfficeBatch(
                batchFile,
                snapshot,
                controller.signal,
                protection,
            );
            if (!controller.signal.aborted) setBatchResult(report);
        } catch (cause) {
            if (!controller.signal.aborted)
                setBatchError(
                    cause instanceof Error ? cause.message : "Не удалось загрузить пакет.",
                );
        } finally {
            if (batchRequest.current === controller) {
                batchRequest.current = null;
                setBatchBusy(false);
            }
        }
    }
    function startOffice(existing?: ProfileSnapshot) {
        if (!officeFile || !profiles.choice || office.busy || !officeSupported) return;
        if (
            protection === "strict" &&
            !window.confirm("Для анализа будет использован одноразовый обработчик. Продолжить?")
        )
            return;
        void (existing ? Promise.resolve(existing) : profiles.resolveSnapshot())
            .then((snapshot) => office.start(officeFile, snapshot, protection))
            .catch((cause: unknown) =>
                w.update({
                    error: cause instanceof Error ? cause.message : "Не удалось проверить профиль.",
                }),
            );
    }
    const profileAction =
        profiles.enabled && !w.activeJob ? (
            <ProfileSummary
                trigger={profiles.trigger}
                catalogue={profiles.catalogue}
                choice={profiles.choice}
                error={profiles.error}
                busy={w.busy || office.busy || batchBusy || pdf.busy || !!pdf.active}
                onConfigure={profiles.configure}
            />
        ) : null;
    function closeReview() {
        returnToReviewTrigger.current = true;
        w.update({ reviewDraft: null });
    }
    function closeOfficeReview() {
        returnToOfficeTrigger.current = true;
        office.close();
    }
    async function cancelOfficeReview() {
        returnToOfficeTrigger.current = true;
        await office.cancel();
    }
    useEffect(() => {
        if (reviewing || !returnToReviewTrigger.current) return;
        returnToReviewTrigger.current = false;
        reviewTrigger.current?.focus();
    }, [reviewing]);
    useEffect(() => {
        if (inOfficeReview || !returnToOfficeTrigger.current) return;
        returnToOfficeTrigger.current = false;
        (officeReturnRef.current ?? officeAnalyzeRef.current)?.focus();
    }, [inOfficeReview]);
    const [isProfileOpen, setProfileOpen] = useState(false);
    const [profileTheme, setProfileTheme] = useState<ThemePreference>(userTheme);
    useApplyProfileTheme(profileTheme);

    const displayName = userName.trim() || userEmail;
    const nameInitials = userName
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part.slice(0, 1))
        .join("")
        .toUpperCase();
    const initials = nameInitials || userEmail.slice(0, 1).toUpperCase() || "?";

    return (
        <div className="app-shell">
            <header className="app-header app-header--upload">
                <Brand
                    mode={w.mode}
                    onModeChange={(mode) => {
                        if (profiles.open && mode !== w.mode) profiles.close();
                        w.onModeChange(mode);
                    }}
                />
                {w.inMaskMode &&
                !queueOpen &&
                !reviewing &&
                !profiles.open &&
                !inOfficeReview &&
                !inPdfReview ? (
                    <FormatMenu
                        value={w.format}
                        onChange={w.selectFormat}
                        disabled={w.busy || office.busy || batchBusy || pdf.busy || pdfStarting}
                    />
                ) : null}
                <div className="app-header__end">
                    <Button variant="ghost" onPress={() => setQueueOpen((open) => !open)}>
                        Очередь
                    </Button>
                    <Button
                        className="profile-pill"
                        variant="ghost"
                        onPress={() => setProfileOpen(true)}
                    >
                        <Avatar className="profile-pill__avatar">
                            <Avatar.Fallback>{initials}</Avatar.Fallback>
                        </Avatar>
                        <span className="profile-pill__copy">
                            <strong>{displayName}</strong>
                            <small>{userEmail}</small>
                        </span>
                    </Button>
                    <SupportButton supportMail={supportMail} variant="tertiary" />
                </div>
            </header>

            <ProfileModal
                email={userEmail}
                isOpen={isProfileOpen}
                name={userName}
                onOpenChange={setProfileOpen}
                onThemeSaved={setProfileTheme}
                theme={profileTheme}
            />
            <PasswordDialog
                request={passwords.request}
                cancel={passwords.cancel}
                submit={passwords.submit}
            />

            <main className="masker-body">
                {!queueOpen && !profiles.open ? (
                    <ProtectionProfileChoice
                        value={protection}
                        onChange={setProtection}
                        available={availableProtection}
                        disabled={w.busy || office.busy || batchBusy || pdf.busy || !!pdf.active}
                    />
                ) : null}
                {!queueOpen && w.jobProgress ? <JobProgress status={w.jobProgress} /> : null}
                {!queueOpen && w.recoveryProgress ? (
                    <div className="job-progress" role="status">
                        <span>
                            {w.recoveryProgress.kind === "pairs"
                                ? `Восстановлено пар: ${w.recoveryProgress.done} из ${w.recoveryProgress.total || "…"}`
                                : `Восстановление ${w.recoveryProgress.kind === "pdf" ? "PDF" : "документа"}: ${w.recoveryProgress.done}%`}
                        </span>
                        <Button
                            size="sm"
                            variant="tertiary"
                            onPress={() => void w.cancelBatchRecovery()}
                        >
                            Отменить
                        </Button>
                    </div>
                ) : null}
                {queueOpen ? (
                    <QueueDashboard
                        onBack={() => setQueueOpen(false)}
                        onOpenOffice={openQueuedOffice}
                        onOpenPdf={openQueuedPdf}
                        onDeleteOffice={office.forget}
                        onDeletePdf={pdf.forget}
                        onClearOffice={() => {
                            if (office.document) office.forget(office.document.id);
                        }}
                        onClearPdf={() => pdf.forget()}
                        requestPassword={(minimum) => passwords.ask({ action: "protect", minimum })}
                        protection={protection}
                        workspaceBusy={w.busy || office.busy || pdf.busy || !!pdf.active}
                    />
                ) : profiles.open && profiles.catalogue && profiles.choice ? (
                    <ProfileScreen
                        catalogue={profiles.catalogue}
                        initialChoice={profiles.choice}
                        fileName={
                            officeFile?.name ??
                            batchFile?.name ??
                            pdfFile?.name ??
                            (w.textBaseName !== null
                                ? w.textBaseName + ".txt"
                                : w.maskEnabled
                                  ? "Введённый текст"
                                  : "Выбор для следующего документа")
                        }
                        configureOnly={
                            (!w.maskEnabled && !officeFile && !batchFile && !pdfFile) ||
                            (!!officeFile && !officeSupported)
                        }
                        hasReview={!!office.document || (w.stats !== null && w.maskEnabled)}
                        onBack={profiles.close}
                        onAnalyze={async (choice) => {
                            profiles.apply(choice);
                            if (pdfFile) await startPdfReview(choice.snapshot);
                            else if (batchFile) await startBatch(choice.snapshot);
                            else if (officeFile) {
                                if (officeSupported) startOffice(choice.snapshot);
                            } else if (w.maskEnabled)
                                await w.handleProfileMask(async () => choice.snapshot);
                        }}
                    />
                ) : inPdfReview ? (
                    <PdfWorkspace
                        key={pdf.reviewId ?? "pending"}
                        pdf={pdf}
                        onHandoff={handoffPdf}
                        protection={protection}
                        requestPassword={(minimum) => passwords.ask({ action: "protect", minimum })}
                    />
                ) : inOfficeReview && office.document ? (
                    <OfficeReview
                        document={office.document}
                        busy={office.busy}
                        error={office.error}
                        onSave={office.save}
                        onConfirm={async (allowNoMatches) => {
                            if (
                                office.document?.processing_profile === "strict" &&
                                !window.confirm(
                                    "Для подтверждения будет использован одноразовый обработчик. Продолжить?",
                                )
                            )
                                return;
                            await office.confirm(allowNoMatches);
                        }}
                        onClose={closeOfficeReview}
                        onCancel={cancelOfficeReview}
                        protection={protection}
                        requestPassword={(minimum) => passwords.ask({ action: "protect", minimum })}
                    />
                ) : w.format !== "office" || w.preview ? (
                    <FormatEntry
                        format={w.format}
                        preview={w.preview}
                        error={
                            w.formatError ??
                            (w.format === "batch"
                                ? batchError
                                : w.format === "pdf"
                                  ? pdf.error
                                  : office.error)
                        }
                        drag={w.drag}
                        choose={w.chooseFiles}
                        remove={w.clearPreview}
                        profileAction={profileAction}
                        onAnalyze={
                            w.format === "pdf"
                                ? () => void startPdfReview()
                                : w.format === "batch"
                                  ? () => void startBatch()
                                  : startOffice
                        }
                        available={
                            w.format === "pdf"
                                ? !!pdfFile &&
                                  !!pdfReady?.[protection] &&
                                  (pdfTarget === "pdf" ? !!profiles.choice : true)
                                : w.format === "batch"
                                  ? !!batchFile &&
                                    !!availableProtection[protection] &&
                                    !!profiles.choice &&
                                    !batchResult?.items.some((item) => item.status === "accepted")
                                  : !!officeFile && !!profiles.choice && officeSupported
                        }
                        busy={w.busy || office.busy || batchBusy || pdf.busy || pdfStarting}
                        pdfTarget={pdfTarget}
                        onPdfTargetChange={setPdfTarget}
                        pdfResume={
                            pdf.reviewId || pdf.active ? (
                                <Button variant="tertiary" onPress={pdf.open}>
                                    Вернуться к проверке PDF
                                </Button>
                            ) : null
                        }
                        batchReport={
                            batchResult ? (
                                <BatchReport
                                    report={batchResult}
                                    onQueue={() => setQueueOpen(true)}
                                    onOpen={openQueuedOffice}
                                />
                            ) : null
                        }
                        analyzeRef={officeAnalyzeRef}
                        back={() => {
                            if (w.format === "office") w.clearPreview();
                            else w.selectFormat("office");
                        }}
                    />
                ) : reviewing && w.reviewDraft ? (
                    <TextFileReview
                        input={w.input}
                        fileName={w.textBaseName === null ? null : w.textBaseName + ".txt"}
                        draft={w.reviewDraft}
                        onDraftChange={(reviewDraft) => w.update({ reviewDraft })}
                        onApply={w.applyTextReview}
                        onClose={closeReview}
                    />
                ) : (
                    <div className="editor-grid">
                        {w.inMaskMode ? (
                            <MaskInputPane
                                textName={w.textBaseName}
                                textFile={w.textFile}
                                profileAction={
                                    <>
                                        {profileAction}
                                        {w.selectedFile ? (
                                            <p className="office-review__hint">
                                                При обработке будут удалены комментарии и история
                                                изменений.
                                            </p>
                                        ) : null}
                                        {office.document ? (
                                            <Button
                                                ref={officeReturnRef}
                                                size="sm"
                                                variant="tertiary"
                                                onPress={office.open}
                                            >
                                                Вернуться к проверке документа
                                            </Button>
                                        ) : null}
                                        {office.error ? (
                                            <p role="alert" className="office-review__error">
                                                {office.error}
                                            </p>
                                        ) : null}
                                    </>
                                }
                                reviewAction={
                                    w.textReview ? (
                                        <Button
                                            ref={reviewTrigger}
                                            size="sm"
                                            variant={w.needsTextReview ? "primary" : "secondary"}
                                            onPress={() => w.update({ reviewDraft: w.textReview })}
                                        >
                                            {w.textBaseName !== null && w.textReview.confirmed
                                                ? "Вернуться к рецензии"
                                                : "Проверить замены"}
                                        </Button>
                                    ) : null
                                }
                                input={w.input}
                                inputTextRef={w.inputTextRef}
                                sourceDocRef={w.sourceDocRef}
                                selectedFile={w.selectedFile}
                                inFileMode={w.inFileMode}
                                busy={w.busy || office.busy}
                                maskEnabled={
                                    w.maskEnabled &&
                                    !office.busy &&
                                    (officeFile
                                        ? officeSupported
                                        : availableProtection[protection]) &&
                                    (!profiles.enabled || !!profiles.choice)
                                }
                                activeJob={w.activeJob !== null}
                                drag={w.drag}
                                onTextChange={w.onTextChange}
                                onFileActionPress={w.onMaskFileActionPress}
                                onMask={() => {
                                    if (officeFile) startOffice();
                                    else if (!profiles.enabled) void w.handleMask();
                                    else if (profiles.choice)
                                        void w.handleProfileMask(profiles.resolveSnapshot);
                                }}
                            />
                        ) : (
                            <DemaskInputPane
                                input={w.input}
                                inputTextRef={w.inputTextRef}
                                sourceDocRef={w.sourceDocRef}
                                selectedFile={w.selectedFile}
                                recoveryArchive={w.recoveryArchive}
                                inFileMode={w.inFileMode}
                                busy={w.busy}
                                unmaskEnabled={w.unmaskEnabled && availableProtection[protection]}
                                activeJob={w.activeJob !== null}
                                keysInvalid={w.keysInvalid}
                                demaskKeys={w.demaskKeys}
                                inputTab={w.inputTab}
                                demaskStats={w.demaskStats}
                                drag={w.drag}
                                onTextChange={w.onTextChange}
                                onChooseFiles={w.chooseFiles}
                                files={[
                                    ...(w.recoveryArchive
                                        ? [w.recoveryArchive]
                                        : w.selectedFile
                                          ? [w.selectedFile]
                                          : w.textFile
                                            ? [w.textFile]
                                            : []),
                                    ...(w.keysFile ? [w.keysFile] : []),
                                ]}
                                onDemaskKeysChange={w.onDemaskKeysChange}
                                onKeysDrop={w.onKeysDrop}
                                onInputTabChange={(key) => w.update({ inputTab: key })}
                                onDataFilePress={w.onDataFileActionPress}
                                onKeysFilePress={w.onKeysFileActionPress}
                                onUnmask={w.handleUnmask}
                            />
                        )}

                        <div className="editor-pane">
                            {w.inMaskMode ? (
                                <MaskResultPane
                                    needsTextReview={w.needsTextReview && w.textReview !== null}
                                    reviewedWithoutMasks={
                                        w.textReview?.confirmed === true && w.maskedNothing
                                    }
                                    error={w.error}
                                    resultTab={w.resultTab}
                                    onResultTabChange={(key) => w.update({ resultTab: key })}
                                    stats={w.stats}
                                    keys={w.keys}
                                    maskedNothing={w.maskedNothing}
                                    showResultPreview={w.showResultPreview}
                                    maskedFile={w.maskedFile}
                                    inFileMode={w.inFileMode}
                                    result={w.result}
                                    resultTextRef={w.resultTextRef}
                                    maskedDocRef={w.maskedDocRef}
                                    canDownloadResult={w.canDownloadResult}
                                    canDownloadKeys={w.canDownloadKeys}
                                    allowPlainKeys={
                                        strongerProfile(protection, w.resultProtection) === "basic"
                                    }
                                    onDownloadResult={w.downloadResult}
                                    onDownloadKeys={w.downloadKeys}
                                    onDownloadProtectedKeys={() => void downloadProtectedKeys()}
                                />
                            ) : (
                                <UnmaskResultPane
                                    stale={w.restoredFileStale}
                                    error={w.error}
                                    restored={w.restored}
                                    restoredFile={w.restoredFile}
                                    restoredDocRef={w.restoredDocRef}
                                    parsedDemaskKeys={w.parsedDemaskKeys}
                                    inFileMode={w.inFileMode}
                                    canDownload={w.canDownloadRestored}
                                    onDownload={w.downloadRestored}
                                />
                            )}
                        </div>
                    </div>
                )}

                <input
                    ref={w.fileInputRef}
                    type="file"
                    accept={w.inMaskMode ? ACCEPT_BY_FORMAT[w.format] : RECOVERY_ACCEPT}
                    aria-label={
                        w.inMaskMode
                            ? "Загрузить документ для маскировки"
                            : "Документ и YAML или ZIP-комплект"
                    }
                    multiple={!w.inMaskMode}
                    hidden
                    onChange={w.onFileSelected}
                />
                <input
                    ref={w.keysInputRef}
                    type="file"
                    accept=".yaml,.yml"
                    aria-label="Загрузить ключи демаскировки"
                    hidden
                    onChange={w.onKeysSelected}
                />
            </main>
        </div>
    );
}
