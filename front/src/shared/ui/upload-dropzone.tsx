"use client";

import { CloudUpload, Page } from "@/shared/ui/icons";

import { Button } from "./button";

/** Presentation only: the owning pane retains admission, input and drag handlers. */
export function UploadDropzone({
    label,
    description,
    buttonLabel,
    onChoose,
    dragging = false,
    disabled = false,
    idle = true,
    files = [],
}: {
    label: string;
    description: string;
    buttonLabel: string;
    onChoose: () => void;
    dragging?: boolean;
    disabled?: boolean;
    idle?: boolean;
    files?: readonly File[];
}) {
    return (
        <section
            className="upload-dropzone"
            aria-label={label}
            data-dragging={dragging}
            data-disabled={disabled}
            data-empty={files.length === 0 && idle}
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
                    {files.map((file, index) => (
                        <li key={`${index}-${file.name}`}>
                            <Page aria-hidden="true" />
                            <span className="upload-dropzone__filename">{file.name}</span>
                            <span className="upload-dropzone__size">
                                {new Intl.NumberFormat("ru-RU", {
                                    maximumFractionDigits: 1,
                                }).format(file.size / 1024)}{" "}
                                КиБ
                            </span>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}
