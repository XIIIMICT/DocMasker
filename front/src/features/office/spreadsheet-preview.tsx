"use client";

import { useMemo, useState } from "react";

import { XlsxPreviewPane } from "@/features/masking/xlsx-preview-pane";
import { cellKey, type XlsxProposal } from "@/features/masking/xlsx-review-data";

import type { OfficeDocument } from "./api";

/** Reuse the existing styled workbook renderer after server-side admission. */
export function OfficeSpreadsheet({
    document,
    source,
    selectedId,
    onSelect,
}: {
    document: OfficeDocument;
    source: Blob | null;
    selectedId: string | null;
    onSelect: (id: string) => void;
}) {
    const [activeSheet, setActiveSheet] = useState("");
    const original = useMemo(() => new File(source ? [source] : [], "source.xlsx"), [source]);
    const { proposals, byCell } = useMemo(() => {
        const decisions = new Map(document.decisions.map((item) => [item.id, item.accepted]));
        const automatic = document.review?.proposals ?? [];
        const manual = document.decisions.filter(
            (item) =>
                item.review_kind === "manual" &&
                !automatic.some((candidate) => candidate.id === item.id),
        );
        const proposals: XlsxProposal[] = [...automatic, ...manual].map((item) => {
            const boundary = item.part.lastIndexOf("!");
            const sheet = item.part.slice(0, boundary),
                cell = item.part.slice(boundary + 1);
            const row = Number(cell.match(/[0-9]+$/)?.[0] ?? 1);
            let column = 0;
            for (const letter of cell.replace(/[0-9]/g, ""))
                column = column * 26 + letter.charCodeAt(0) - 64;
            return {
                ...item,
                sheet,
                cell,
                row,
                column,
                value: item.container_text,
                assigned: false,
                decision: decisions.has(item.id)
                    ? decisions.get(item.id)
                        ? "accepted"
                        : "rejected"
                    : "pending",
            };
        });
        const byCell = new Map<string, XlsxProposal[]>();
        for (const item of proposals) {
            const key = cellKey(item.sheet, item.cell);
            byCell.set(key, [...(byCell.get(key) ?? []), item]);
        }
        return { proposals, byCell };
    }, [document]);
    return (
        <XlsxPreviewPane
            source={source}
            originalFile={original}
            reviewSessionId={null}
            sheets={document.review?.sheets ?? []}
            activeSheet={activeSheet || document.review?.sheets?.[0]?.name || ""}
            onSheetChange={setActiveSheet}
            mode="original"
            onMode={() => {}}
            masked={null}
            previewError={null}
            onRetry={() => {}}
            selected={proposals.find((item) => item.id === selectedId) ?? null}
            byCell={byCell}
            searchHits={[]}
            selectedSearchHit={null}
            onSelect={(item) => onSelect(item.id)}
            onSearchHitSelect={() => {}}
            assignments={[]}
            onAssign={() => {}}
            allowedTypes={document.selected_types}
            busy={false}
            pending={0}
            loading={!source}
            loadError={null}
            interactive={false}
            sourceOnly
        />
    );
}
