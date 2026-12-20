"use client";

import { useRef, useState, type ChangeEvent, type DragEvent } from "react";

import type { ModeState } from "@/features/masking/types";
import { fileKind } from "@/features/masking/types";
import type { JobAccepted } from "@/shared/api/jobs";
import type { DragHandlers } from "@/shared/ui/pane-types";

import {
    pendingFormat,
    selectDocuments,
    type DocumentFormat,
    type PendingDocument,
} from "./document-formats";

type Update = (patch: Partial<ModeState>) => void;

interface FileInputDeps {
    inMaskMode: boolean;
    busy: boolean;
    dragging: boolean;
    inFileMode: boolean;
    activeJob: JobAccepted | null;
    onCancelJob: () => void;
    update: Update;
    resetResult: () => void;
    unlockKeys?: (file: File) => Promise<File>;
}

/**
 * Owns the hidden file inputs, drag/drop bookkeeping and file-action buttons.
 * DOM refs stay at this UI/workflow boundary; no request or download helper
 * receives them. `.txt` is read client-side into the text input; only `.docx`
 * becomes a selected file for the backend.
 */
export function useFileInput({
    inMaskMode,
    busy,
    dragging,
    inFileMode,
    activeJob,
    onCancelJob,
    update,
    resetResult,
    unlockKeys,
}: FileInputDeps) {
    const [maskFormat, setMaskFormat] = useState<DocumentFormat>("office");
    const [previews, setPreviews] = useState<Partial<Record<DocumentFormat, PendingDocument>>>({});
    const [pendingFiles, setPendingFiles] = useState<Partial<Record<DocumentFormat, File>>>({});
    const [formatError, setFormatError] = useState<string | null>(null);
    const format = inMaskMode ? maskFormat : "office";
    const preview = inMaskMode ? previews[format] : undefined;
    const previewFile = preview ? pendingFiles[format] : undefined;
    const generation = useRef({ mask: 0, unmask: 0 });
    const mode = inMaskMode ? "mask" : "unmask";
    const cancelRead = () => ++generation.current[mode];

    const fileInputRef = useRef<HTMLInputElement>(null);
    const keysInputRef = useRef<HTMLInputElement>(null);
    // Drag events fire for every child element; count enter/leave to know when
    // the pointer really left the drop zone.
    const dragDepth = useRef(0);

    function selectFormat(next: DocumentFormat) {
        if (busy || !inMaskMode) return;
        cancelRead();
        setFormatError(null);
        setMaskFormat(next);
        if (fileInputRef.current) fileInputRef.current.value = "";
        dragDepth.current = 0;
        if (dragging) update({ dragging: false });
    }

    function clearPreview() {
        cancelRead();
        setFormatError(null);
        setPreviews((current) => ({ ...current, [format]: undefined }));
        setPendingFiles((current) => ({ ...current, [format]: undefined }));
    }

    async function applyFiles(files: File[], keysOnly = false) {
        if (busy || !files.length) return;
        const request = cancelRead();
        const selection = selectDocuments(files, keysOnly || !inMaskMode, format);
        if ("error" in selection) {
            if (format !== "office" || preview) setFormatError(selection.error);
            else update({ error: selection.error });
            return;
        }
        if ("pending" in selection) {
            const next = pendingFormat(selection.pending.extension);
            selectFormat(next);
            setPreviews((current) => ({ ...current, [next]: selection.pending }));
            setPendingFiles((current) => ({ ...current, [next]: files[0] }));
            return;
        }
        if ("archive" in selection) {
            resetResult();
            update({
                recoveryArchive: selection.archive,
                selectedFile: null,
                input: "",
                demaskKeys: "",
                keysFile: null,
                inputTab: "data",
            });
            return;
        }
        const { data, keys } = selection;
        const patch: Partial<ModeState> = {};
        if (data || keys) patch.recoveryArchive = null;
        // Read a pair atomically. A slower read must not replace a newer file or manual edit.
        if (data && fileKind(data) === "txt") {
            try {
                patch.input = await data.text();
                patch.selectedFile = null;
                patch.textBaseName = data.name.replace(/\.txt$/i, "");
                patch.textFile = { name: data.name, size: data.size };
            } catch {
                if (request === generation.current[mode])
                    update({ error: "Не удалось прочитать текстовый файл." });
                return;
            }
        } else if (data) {
            Object.assign(patch, {
                input: "",
                textBaseName: null,
                textFile: null,
                selectedFile: data,
            });
        }
        if (keys) {
            try {
                const unprotected = unlockKeys ? await unlockKeys(keys) : keys;
                patch.demaskKeys = await unprotected.text();
                patch.keysFile = { name: keys.name, size: keys.size };
                patch.inputTab = data ? "data" : "keys";
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") return;
                if (request === generation.current[mode])
                    update({
                        error:
                            error instanceof Error &&
                            error.message === "Неверный пароль или файл ключей повреждён."
                                ? error.message
                                : "Не удалось прочитать файл ключей.",
                    });
                return;
            }
        }
        if (request !== generation.current[mode]) return;
        if (preview) clearPreview();
        resetResult();
        update(patch);
    }

    function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void applyFiles(files);
    }

    function onDragEnter(event: DragEvent<HTMLDivElement>) {
        if (busy || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        dragDepth.current += 1;
        update({ dragging: true });
    }

    function onDragOver(event: DragEvent<HTMLDivElement>) {
        if (busy || !event.dataTransfer.types.includes("Files")) return;
        // Required so the browser fires `drop` instead of opening the file.
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
    }

    function onDragLeave(event: DragEvent<HTMLDivElement>) {
        event.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) update({ dragging: false });
    }

    function onDrop(event: DragEvent<HTMLDivElement>) {
        event.preventDefault();
        dragDepth.current = 0;
        update({ dragging: false });
        if (busy) return;
        void applyFiles(Array.from(event.dataTransfer.files));
    }

    function applyKeysFile(files: File[]) {
        if (busy || !files.length) return;
        if (files.length !== 1 || !/\.ya?ml$/i.test(files[0]!.name)) {
            cancelRead();
            update({ error: "Ключи демаскировки должны быть файлом .yaml." });
            return;
        }
        void applyFiles(files, true);
    }

    function onKeysSelected(event: ChangeEvent<HTMLInputElement>) {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        applyKeysFile(files);
    }

    function onKeysDrop(event: DragEvent<HTMLDivElement>) {
        event.preventDefault();
        event.stopPropagation?.();
        dragDepth.current = 0;
        update({ dragging: false });
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 1 && !inMaskMode) void applyFiles(files);
        else applyKeysFile(files);
    }

    function chooseFiles() {
        if (!busy) fileInputRef.current?.click();
    }

    /**
     * The masking and demasking data-file buttons are semantically identical:
     * both cancel an active job, otherwise remove the selected file or open
     * the same hidden picker. They stay two names in the view-model, but share
     * one implementation so the two paths cannot drift apart.
     */
    function onDataFileActionPress() {
        if (activeJob) {
            onCancelJob();
            return;
        }
        if (busy) return;
        if (inFileMode) {
            // Removing the input must also drop the previous result (including
            // the "nothing was masked" notice).
            cancelRead();
            resetResult();
            update({
                selectedFile: null,
                recoveryArchive: null,
                textBaseName: null,
                textFile: null,
            });
            if (fileInputRef.current) {
                fileInputRef.current.value = "";
            }
        } else {
            fileInputRef.current?.click();
        }
    }

    const drag: DragHandlers = {
        dragging,
        onDragEnter,
        onDragOver,
        onDragLeave,
        onDrop,
    };

    function onKeysFileActionPress() {
        if (busy) return;
        keysInputRef.current?.click();
    }

    return {
        format,
        selectFormat,
        preview,
        previewFile,
        clearPreview,
        formatError,
        chooseFiles,
        cancelRead,
        fileInputRef,
        keysInputRef,
        drag,
        onFileSelected,
        onKeysSelected,
        onKeysDrop,
        onMaskFileActionPress: onDataFileActionPress,
        onDataFileActionPress,
        onKeysFileActionPress,
    };
}
