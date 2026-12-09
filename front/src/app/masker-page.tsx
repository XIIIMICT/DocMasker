"use client";

import { Tabs } from "@heroui/react";
import { Page, PageEdit, Table2Columns } from "iconoir-react";
import { useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { DocxReviewWorkspace } from "@/features/masking/docx-review-workspace";
import { ACCEPTED_EXTENSIONS, fileKind, XLSX_MIME } from "@/features/masking/types";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { XlsxReviewWorkspace } from "@/features/masking/xlsx-review-workspace";
import { PdfEntry, type PdfDestination } from "@/features/pdf-ocr/entry";
import { PdfWorkspace } from "@/features/pdf-ocr/workspace";
import {
    PdfToDocxWorkspace,
    type PdfImportContext,
} from "@/features/pdf-to-docx/pdf-to-docx-workspace";
import { Brand } from "@/shared/ui/brand";
import { PaletteChooser } from "@/shared/ui/palette-provider";
import {
    DemaskInputPane,
    MaskInputPane,
    MaskResultPane,
    UnmaskResultPane,
} from "@/shared/ui/panes";
import { SupportButton } from "@/shared/ui/support-button";
import { ThemeSwitcher } from "@/shared/ui/theme-switcher";
import { WelcomeGuide } from "@/shared/ui/welcome-guide";

export function MaskerPage({ supportMail }: { supportMail: string }) {
    const w = useMaskerWorkflow();
    const [documentFormat, setDocumentFormat] = useState<"word" | "excel" | "pdf">("word");
    const [pdfDestination, setPdfDestination] = useState<PdfDestination>("pdf");
    const [pdfFile, setPdfFile] = useState<File | null>(null);
    const [importedProfile, setImportedProfile] = useState<{
        file: File;
        choice: ProfileChoice;
    } | null>(null);
    const [pdfImport, setPdfImport] = useState<{ file: File; context?: PdfImportContext } | null>(
        null,
    );
    const selectedKind = w.selectedFile ? fileKind(w.selectedFile) : null;
    const shownFormat =
        w.inMaskMode && (pdfFile || documentFormat === "pdf")
            ? "pdf"
            : selectedKind === "xlsx"
              ? "excel"
              : selectedKind === "docx"
                ? "word"
                : documentFormat === "pdf"
                  ? "word"
                  : documentFormat;
    function chooseDocumentFormat(next: "word" | "excel" | "pdf") {
        setDocumentFormat(next);
        if (w.inMaskMode) setPdfFile(null);
        if (w.selectedFile && fileKind(w.selectedFile) !== (next === "excel" ? "xlsx" : "docx")) {
            w.update({ selectedFile: null, docxReview: null, restoredFile: null, error: null });
        }
        if (w.fileInputRef.current) w.fileInputRef.current.value = "";
    }
    function chooseAnotherFile() {
        setPdfFile(null);
        setPdfImport(null);
        w.onReviewExit();
        setDocumentFormat("word");
    }
    const reviewState = w.inMaskMode ? w.docxReview : null;
    const reviewFile = reviewState ? w.selectedFile : null;
    const reviewActive = reviewState !== null && reviewFile !== null;
    const xlsxFile = w.maskingFile && fileKind(w.maskingFile) === "xlsx" ? w.maskingFile : null;
    const xlsxActive = w.inMaskMode && xlsxFile !== null;
    const pdfActive = w.inMaskMode && shownFormat === "pdf" && pdfFile !== null;
    const pdfShown = w.inMaskMode && shownFormat === "pdf";
    const inReview = reviewActive || xlsxActive || pdfActive;

    return (
        <div className="app-shell">
            <header
                className={`app-header shrink-0 ${inReview ? "app-header--review" : "app-header--upload"}${xlsxActive ? " app-header--xlsx" : ""}${pdfActive ? " app-header--pdf" : ""}`}
            >
                <Brand mode={w.mode} onModeChange={w.onModeChange} />
                <WelcomeGuide />
                {!inReview ? (
                    <Tabs
                        className="shrink-0"
                        selectedKey={shownFormat}
                        onSelectionChange={(key) => {
                            if (key === "word" || key === "excel" || key === "pdf")
                                chooseDocumentFormat(key);
                        }}
                    >
                        <Tabs.ListContainer>
                            <Tabs.List aria-label="Формат документа">
                                <Tabs.Tab
                                    id="word"
                                    className="gap-2 whitespace-nowrap max-[40rem]:px-2.5"
                                >
                                    <PageEdit className="text-accent size-5 shrink-0" aria-hidden />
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
                                {w.inMaskMode ? (
                                    <Tabs.Tab
                                        id="pdf"
                                        className="gap-2 whitespace-nowrap max-[40rem]:px-2.5"
                                    >
                                        <Page className="text-accent size-5 shrink-0" aria-hidden />
                                        <span>
                                            PDF<span className="max-[40rem]:sr-only"> · скан</span>
                                        </span>
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                ) : null}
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
                {pdfActive && pdfFile ? (
                    <div className="app-header__review-file">
                        <Page className="size-5 shrink-0" aria-hidden />
                        <span className="app-header__review-file-copy">
                            <strong>{pdfFile.name}</strong>
                            <span>Рецензирование скана PDF · MVP</span>
                        </span>
                    </div>
                ) : null}
                <div className="app-header__end">
                    {!inReview ? (
                        <SupportButton supportMail={supportMail} variant="tertiary" />
                    ) : null}
                    <PaletteChooser />
                    <ThemeSwitcher />
                    <form action="/api/auth/logout" method="post">
                        <button className="auth-signout" type="submit">
                            Выйти
                        </button>
                    </form>
                </div>
            </header>

            <main className={`masker-body${inReview ? " masker-body--review" : ""}`}>
                {xlsxFile ? (
                    <div className={xlsxActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
                        <XlsxReviewWorkspace
                            file={xlsxFile}
                            initialProfile={
                                importedProfile?.file === xlsxFile
                                    ? importedProfile.choice
                                    : undefined
                            }
                            pdfImport={pdfImport?.file === xlsxFile ? pdfImport.context : undefined}
                            onChooseAnotherFile={chooseAnotherFile}
                        />
                    </div>
                ) : null}
                {pdfFile ? (
                    <div className={pdfActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
                        <Tabs
                            selectedKey={pdfDestination}
                            onSelectionChange={(key) => {
                                if (key === "pdf" || key === "docx" || key === "xlsx")
                                    setPdfDestination(key);
                            }}
                            className="shrink-0"
                        >
                            <Tabs.ListContainer>
                                <Tabs.List aria-label="Результат PDF">
                                    <Tabs.Tab id="pdf">
                                        PDF
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                    <Tabs.Tab id="docx">
                                        Word + YAML
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                    <Tabs.Tab id="xlsx">
                                        Excel + YAML
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                </Tabs.List>
                            </Tabs.ListContainer>
                        </Tabs>
                        <div
                            className={
                                pdfDestination === "pdf" ? "flex min-h-0 flex-1 flex-col" : "hidden"
                            }
                        >
                            <PdfWorkspace
                                key={pdfFile.lastModified + pdfFile.name}
                                file={pdfFile}
                                onChooseAnotherFile={chooseAnotherFile}
                            />
                        </div>
                        <div
                            className={
                                pdfDestination !== "pdf"
                                    ? "flex min-h-0 flex-1 flex-col overflow-auto"
                                    : "hidden"
                            }
                        >
                            <PdfToDocxWorkspace
                                key={pdfFile.lastModified + pdfFile.name}
                                file={pdfFile}
                                destination={pdfDestination === "xlsx" ? "xlsx" : "docx"}
                                onChooseAnotherFile={chooseAnotherFile}
                                onConvertedFile={(file, context, profile) => {
                                    setImportedProfile(profile ? { file, choice: profile } : null);
                                    setPdfImport({ file, context });
                                    w.importMaskingFile(file);
                                    setPdfFile(null);
                                    setDocumentFormat(fileKind(file) === "xlsx" ? "excel" : "word");
                                }}
                            />
                        </div>
                    </div>
                ) : null}
                {pdfShown && !pdfFile ? (
                    <PdfEntry
                        destination={pdfDestination}
                        onDestinationChange={setPdfDestination}
                        onFile={setPdfFile}
                        wordReady
                        excelReady
                    />
                ) : null}
                {pdfShown || xlsxActive ? null : reviewActive && reviewState && reviewFile ? (
                    <DocxReviewWorkspace
                        file={reviewFile}
                        initialProfile={
                            importedProfile?.file === reviewFile
                                ? importedProfile.choice
                                : undefined
                        }
                        resultFile={w.maskedFile?.result ?? null}
                        resultKeys={w.keys}
                        appliedCounts={w.stats?.byLabel}
                        onPrepare={w.onReviewPrepare}
                        review={reviewState}
                        busy={w.busy}
                        error={w.error}
                        surfaceRef={w.sourceDocRef}
                        onTypesChange={w.onReviewTypesChange}
                        onProfileDraft={w.onReviewProfileDraft}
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
