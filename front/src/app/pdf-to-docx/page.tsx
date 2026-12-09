"use client";

import { Input } from "@heroui/react";
import { useState } from "react";

import {
    PdfToDocxWorkspace,
    type PdfImportContext,
} from "@/features/pdf-to-docx/pdf-to-docx-workspace";
import { Button } from "@/shared/ui/button";
import { DocxViewer } from "@/shared/ui/docx-viewer";
import { PaletteChooser } from "@/shared/ui/palette-provider";

/** Local integration harness; the PDF hub consumes the component directly. */
export default function PdfToDocxPage() {
    const [file, setFile] = useState<File | null>(null);
    const [converted, setConverted] = useState(false);
    const [result, setResult] = useState<Blob | null>(null);
    const [destination, setDestination] = useState<"docx" | "xlsx">("docx");
    const [context, setContext] = useState<PdfImportContext | null>(null);
    return (
        <main className="p-4">
            <PaletteChooser />
            <Button variant="tertiary" onPress={() => setDestination("docx")}>
                Word
            </Button>
            <Button variant="tertiary" onPress={() => setDestination("xlsx")}>
                Excel
            </Button>
            {!file ? (
                <>
                    <h1>PDF → Word — локальная проверка</h1>
                    <Input
                        type="file"
                        accept="application/pdf,.pdf"
                        aria-label="Скан PDF"
                        onChange={(event) => {
                            setFile(event.target.files?.[0] ?? null);
                            setConverted(false);
                            setResult(null);
                        }}
                    />
                </>
            ) : (
                <PdfToDocxWorkspace
                    file={file}
                    destination={destination}
                    onChooseAnotherFile={() => setFile(null)}
                    onConvertedFile={(result, context) => {
                        const url = URL.createObjectURL(result);
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = result.name;
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                        setConverted(true);
                        setResult(result);
                        setContext(context ?? null);
                    }}
                />
            )}
            {converted && (
                <p role="status">
                    Файл создан. Откройте его в обычном режиме Word или Excel, включите нужные типы,
                    проверьте каждое предложение и скачайте документ и отдельный YAML.
                </p>
            )}
            {context && (
                <output data-pdf-import-context={JSON.stringify(context)}>
                    Подсказки сумм на проверке: {context.candidates.length}
                </output>
            )}
            {result && result.type.includes("wordprocessingml") && (
                <section aria-label="Созданный Word">
                    <DocxViewer blob={result} />
                </section>
            )}
        </main>
    );
}
