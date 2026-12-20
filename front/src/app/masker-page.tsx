"use client";

import { Avatar, Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import type { ProfileSnapshot } from "@/features/masking-profiles/model";
import { ProfileScreen } from "@/features/masking-profiles/profile-screen";
import { ProfileSummary } from "@/features/masking-profiles/profile-summary";
import { useProfileSetup } from "@/features/masking-profiles/use-profile-setup";
import { ACCEPT_BY_FORMAT, RECOVERY_ACCEPT } from "@/features/masking/document-formats";
import { FormatEntry, FormatMenu } from "@/features/masking/format-menu";
import { JobProgress } from "@/features/masking/job-progress";
import { TextFileReview } from "@/features/masking/text-file-review";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { officeFeatures, uploadOfficeBatch, type OfficeKind } from "@/features/office/api";
import { BatchReport } from "@/features/office/batch-report";
import { OfficeReview } from "@/features/office/office-review";
import { useOfficeReview } from "@/features/office/use-office-review";
import { ProfileModal } from "@/features/profile/profile-modal";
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
    const w = useMaskerWorkflow();
    const office = useOfficeReview();
    const [queueOpen, setQueueOpen] = useState(false);
    const [switchToOffice, setSwitchToOffice] = useState(false);
    const [batchBusy, setBatchBusy] = useState(false);
    const [batchError, setBatchError] = useState("");
    const [batchResult, setBatchResult] = useState<BatchAccepted | null>(null);
    const batchRequest = useRef<AbortController | null>(null);
    const [features, setFeatures] = useState<Record<OfficeKind, boolean> | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        void officeFeatures(controller.signal)
            .then(setFeatures)
            .catch(() => {});
        return () => controller.abort();
    }, []);
    const officeFile = w.preview
        ? w.format === "office"
            ? w.previewFile
            : undefined
        : w.selectedFile;
    const batchFile = w.format === "batch" ? w.previewFile : undefined;
    useEffect(() => {
        setBatchError("");
        setBatchResult(null);
        return () => batchRequest.current?.abort();
    }, [batchFile]);
    const officeFormat =
        w.preview?.extension === "xlsx" || w.preview?.extension === "xlsm" ? "xlsx" : "docx";
    const officeSupported = w.preview?.extension !== "rtf" || features?.rtf === true;
    const inOfficeReview =
        !!office.document && office.visible && w.inMaskMode && w.format === "office";
    const reviewTrigger = useRef<HTMLButtonElement>(null);
    const returnToReviewTrigger = useRef(false);
    const officeReturnRef = useRef<HTMLButtonElement>(null);
    const officeAnalyzeRef = useRef<HTMLButtonElement>(null);
    const returnToOfficeTrigger = useRef(false);
    const reviewing =
        !!w.textReview && !!w.reviewDraft && w.inMaskMode && w.format === "office" && !w.preview;
    const profiles = useProfileSetup(
        officeFile ? officeFormat : "text",
        w.inMaskMode && (w.format === "office" || w.format === "batch"),
        w.resumedProfile,
    );
    useEffect(() => {
        if (!switchToOffice || !w.inMaskMode || w.busy) return;
        if (w.format !== "office") w.selectFormat("office");
        setSwitchToOffice(false);
    }, [switchToOffice, w.inMaskMode, w.format, w.busy]);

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

    async function startBatch(existing?: ProfileSnapshot) {
        if (!batchFile || !profiles.choice || batchBusy) return;
        const controller = new AbortController();
        batchRequest.current = controller;
        setBatchBusy(true);
        setBatchError("");
        setBatchResult(null);
        try {
            const snapshot = existing ?? (await profiles.resolveSnapshot());
            controller.signal.throwIfAborted();
            const report = await uploadOfficeBatch(batchFile, snapshot, controller.signal);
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
    function startOffice() {
        if (!officeFile || !profiles.choice || office.busy || !officeSupported) return;
        void profiles
            .resolveSnapshot()
            .then((snapshot) => office.start(officeFile, snapshot))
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
                busy={w.busy || office.busy || batchBusy}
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
                {w.inMaskMode && !queueOpen && !reviewing && !profiles.open && !inOfficeReview ? (
                    <FormatMenu
                        value={w.format}
                        onChange={w.selectFormat}
                        disabled={w.busy || office.busy || batchBusy}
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

            <main className="masker-body">
                {!queueOpen && w.jobProgress ? <JobProgress status={w.jobProgress} /> : null}
                {queueOpen ? (
                    <QueueDashboard
                        onBack={() => setQueueOpen(false)}
                        onOpenOffice={openQueuedOffice}
                        onDeleteOffice={office.forget}
                        onClearOffice={() => {
                            if (office.document) office.forget(office.document.id);
                        }}
                        workspaceBusy={w.busy || office.busy}
                    />
                ) : profiles.open && profiles.catalogue && profiles.choice ? (
                    <ProfileScreen
                        catalogue={profiles.catalogue}
                        initialChoice={profiles.choice}
                        fileName={
                            officeFile?.name ??
                            batchFile?.name ??
                            (w.textBaseName !== null
                                ? w.textBaseName + ".txt"
                                : w.maskEnabled
                                  ? "Введённый текст"
                                  : "Выбор для следующего документа")
                        }
                        configureOnly={
                            (!w.maskEnabled && !officeFile && !batchFile) ||
                            (!!officeFile && !officeSupported)
                        }
                        hasReview={!!office.document || (w.stats !== null && w.maskEnabled)}
                        onBack={profiles.close}
                        onAnalyze={async (choice) => {
                            profiles.apply(choice);
                            if (batchFile) await startBatch(choice.snapshot);
                            else if (officeFile) {
                                if (officeSupported)
                                    await office.start(officeFile, choice.snapshot);
                            } else if (w.maskEnabled)
                                await w.handleProfileMask(async () => choice.snapshot);
                        }}
                    />
                ) : inOfficeReview && office.document ? (
                    <OfficeReview
                        document={office.document}
                        busy={office.busy}
                        error={office.error}
                        onSave={office.save}
                        onConfirm={office.confirm}
                        onClose={closeOfficeReview}
                        onCancel={cancelOfficeReview}
                    />
                ) : w.format !== "office" || w.preview ? (
                    <FormatEntry
                        format={w.format}
                        preview={w.preview}
                        error={w.formatError ?? (w.format === "batch" ? batchError : office.error)}
                        drag={w.drag}
                        choose={w.chooseFiles}
                        remove={w.clearPreview}
                        profileAction={profileAction}
                        onAnalyze={w.format === "batch" ? () => void startBatch() : startOffice}
                        available={
                            w.format === "batch"
                                ? !!batchFile &&
                                  !!profiles.choice &&
                                  !batchResult?.items.some((item) => item.status === "accepted")
                                : !!officeFile && !!profiles.choice && officeSupported
                        }
                        busy={w.busy || office.busy || batchBusy}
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
                                inFileMode={w.inFileMode}
                                busy={w.busy}
                                unmaskEnabled={w.unmaskEnabled}
                                activeJob={w.activeJob !== null}
                                keysInvalid={w.keysInvalid}
                                demaskKeys={w.demaskKeys}
                                inputTab={w.inputTab}
                                demaskStats={w.demaskStats}
                                drag={w.drag}
                                onTextChange={w.onTextChange}
                                onChooseFiles={w.chooseFiles}
                                files={[
                                    ...(w.selectedFile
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
                                    onDownloadResult={w.downloadResult}
                                    onDownloadKeys={w.downloadKeys}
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
                        w.inMaskMode ? "Загрузить документ для маскировки" : "Документ и YAML"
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
