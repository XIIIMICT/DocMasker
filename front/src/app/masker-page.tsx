"use client";

import { Button, Tooltip } from "@heroui/react";
import { MailOut, Printer } from "iconoir-react";

import { DocxReviewWorkspace } from "@/features/masking/docx-review-workspace";
import { ACCEPTED_EXTENSIONS } from "@/features/masking/types";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { Brand } from "@/shared/ui/brand";
import {
    DemaskInputPane,
    MaskInputPane,
    MaskResultPane,
    UnmaskResultPane,
    disabledProps,
} from "@/shared/ui/panes";
import { SupportButton } from "@/shared/ui/support-button";
import { ThemeSwitcher } from "@/shared/ui/theme-switcher";

export function MaskerPage({ supportMail }: { supportMail: string }) {
    const w = useMaskerWorkflow();
    const reviewState = w.inMaskMode ? w.docxReview : null;
    const reviewFile = reviewState ? w.selectedFile : null;
    const reviewActive = reviewState !== null && reviewFile !== null;
    const reviewPending =
        reviewState === null ||
        reviewState.proposals.some((proposal) => proposal.decision === "pending");
    const reviewExportDisabled =
        !reviewState?.loaded || w.busy || (w.maskedFile !== null && reviewPending);

    return (
        <div className="app-shell">
            <header className={`app-header${reviewActive ? " app-header--review" : ""}`}>
                <Brand mode={w.mode} onModeChange={w.onModeChange} reviewLayout={reviewActive} />
                {reviewActive && reviewState && reviewFile ? (
                    <div className="app-header__review-file">
                        <span className="app-header__review-file-icon" aria-hidden="true">
                            ▤
                        </span>
                        <span className="app-header__review-file-copy">
                            <strong title={reviewFile.name}>{reviewFile.name}</strong>
                            <span>
                                {reviewState.loaded
                                    ? reviewState.proposals.some(
                                          (proposal) => proposal.decision === "pending",
                                      )
                                        ? "ШАГ 2 · Проверка чувствительных данных"
                                        : "ШАГ 3 · Итоговый документ"
                                    : "Шаг 1 · Проверка предложений"}
                            </span>
                        </span>
                    </div>
                ) : null}
                <div className="app-header__end">
                    {!reviewActive ? (
                        <SupportButton supportMail={supportMail} variant="tertiary" />
                    ) : null}
                    {reviewActive ? (
                        <>
                            <Tooltip delay={150}>
                                <Tooltip.Trigger>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className={`app-header__review-tool app-header__review-tool--print${!reviewState.loaded || w.busy ? " action-disabled" : ""}`}
                                        aria-label="Распечатать документ"
                                        aria-disabled={!reviewState.loaded || w.busy}
                                        onPress={w.onReviewPrint}
                                    >
                                        <Printer aria-hidden="true" />
                                        <span className="app-header__review-tool-label">
                                            Печать
                                        </span>
                                    </Button>
                                </Tooltip.Trigger>
                                <Tooltip.Content showArrow placement="bottom">
                                    <Tooltip.Arrow />
                                    Распечатать открытую версию DOCX
                                </Tooltip.Content>
                            </Tooltip>
                            <Tooltip delay={150}>
                                <Tooltip.Trigger>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className={`app-header__review-tool app-header__review-tool--email${reviewExportDisabled || !w.maskedFile || reviewPending ? " action-disabled" : ""}`}
                                        aria-label="Отправить итоговый DOCX по почте"
                                        aria-disabled={
                                            reviewExportDisabled || !w.maskedFile || reviewPending
                                        }
                                        onPress={w.onReviewEmail}
                                    >
                                        <MailOut aria-hidden="true" />
                                        <span className="app-header__review-tool-label">
                                            Отправить по почте
                                        </span>
                                    </Button>
                                </Tooltip.Trigger>
                                <Tooltip.Content showArrow placement="bottom">
                                    <Tooltip.Arrow />
                                    DOCX скачается; приложите файл к черновику письма вручную
                                </Tooltip.Content>
                            </Tooltip>
                        </>
                    ) : null}
                    {reviewActive ? (
                        <Button
                            size="sm"
                            variant="primary"
                            {...disabledProps(reviewExportDisabled)}
                            className={`app-header__review-export${reviewExportDisabled ? " action-disabled" : ""}`}
                            onPress={w.maskedFile ? w.onReviewExport : w.onReviewPrepare}
                        >
                            {w.busy
                                ? "Формируем предпросмотр…"
                                : w.maskedFile
                                  ? reviewPending
                                      ? "Предварительный DOCX готов"
                                      : "Скачать итоговый DOCX"
                                  : "Сформировать предпросмотр"}
                        </Button>
                    ) : null}
                    <ThemeSwitcher />
                </div>
            </header>

            <main className={`masker-body${reviewActive ? " masker-body--review" : ""}`}>
                {reviewActive && reviewState && reviewFile ? (
                    <DocxReviewWorkspace
                        file={reviewFile}
                        resultFile={w.maskedFile?.result ?? null}
                        resultKeys={w.keys}
                        onPrepare={w.onReviewPrepare}
                        review={reviewState}
                        busy={w.busy}
                        error={w.error}
                        surfaceRef={w.sourceDocRef}
                        onIncludeAmounts={w.onReviewIncludeAmounts}
                        onStart={w.startDocxReview}
                        onSelect={w.onReviewSelect}
                        onEdit={w.onReviewEdit}
                        onFilter={w.onReviewFilter}
                        onDecision={w.onReviewDecision}
                        onRange={w.onReviewRange}
                        onLabelChange={w.onReviewLabelChange}
                        onMerge={w.onReviewMerge}
                        onAcceptVisible={w.onReviewAcceptVisible}
                        onManualAdd={w.onReviewManualAdd}
                        onSearchAdd={w.onReviewSearchAdd}
                        onCancel={w.onReviewCancel}
                    />
                ) : (
                    <div className="editor-grid">
                        {w.inMaskMode ? (
                            <MaskInputPane
                                input={w.input}
                                inputTextRef={w.inputTextRef}
                                sourceDocRef={w.sourceDocRef}
                                selectedFile={w.selectedFile}
                                inFileMode={w.inFileMode}
                                busy={w.busy}
                                maskEnabled={w.maskEnabled}
                                activeJob={w.activeJob !== null}
                                drag={w.drag}
                                corrections={w.corrections}
                                keys={w.keys}
                                onTextChange={w.onTextChange}
                                onSelectionChange={w.onInputSelect}
                                onFileActionPress={w.onMaskFileActionPress}
                                onMask={w.handleMask}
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
                                onDemaskKeysChange={(value) => w.update({ demaskKeys: value })}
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
                                    error={w.error}
                                    resultTab={w.resultTab}
                                    onResultTabChange={(key) => w.update({ resultTab: key })}
                                    stats={w.stats}
                                    keys={w.keys}
                                    maskedNothing={w.maskedNothing}
                                    showResultPreview={w.showResultPreview}
                                    maskedFile={w.maskedFile}
                                    inFileMode={w.inFileMode}
                                    input={w.input}
                                    result={w.result}
                                    resultTextRef={w.resultTextRef}
                                    maskedDocRef={w.maskedDocRef}
                                    canDownloadResult={w.canDownloadResult}
                                    canDownloadKeys={w.canDownloadKeys}
                                    corrections={w.corrections}
                                    selectedEntityId={w.selectedEntityId}
                                    selection={w.selection}
                                    canResetCorrections={w.correctionBaseline !== null}
                                    onSelectEntity={w.onSelectEntity}
                                    onChangeEntityLabel={w.onChangeEntityLabel}
                                    onRemoveEntity={w.onRemoveEntity}
                                    onApplySelection={w.onApplySelection}
                                    onChangeRange={w.onChangeRange}
                                    onAddEntity={w.onAddEntity}
                                    onResetCorrections={w.onResetCorrections}
                                    onDownloadResult={w.downloadResult}
                                    onDownloadKeys={w.downloadKeys}
                                />
                            ) : (
                                <UnmaskResultPane
                                    error={w.error}
                                    restored={w.restored}
                                    restoredFile={w.restoredFile}
                                    restoredDocRef={w.restoredDocRef}
                                    demaskKeys={w.demaskKeys}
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
                    accept={ACCEPTED_EXTENSIONS.join(",")}
                    hidden
                    onChange={w.onFileSelected}
                />
                <input
                    ref={w.keysInputRef}
                    type="file"
                    accept=".yaml,.yml"
                    hidden
                    onChange={w.onKeysSelected}
                />
            </main>
        </div>
    );
}
