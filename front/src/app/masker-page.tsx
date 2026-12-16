"use client";

import { Tabs } from "@heroui/react";
import { useState } from "react";

import type { ProfileChoice } from "@/features/masking-profiles/model";
import { BatchPreview } from "@/features/masking/batch-preview";
import { DocxReviewWorkspace } from "@/features/masking/docx-review-workspace";
import { TextFileReview } from "@/features/masking/text-file-review";
import { ACCEPTED_EXTENSIONS, DOCX_MIME, fileKind, XLSX_MIME } from "@/features/masking/types";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { XlsxReviewWorkspace } from "@/features/masking/xlsx-review-workspace";
import { BatchWorkspace } from "@/features/office/batch-workspace";
import { ConfirmedDocument } from "@/features/office/confirmed-document";
import { OfficeProgress } from "@/features/office/office-progress";
import { OperatorQueue } from "@/features/office/operator-queue";
import { SessionDocuments, type CurrentPdf } from "@/features/office/session-documents";
import { useOfficeFeatures } from "@/features/office/use-features";
import { PdfEntry, type PdfDestination } from "@/features/pdf-ocr/entry";
import { PdfRecovery } from "@/features/pdf-ocr/recovery";
import { PdfWorkspace } from "@/features/pdf-ocr/workspace";
import {
    PdfToDocxWorkspace,
    type PdfImportContext,
} from "@/features/pdf-to-docx/pdf-to-docx-workspace";
import type { Profile } from "@/features/protection/download";
import { clearProfileIntent } from "@/features/protection/profile-intent";
import { ProfileStart, useProfileStart } from "@/features/protection/profile-start";
import { ProtectionSettings } from "@/features/protection/settings";
import { StrictOffice } from "@/features/protection/strict";
import { Brand } from "@/shared/ui/brand";
import { Button } from "@/shared/ui/button";
import { FormatIcon } from "@/shared/ui/format-icon";
import { GameIcon } from "@/shared/ui/game-icon";
import { Scan as Page } from "@/shared/ui/icons";
import { PaletteChooser } from "@/shared/ui/palette-provider";
import {
    DemaskInputPane,
    MaskDownloadActions,
    MaskInputPane,
    MaskResultPane,
    UnmaskResultPane,
} from "@/shared/ui/panes";
import { PosterAppearance } from "@/shared/ui/poster-appearance";
import { useSecret } from "@/shared/ui/secret-provider";
import { SecretSnow } from "@/shared/ui/secret-snow";
import { SupportButton } from "@/shared/ui/support-button";
import { ThemeSwitcher } from "@/shared/ui/theme-switcher";
import { WelcomeGuide } from "@/shared/ui/welcome-guide";

const OFFICE_BATCH_PREVIEW = process.env.NEXT_PUBLIC_OFFICE_BATCH_PREVIEW === "true";
const OFFICE_TAB_EXTENSIONS = ACCEPTED_EXTENSIONS.filter((extension) => extension !== ".txt").join(
    ", ",
);

function ConfirmedSource({
    file,
    profile,
    onReady,
    onBack,
}: {
    file: File;
    profile: Profile;
    onReady: (id: string) => void;
    onBack: () => void;
}) {
    const [bound, setBound] = useState({ file, epoch: 0 });
    if (bound.file !== file) setBound({ file, epoch: bound.epoch + 1 });
    return (
        <ConfirmedDocument
            key={bound.epoch}
            file={file}
            profile={profile}
            onReady={onReady}
            onBack={onBack}
        />
    );
}

export function MaskerPage({ supportMail }: { supportMail: string }) {
    const secret = useSecret();
    const w = useMaskerWorkflow();
    const officeFeatures = useOfficeFeatures();
    const profileStart = useProfileStart(officeFeatures);
    const { protection } = profileStart;
    const profileRequired = profileStart.pending || profileStart.required;
    const [isolatedFileActive, setIsolatedFileActive] = useState(false);
    const isolated = protection !== "basic";
    const officeEnabled = officeFeatures.confirmation && officeFeatures.original_recovery;
    const [currentPdf, setCurrentPdf] = useState<CurrentPdf | null>(null);
    const [documents, setDocuments] = useState<{
        id?: string;
        review?: string;
        queue?: boolean;
    } | null>(null);
    const [queueOpened, setQueueOpened] = useState(false);
    function openQueue() {
        setQueueOpened(true);
        setDocuments({ queue: true });
    }
    const documentsShown = documents !== null;
    const openDocuments = (id?: string) => setDocuments({ id });
    const openOfficeReview = (review: string) => setDocuments({ id: review, review });
    const [documentFormat, setDocumentFormat] = useState<"office" | "pdf" | "batch">("office");
    const [pdfDestination, setPdfDestination] = useState<PdfDestination>("pdf");
    const [pdfFile, setPdfFile] = useState<File | null>(null);
    const [importedProfile, setImportedProfile] = useState<{
        file: File;
        choice: ProfileChoice;
    } | null>(null);
    const [pdfImport, setPdfImport] = useState<{ file: File; context?: PdfImportContext } | null>(
        null,
    );
    const shownFormat = w.inMaskMode ? documentFormat : "office";
    function chooseDocumentFormat(next: "office" | "pdf" | "batch") {
        setDocumentFormat(next);
        if (w.fileInputRef.current) w.fileInputRef.current.value = "";
    }
    function chooseAnotherFile() {
        setPdfImport(null);
        setImportedProfile(null);
        w.onReviewExit();
        setDocumentFormat("office");
    }
    function chooseAnotherPdfFile() {
        setPdfFile(null);
        setDocumentFormat("pdf");
    }
    const reviewState = w.inMaskMode ? w.docxReview : null;
    const reviewFile = reviewState ? w.selectedFile : null;
    const confirmedFile =
        officeFeatures.confirmation &&
        officeFeatures.original_recovery &&
        w.maskingFile &&
        pdfImport?.file !== w.maskingFile &&
        ["docx", "xlsx"].includes(fileKind(w.maskingFile) ?? "")
            ? w.maskingFile
            : null;
    const confirmedActive = Boolean(confirmedFile && w.inMaskMode && shownFormat === "office");
    const reviewActive =
        !confirmedFile && shownFormat === "office" && reviewState !== null && reviewFile !== null;
    const xlsxFile =
        !confirmedFile && w.maskingFile && fileKind(w.maskingFile) === "xlsx"
            ? w.maskingFile
            : null;
    const xlsxActive = w.inMaskMode && shownFormat === "office" && xlsxFile !== null;
    const pdfActive = w.inMaskMode && shownFormat === "pdf" && pdfFile !== null;
    const pdfShown = w.inMaskMode && shownFormat === "pdf";
    const batchShown = w.inMaskMode && shownFormat === "batch";
    const batchAvailable = officeFeatures.batch || OFFICE_BATCH_PREVIEW;
    const inReview = reviewActive || xlsxActive || pdfActive || confirmedActive;
    const textFileActive = w.inMaskMode && shownFormat === "office" && w.textFileName !== null;
    const textReview = textFileActive && w.correctionBaseline !== null;
    const draftFile = confirmedFile ? null : w.maskingFile;
    const draftName = w.textFileName === null ? draftFile?.name : `${w.textFileName}.txt`;
    const draftKind = draftName?.split(".").at(-1)?.toLowerCase() ?? "";

    const recoverySource = w.recoveryDraft.recoveryArchive ?? w.recoveryDraft.selectedFile;

    const pendingText =
        w.corrections?.filter((item) => !(item.id in w.textReviewDecisions)).length ?? 0;

    return (
        <div
            className={`app-shell${!inReview && !documentsShown ? " app-shell--entry" : ""}${documentsShown ? " app-shell--documents" : ""}`}
        >
            <SecretSnow />
            {officeFeatures.confirmation && officeFeatures.synthetic_only && !inReview && (
                <p className="text-warning px-4 py-2 text-sm" role="note">
                    Публичный пилот: загружайте только синтетические документы, без реальных
                    персональных данных и секретов.
                </p>
            )}
            <header
                className={`app-header shrink-0 ${inReview ? "app-header--review" : "app-header--upload"}${xlsxActive ? " app-header--xlsx" : ""}${pdfActive ? " app-header--pdf" : ""}`}
            >
                <Brand mode={w.mode} onModeChange={w.onModeChange} />
                <WelcomeGuide />
                <ProtectionSettings
                    profile={protection}
                    setProfile={profileStart.confirm}
                    awaitingProfile={profileRequired}
                    enhancedAvailable={!!officeFeatures.enhanced}
                    strictAvailable={!!officeFeatures.strict}
                    locked={
                        profileRequired ||
                        isolatedFileActive ||
                        textFileActive ||
                        w.busy ||
                        w.activeJob !== null ||
                        (!isolated &&
                            (inReview ||
                                !!w.maskingFile ||
                                !!pdfFile ||
                                (batchShown && batchAvailable)))
                    }
                />
                {!isolated && !inReview && !documentsShown ? (
                    <Tabs
                        className="format-menu shrink-0 max-[22rem]:[&_.format-symbol]:hidden"
                        orientation={secret.active ? "vertical" : "horizontal"}
                        selectedKey={shownFormat}
                        onSelectionChange={(key) => {
                            if (key === "office" || key === "pdf" || key === "batch")
                                chooseDocumentFormat(key);
                        }}
                    >
                        <Tabs.ListContainer>
                            <Tabs.List aria-label="Формат документа">
                                <Tabs.Tab
                                    id="office"
                                    className="gap-2 whitespace-nowrap max-[40rem]:px-2.5 max-[22rem]:px-1.5"
                                >
                                    <FormatIcon kind="office" />
                                    <span className="leading-tight">
                                        {w.inMaskMode ? "Word / Excel" : "Word / Excel / PDF"}
                                        {w.inMaskMode ? (
                                            <span className="block font-sans text-[11px] leading-tight">
                                                {" "}
                                                {OFFICE_TAB_EXTENSIONS}
                                            </span>
                                        ) : null}
                                    </span>
                                    <Tabs.Indicator />
                                </Tabs.Tab>
                                {w.inMaskMode ? (
                                    <Tabs.Tab
                                        id="batch"
                                        className="gap-2 whitespace-nowrap max-[40rem]:px-2.5 max-[22rem]:px-1.5"
                                    >
                                        ZIP · Пакет
                                        <Tabs.Indicator />
                                    </Tabs.Tab>
                                ) : null}
                                {w.inMaskMode ? (
                                    <Tabs.Tab
                                        id="pdf"
                                        className="gap-2 whitespace-nowrap max-[40rem]:px-2.5 max-[22rem]:px-1.5"
                                    >
                                        <FormatIcon kind="pdf" />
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
                            <span className="ordinary-icon">▤</span>
                            <GameIcon name="word" />
                        </span>
                        <span className="app-header__review-file-copy">
                            <strong title={reviewFile.name}>{reviewFile.name}</strong>
                            <span>
                                {reviewState.loaded
                                    ? "Рецензирование Word · .docx"
                                    : "Word · .docx · ШАГ 1 · Проверка предложений"}
                            </span>
                        </span>
                    </div>
                ) : null}
                {xlsxActive && xlsxFile ? (
                    <div className="app-header__review-file">
                        <span className="app-header__review-file-icon" aria-hidden="true">
                            <span className="ordinary-icon">▦</span>
                            <GameIcon name="excel" />
                        </span>
                        <span className="app-header__review-file-copy">
                            <strong title={xlsxFile.name}>{xlsxFile.name}</strong>
                            <span>
                                {xlsxFile.name.toLowerCase().endsWith(".xlsm")
                                    ? "Импорт XLSM · результат XLSX без макросов"
                                    : "Рецензирование книги Excel"}
                            </span>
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
                    <Button
                        variant="secondary"
                        size="sm"
                        aria-pressed={documentsShown}
                        onPress={() => (documentsShown ? setDocuments(null) : openDocuments())}
                    >
                        Документы
                    </Button>
                    {!inReview ? (
                        <SupportButton supportMail={supportMail} variant="tertiary" />
                    ) : null}
                    <PaletteChooser />
                    <ThemeSwitcher />
                    <PosterAppearance compact />
                    <form action="/api/auth/logout" method="post" onSubmit={clearProfileIntent}>
                        <button className="auth-signout" type="submit">
                            Выйти
                        </button>
                    </form>
                </div>
            </header>
            {!inReview && !documentsShown ? (
                <div className="secret-entry-heading">
                    <p>Выберите формат · начните проверку</p>
                    <h1>
                        Документы
                        <br />
                        под контролем
                    </h1>
                </div>
            ) : null}

            {queueOpened && (
                <main
                    className="masker-body masker-body--documents masker-body--review"
                    style={
                        documentsShown && documents.queue && !documents.review
                            ? undefined
                            : { display: "none" }
                    }
                >
                    <OperatorQueue
                        active={Boolean(documentsShown && documents.queue && !documents.review)}
                        profile={protection}
                        features={officeFeatures}
                        onBack={() => openDocuments()}
                        onReview={(id) => setDocuments({ review: id, queue: true })}
                    />
                </main>
            )}
            {documentsShown && (!documents.queue || documents.review) && (
                <main className="masker-body masker-body--documents masker-body--review">
                    {documents.review ? (
                        <ConfirmedDocument
                            key={documents.review}
                            documentId={documents.review}
                            onBack={() =>
                                documents.queue ? openQueue() : openDocuments(documents.review)
                            }
                            onReady={openDocuments}
                        />
                    ) : (
                        <SessionDocuments
                            onQueue={officeEnabled && !profileRequired ? openQueue : undefined}
                            initialId={documents.id}
                            officeEnabled={officeEnabled}
                            onBack={() => setDocuments(null)}
                            batchEnabled={officeFeatures.batch}
                            drafts={[
                                ...(draftName
                                    ? [
                                          {
                                              id: "mask-draft",
                                              filename: draftName,
                                              kind: draftKind,
                                              open: () => {
                                                  w.onModeChange("mask");
                                                  setDocumentFormat("office");
                                                  setDocuments(null);
                                              },
                                              remove: chooseAnotherFile,
                                              result: w.tabDocumentResult("mask"),
                                          },
                                      ]
                                    : []),
                                ...(recoverySource
                                    ? [
                                          {
                                              id: "recovery-draft",
                                              filename: recoverySource.name,
                                              kind:
                                                  recoverySource.name
                                                      .split(".")
                                                      .at(-1)
                                                      ?.toLowerCase() ?? "",
                                              open: () => {
                                                  w.onModeChange("unmask");
                                                  setDocuments(null);
                                              },
                                              remove: w.onRecoveryReset,
                                              result: w.tabDocumentResult("unmask"),
                                          },
                                      ]
                                    : []),
                            ]}
                            pdf={
                                currentPdf
                                    ? {
                                          ...currentPdf,
                                          open: () => {
                                              w.onModeChange("mask");
                                              currentPdf.open();
                                              setDocumentFormat("pdf");
                                              setDocuments(null);
                                          },
                                          edit: currentPdf.edit
                                              ? () => {
                                                    w.onModeChange("mask");
                                                    currentPdf.edit?.();
                                                    setDocumentFormat("pdf");
                                                    setDocuments(null);
                                                }
                                              : undefined,
                                      }
                                    : null
                            }
                            onReview={openOfficeReview}
                            onBatch={
                                !isolated
                                    ? () => {
                                          w.onModeChange("mask");
                                          setDocumentFormat("batch");
                                          setDocuments(null);
                                      }
                                    : undefined
                            }
                        />
                    )}
                </main>
            )}
            {profileRequired && !documentsShown && (
                <main className="masker-body overflow-auto">
                    <ProfileStart
                        intent={profileStart.intent}
                        available={profileStart.available}
                        pending={profileStart.pending}
                        onConfirm={profileStart.confirm}
                    />
                </main>
            )}
            {isolated && !profileRequired ? (
                <main
                    className="masker-body overflow-auto"
                    style={w.inMaskMode && !textFileActive ? undefined : { display: "none" }}
                >
                    {w.error && !textFileActive && w.inMaskMode && (
                        <p className="text-danger" role="alert">
                            {w.error}
                        </p>
                    )}
                    <StrictOffice
                        key={protection}
                        profile={protection}
                        rtf={officeFeatures.rtf}
                        xlsm={officeFeatures.xlsm}
                        batch={officeFeatures.batch}
                        pdf={
                            (protection === "strict"
                                ? officeFeatures.strict_pdf
                                : officeFeatures.enhanced_pdf) === true
                        }
                        onReady={openDocuments}
                        onOfficeReview={openOfficeReview}
                        onSessionPdf={setCurrentPdf}
                        onFileActiveChange={setIsolatedFileActive}
                        onTextFile={(file) => {
                            setDocumentFormat("office");
                            void w.loadTextMaskingFile(file, protection);
                        }}
                    />
                </main>
            ) : null}
            {!profileRequired && (!isolated || !w.inMaskMode || textFileActive) && (
                <main className={`masker-body${inReview ? " masker-body--review" : ""}`}>
                    {xlsxFile ? (
                        <div
                            className={
                                xlsxActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"
                            }
                        >
                            <XlsxReviewWorkspace
                                file={xlsxFile}
                                initialProfile={
                                    importedProfile?.file === xlsxFile
                                        ? importedProfile.choice
                                        : undefined
                                }
                                pdfImport={
                                    pdfImport?.file === xlsxFile ? pdfImport.context : undefined
                                }
                                onChooseAnotherFile={chooseAnotherFile}
                            />
                        </div>
                    ) : null}
                    {pdfFile ? (
                        <div
                            className={
                                pdfActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"
                            }
                        >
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
                                    pdfDestination === "pdf"
                                        ? "flex min-h-0 flex-1 flex-col"
                                        : "hidden"
                                }
                            >
                                <PdfWorkspace
                                    key={pdfFile.lastModified + pdfFile.name}
                                    file={pdfFile}
                                    processingProfile={
                                        officeFeatures.basic_pdf ? "basic" : undefined
                                    }
                                    onChooseAnotherFile={chooseAnotherPdfFile}
                                    officeEnabled={officeEnabled}
                                    batchEnabled={officeFeatures.batch}
                                    onOfficeReview={openOfficeReview}
                                    onSessionPdf={setCurrentPdf}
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
                                    onChooseAnotherFile={chooseAnotherPdfFile}
                                    onConvertedFile={(file, context, profile) => {
                                        setImportedProfile(
                                            profile ? { file, choice: profile } : null,
                                        );
                                        setPdfImport({ file, context });
                                        w.importMaskingFile(file);
                                        setPdfFile(null);
                                        setPdfDestination("pdf");
                                        setDocumentFormat("office");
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
                    {reviewActive && reviewState && reviewFile ? (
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
                    ) : null}
                    {confirmedFile ? (
                        <div
                            className={
                                confirmedActive ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"
                            }
                        >
                            <ConfirmedSource
                                file={confirmedFile}
                                profile={protection}
                                onBack={chooseAnotherFile}
                                onReady={(id) => {
                                    chooseAnotherFile();
                                    openDocuments(id);
                                }}
                            />
                        </div>
                    ) : null}
                    {batchShown ? (
                        officeFeatures.batch ? (
                            <BatchWorkspace />
                        ) : OFFICE_BATCH_PREVIEW ? (
                            <BatchPreview />
                        ) : (
                            <section
                                aria-label="Пакетная обработка Office"
                                className="bg-surface mx-auto w-full max-w-2xl space-y-2 rounded-xl p-4"
                            >
                                <h1 className="text-lg font-semibold">Пакет документов</h1>
                                <p className="text-muted" role="status">
                                    {officeFeatures.loading
                                        ? "Проверяем доступность пакетной обработки…"
                                        : "На этом стенде пакетная обработка отключена. Загрузка ZIP недоступна."}
                                </p>
                            </section>
                        )
                    ) : null}
                    <div
                        className={
                            pdfShown || batchShown || xlsxActive || reviewActive || confirmedActive
                                ? "hidden"
                                : "contents"
                        }
                    >
                        {textFileActive && (
                            <header className="bg-surface flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl p-3">
                                <div>
                                    <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
                                        {w.textFileName}.txt
                                    </h1>
                                    <p className="text-muted text-sm">
                                        TXT ·{" "}
                                        {
                                            {
                                                basic: "Базовый",
                                                enhanced: "Повышенный",
                                                strict: "Строгий",
                                            }[protection]
                                        }{" "}
                                        профиль
                                    </p>
                                </div>
                                {textReview && (
                                    <Button variant="tertiary" onPress={chooseAnotherFile}>
                                        Выбрать другой файл
                                    </Button>
                                )}
                            </header>
                        )}
                        {textFileActive && (textReview || w.busy || w.error) && (
                            <OfficeProgress
                                status={
                                    w.error
                                        ? "error"
                                        : w.textReviewConfirmed
                                          ? "confirmed"
                                          : textReview
                                            ? "ready"
                                            : "processing"
                                }
                                remaining={pendingText}
                            />
                        )}
                        <div className={textReview ? "editor-grid overflow-auto" : "editor-grid"}>
                            {w.inMaskMode ? (
                                inReview ? null : (
                                    <MaskInputPane
                                        input={w.input}
                                        inputTextRef={w.inputTextRef}
                                        sourceDocRef={w.sourceDocRef}
                                        selectedFile={w.selectedFile}
                                        inFileMode={w.inFileMode}
                                        busy={w.busy}
                                        jobStatus={w.jobStatus}
                                        maskEnabled={w.maskEnabled}
                                        activeJob={w.activeJob !== null}
                                        drag={isolated || textReview ? undefined : w.drag}
                                        corrections={w.corrections}
                                        keys={w.keys}
                                        onTextChange={w.onTextChange}
                                        onSelectionChange={w.onInputSelect}
                                        onFileActionPress={
                                            isolated ? chooseAnotherFile : w.onMaskFileActionPress
                                        }
                                        onMask={() => w.handleMask(protection)}
                                        textFileName={textFileActive ? w.textFileName : null}
                                        isolatedText={isolated}
                                        reviewingText={textReview}
                                    />
                                )
                            ) : (
                                <DemaskInputPane
                                    input={w.input}
                                    inputTextRef={w.inputTextRef}
                                    sourceDocRef={w.sourceDocRef}
                                    selectedFile={w.selectedFile}
                                    inFileMode={w.inFileMode}
                                    busy={w.busy}
                                    jobStatus={w.jobStatus}
                                    batchProgress={w.batchProgress}
                                    onReplaceBatchKey={w.changeBatchKey}
                                    unmaskEnabled={w.unmaskEnabled}
                                    activeJob={w.activeJob !== null}
                                    keysInvalid={w.keysInvalid}
                                    demaskKeys={w.demaskKeys}
                                    inputTab={w.inputTab}
                                    demaskStats={w.demaskStats}
                                    drag={w.drag}
                                    onTextChange={w.onTextChange}
                                    onDemaskKeysChange={w.onDemaskKeysChange}
                                    onInputTabChange={(key) => w.update({ inputTab: key })}
                                    onDataFilePress={w.onDataFileActionPress}
                                    recoveryKeysFile={w.recoveryDraft.recoveryKeysFile}
                                    recoveryArchive={w.recoveryDraft.recoveryArchive}
                                    recoveryBatch={w.recoveryDraft.recoveryBatch}
                                    recoveryError={w.error}
                                    onCancelBatch={w.cancelBatchRecovery}
                                    recoveryIsPdf={w.recoveryDraft.recoveryFormat === "pdf"}
                                    selectingFiles={w.selectingFiles}
                                    onRecoveryReset={w.onRecoveryReset}
                                    onUnmask={() => w.handleUnmask(protection)}
                                />
                            )}

                            <div className="editor-pane">
                                {w.inMaskMode ? (
                                    inReview ? null : (
                                        <>
                                            {textReview && (
                                                <div hidden={w.textReviewConfirmed}>
                                                    <TextFileReview review={w} />
                                                </div>
                                            )}
                                            {(!textReview || w.textReviewConfirmed) && (
                                                <MaskResultPane
                                                    error={w.error}
                                                    resultTab={w.resultTab}
                                                    onResultTabChange={(key) =>
                                                        w.update({ resultTab: key })
                                                    }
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
                                                    corrections={
                                                        textFileActive ? null : w.corrections
                                                    }
                                                    selectedEntityId={w.selectedEntityId}
                                                    selection={w.selection}
                                                    canResetCorrections={
                                                        w.correctionBaseline !== null
                                                    }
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
                                                    showDownloads={!textReview}
                                                />
                                            )}
                                        </>
                                    )
                                ) : w.recoveryDraft.recoveryFormat === "pdf" ? (
                                    w.error ? (
                                        <p role="alert" className="text-danger">
                                            {w.error}
                                        </p>
                                    ) : null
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
                                <div
                                    className={
                                        !w.inMaskMode && w.recoveryDraft.recoveryFormat === "pdf"
                                            ? "flex min-h-0 flex-1 flex-col overflow-auto"
                                            : "hidden"
                                    }
                                >
                                    <PdfRecovery
                                        processingProfile={
                                            isolated
                                                ? protection
                                                : officeFeatures.basic_pdf
                                                  ? "basic"
                                                  : undefined
                                        }
                                        file={
                                            w.recoveryDraft.recoveryFormat === "pdf"
                                                ? w.recoveryDraft.selectedFile
                                                : null
                                        }
                                        keysFile={
                                            w.recoveryDraft.recoveryFormat === "pdf"
                                                ? w.recoveryDraft.recoveryKeysFile
                                                : null
                                        }
                                        archiveFile={
                                            w.recoveryDraft.recoveryFormat === "pdf"
                                                ? w.recoveryDraft.recoveryArchive
                                                : null
                                        }
                                        onReset={w.onRecoveryReset}
                                    />
                                </div>
                            </div>
                        </div>
                        {textReview && (
                            <footer className="bg-surface relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl p-3">
                                {w.textReviewConfirmed ? (
                                    <>
                                        <Button
                                            variant="tertiary"
                                            onPress={() => w.update({ textReviewConfirmed: false })}
                                        >
                                            Вернуться к рецензии
                                        </Button>
                                        {w.canDownloadResult && (
                                            <MaskDownloadActions
                                                compact
                                                canDownloadResult={w.canDownloadResult}
                                                canDownloadKeys={w.canDownloadKeys}
                                                onDownloadResult={w.downloadResult}
                                                onDownloadKeys={w.downloadKeys}
                                                onDownloadArchive={w.downloadMaskArchive}
                                            />
                                        )}
                                    </>
                                ) : (
                                    <>
                                        <p className="text-muted text-sm" role="status">
                                            {pendingText
                                                ? "Примите или отклоните оставшиеся предложения."
                                                : "Все предложения проверены. Подтвердите документ, чтобы скачать результат."}
                                        </p>
                                        <Button
                                            isDisabled={pendingText > 0}
                                            onPress={w.confirmTextReview}
                                        >
                                            Подтвердить документ
                                        </Button>
                                    </>
                                )}
                            </footer>
                        )}
                    </div>

                    <input
                        ref={w.fileInputRef}
                        type="file"
                        accept={
                            w.inMaskMode
                                ? `${ACCEPTED_EXTENSIONS.join(",")},${DOCX_MIME},${XLSX_MIME}`
                                : `.docx,.xlsx,.pdf,.txt,.yaml,.yml,.zip,${DOCX_MIME},${XLSX_MIME}`
                        }
                        multiple={!w.inMaskMode}
                        aria-label={
                            w.inMaskMode
                                ? "Загрузить Word, Excel или TXT"
                                : "Документ и YAML или ZIP-комплект"
                        }
                        hidden
                        onChange={w.inMaskMode && isolated ? undefined : w.onFileSelected}
                    />
                </main>
            )}
        </div>
    );
}
