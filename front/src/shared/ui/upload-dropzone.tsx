"use client";

import { Button } from "@heroui/react";
import { CloudUpload, Page } from "iconoir-react";

import type { FileInfo } from "@/features/masking/document-formats";

const sizeFormatter = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

/** The owning pane handles drag events, validation and file reading. */
export function UploadDropzone({
    label,
    description,
    buttonLabel,
    onChoose,
    dragging,
    disabled = false,
    files = [],
}: {
    label: string;
    description: string;
    buttonLabel: string;
    onChoose: () => void;
    dragging: boolean;
    disabled?: boolean;
    files?: readonly FileInfo[];
}) {
    return (
        <section
            className="upload-dropzone"
            aria-label={label}
            data-dragging={dragging}
            data-populated={files.length > 0}
        >
            <div className="upload-dropzone__area">
                <span className="upload-dropzone__icon" aria-hidden="true">
                    <CloudUpload />
                </span>
                <div className="upload-dropzone__copy">
                    <p className="upload-dropzone__title">
                        {dragging && !disabled ? "Отпустите файлы здесь" : label}
                    </p>
                    <p className="upload-dropzone__description">{description}</p>
                </div>
                <Button variant="secondary" isDisabled={disabled} onPress={onChoose}>
                    {buttonLabel}
                </Button>
            </div>
            {files.length ? (
                <ul className="upload-dropzone__files" aria-label="Выбранные файлы">
                    {files.map((file) => (
                        <li key={file.name}>
                            <Page aria-hidden="true" />
                            <span>{file.name}</span>
                            <small>
                                {file.size < 1024
                                    ? file.size + " Б"
                                    : sizeFormatter.format(file.size / 1024) + " КиБ"}
                            </small>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}
