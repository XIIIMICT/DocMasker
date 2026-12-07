"use client";

import { Tabs } from "@heroui/react";
import { PageEdit, Table2Columns } from "iconoir-react";
import { useState } from "react";

import { DocxReviewWorkspace } from "@/features/masking/docx-review-workspace";
import { ACCEPTED_EXTENSIONS, fileKind, XLSX_MIME } from "@/features/masking/types";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { XlsxReviewWorkspace } from "@/features/masking/xlsx-review-workspace";
import { Brand } from "@/shared/ui/brand";
import {
    DemaskInputPane,
    MaskInputPane,
    MaskResultPane,
    UnmaskResultPane,
} from "@/shared/ui/panes";
import { SupportButton } from "@/shared/ui/support-button";
import { ThemeSwitcher } from "@/shared/ui/theme-switcher";
import { WelcomeGuide } from "@/shared/ui/welcome-guide";
import { WorkflowGuide } from "@/shared/ui/workflow-guide";

export function MaskerPage({ supportMail }: { supportMail: string }) {
    const w = useMaskerWorkflow();
    const [documentFormat, setDocumentFormat] = useState<"word" | "excel">("word");
    const selectedKind = w.selectedFile ? fileKind(w.selectedFile) : null;
    const shownFormat =
        selectedKind === "xlsx" ? "excel" : selectedKind === "docx" ? "word" : documentFormat;
    function chooseDocumentFormat(next: "word" | "excel") {
        setDocumentFormat(next);
        if (w.selectedFile && fileKind(w.selectedFile) !== (next === "excel" ? "xlsx" : "docx")) {
            w.update({ selectedFile: null, docxReview: null, restoredFile: null, error: null });
        }
        if (w.fileInputRef.current) w.fileInputRef.current.value = "";
    }
    function chooseAnotherFile() {
        w.onReviewExit();
        setDocumentFormat("word");
    }
    const reviewState = w.inMaskMode ? w.docxReview : null;
    const reviewFile = reviewState ? w.selectedFile : null;
    const reviewActive = reviewState !== null && reviewFile !== null;
    const xlsxFile = w.maskingFile && fileKind(w.maskingFile) === "xlsx" ? w.maskingFile : null;
    const xlsxActive = w.inMaskMode && xlsxFile !== null;
    const inReview = reviewActive || xlsxActive;

    return (
        <div className="app-shell">
            <WorkflowGuide
                enabled={!inReview}
                mode={w.mode}
                renderHeader={(info) => (
                    <header
                        className={`app-header ${inReview ? "app-header--review" : "app-header--upload"}${xlsxActive ? " app-header--xlsx" : ""}`}
                    >
                        <Brand mode={w.mode} onModeChange={w.onModeChange} />
                        {info}
                        <WelcomeGuide />
                        {!inReview ? (
                            <Tabs
                                className="shrink-0"
                                selectedKey={shownFormat}
                                onSelectionChange={(key) => {
                                    if (key === "word" || key === "excel")
                                        chooseDocumentFormat(key);
                                }}
                            >
                                <Tabs.ListContainer>
                                    <Tabs.List aria-label="Формат документа">
                                        <Tabs.Tab
                                            id="word"
                                            className="gap-2 whitespace-nowrap max-[40rem]:px-2.5"
                                        >
                                            <PageEdit
                                                className="text-accent size-5 shrink-0"
                                                aria-hidden
                                            />
                                            <span>
                                                Word
                                                <span className="max-[40rem]:sr-only"> .docx</span>
                                            </span>
                                            <Tabs.Indicator />
                                        </Tabs.Tab>
                                        <Tabs.Tab
                                            id="excel"
                                            className="gap-2 whitespace-nowrap max-[40rem]:px-2.5"
                                        >
                                            <Table2Columns
                                                className="text-success size-5 shrink-0"
                                                aria-hidden
                                            />
                                            <span>
                                                Excel
                                                <span className="max-[40rem]:sr-only"> .xlsx</span>
                                            </span>
                                            <Tabs.Indicator />
                                        </Tabs.Tab>
                                    </Tabs.List>
                                </Tabs.ListContainer>
                            </Tabs>
                        ) : null}
                        {reviewActive && reviewState && reviewFile ? (
                            <div className="app-header__review-file">
                                <span className="app-header__review-file-icon" aria-hidden="true">
                                    ▤
                                </span>
                                <span className="app-header__review-file-copy">
                                    <strong title={reviewFile.name}>{reviewFile.name}</strong>
                                    <span>
                                        {reviewState.loaded
                                            ? "Рецензирование документа"
                                            : "ШАГ 1 · Проверка предложений"}
                                    </span>
                                </span>
                            </div>
                        ) : null}
                        {xlsxActive && xlsxFile ? (
                            <div className="app-header__review-file">
                                <span className="app-header__review-file-icon" aria-hidden="true">
                                    ▦
                                </span>
                                <span className="app-header__review-file-copy">
                                    <strong title={xlsxFile.name}>{xlsxFile.name}</strong>
                                    <span>Рецензирование книги Excel</span>
                                </span>
                            </div>
                        ) : null}
                        <div className="app-header__end">
                            {!inReview ? (
                                <SupportButton supportMail={supportMail} variant="tertiary" />
                            ) : null}
                            <ThemeSwitcher />
                            <form action="/api/auth/logout" method="post">
                                <button className="auth-signout" type="submit">
                                    Выйти
                                </button>
                            </form>
                        </div>
                    </header>
                )}
            />

            <main className={`masker-body${inReview ? " masker-body--review" : ""}`}>
                {xlsxFile ? (
                    <div className={xlsxActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
                        <XlsxReviewWorkspace
                            file={xlsxFile}
                            onChooseAnotherFile={chooseAnotherFile}
                        />
                    </div>
                ) : null}
                {xlsxActive ? null : reviewActive && reviewState && reviewFile ? (
                    <DocxReviewWorkspace
                        file={reviewFile}
                        resultFile={w.maskedFile?.result ?? null}
                        resultKeys={w.keys}
                        appliedCounts={w.stats?.byLabel}
                        onPrepare={w.onReviewPrepare}
                        review={reviewState}
                        busy={w.busy}
                        error={w.error}
                        surfaceRef={w.sourceDocRef}
                        onTypesChange={w.onReviewTypesChange}
                        onAnotherVariant={w.onReviewAnotherVariant}
                        onStart={w.startDocxReview}
                        onSelect={w.onReviewSelect}
                        onEdit={w.onReviewEdit}
                        onFilter={w.onReviewFilter}
                        onDecision={w.onReviewDecision}
                        onRange={w.onReviewRange}
                        onLabelChange={w.onReviewLabelChange}
                        onMerge={w.onReviewMerge}
                        onAcceptVisible={w.onReviewAcceptVisible}
                        onDownloadDocument={w.onReviewExport}
                        onDownloadKeys={w.downloadKeys}
                        onDownloadArchive={w.downloadMaskArchive}
                        onPrint={w.onReviewPrint}
                        onEmail={w.onReviewEmail}
                        onManualAdd={w.onReviewManualAdd}
                        sessionId={w.docxReviewSessionId}
                        onSearchAdd={w.onReviewSearchAdd}
                        onChooseAnotherFile={chooseAnotherFile}
                    />
                ) : (
                    <>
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
                                        onDownloadArchive={w.downloadMaskArchive}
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
                    </>
                )}

                <input
                    ref={w.fileInputRef}
                    type="file"
                    accept={
                        w.inMaskMode
                            ? shownFormat === "excel"
                                ? `.xlsx,${XLSX_MIME}`
                                : ACCEPTED_EXTENSIONS.filter(
                                      (extension) => extension !== ".xlsx",
                                  ).join(",")
                            : `.docx,.xlsx,${XLSX_MIME}`
                    }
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
