import { fileKind } from "./types";

export type DocumentFormat = "office" | "batch" | "pdf";
export type FileInfo = Pick<File, "name" | "size">;
export type PendingExtension = "rtf" | "xlsx" | "xlsm" | "zip" | "pdf";
export type PendingDocument = FileInfo & { extension: PendingExtension };

export const ACCEPT_BY_FORMAT = {
    office: ".docx,.xlsx,.xlsm,.rtf,.txt,.pdf,.zip",
    batch: ".zip",
    pdf: ".pdf",
} as const;
export const RECOVERY_ACCEPT = ".docx,.xlsx,.txt,.pdf,.yaml,.yml,.zip";

export function pendingFormat(extension: PendingExtension): DocumentFormat {
    return extension === "zip" ? "batch" : extension === "pdf" ? "pdf" : "office";
}

function pendingExtension(file: File): PendingExtension | null {
    const extension = file.name.toLowerCase().split(".").at(-1);
    switch (extension) {
        case "xlsx":
        case "xlsm":
        case "rtf":
        case "pdf":
        case "zip":
            return file.name.includes(".") ? extension : null;
        default:
            return null;
    }
}

type Selection =
    | { error: string }
    | { pending: PendingDocument }
    | { archive: File }
    | { data: File | null; keys: File | null };

const isKey = (file: File) => /\.ya?ml$/i.test(file.name);

/** Preliminary admission only. A preview of an unavailable format never reaches an API. */
export function selectDocuments(
    files: File[],
    recovery: boolean,
    format: DocumentFormat,
): Selection {
    const keys = files.filter(isKey);
    const data = files.filter((file) => !isKey(file));
    if (recovery) {
        if (!files.length || keys.length > 1 || data.length > 1)
            return { error: "Выберите один документ и один файл ключей YAML." };
    } else if (files.length !== 1) {
        return { error: "Выберите один файл для маскировки." };
    } else if (keys.length) {
        return { error: "Для загрузки ключей выберите режим «Демаскировка»." };
    }
    const document = data[0] ?? null;
    const key = keys[0] ?? null;
    const extension = document && pendingExtension(document);
    if (recovery && document && extension === "zip") {
        if (key) return { error: "Для восстановления комплекта выберите только ZIP-архив." };
        if (!document.size || document.size > 100 * 1024 ** 2)
            return { error: "Размер комплекта должен быть не больше 100 МиБ." };
        return { archive: document };
    }
    if (!recovery && format !== "office" && (!extension || pendingFormat(extension) !== format))
        return { error: format === "pdf" ? "Выберите один файл PDF." : "Выберите один ZIP-архив." };
    if (files.some((file) => !file.size)) return { error: "Файл пуст. Выберите другой файл." };
    const limit =
        extension === "pdf" && recovery
            ? 128
            : extension === "zip"
              ? 20
              : extension === "rtf" && !recovery
                ? 8
                : 25;
    if (document && document.size > limit * 1024 ** 2)
        return { error: "Размер документа превышает " + limit + " МиБ." };
    if (key && key.size > 56 * 1024 ** 2)
        return { error: "Файл ключей слишком большой. Допустимо до 56 МиБ." };
    if (document && extension && !recovery) {
        return { pending: { extension, name: document.name, size: document.size } };
    }
    if (
        document &&
        !(recovery && (extension === "xlsx" || extension === "pdf")) &&
        (extension || !fileKind(document))
    )
        return {
            error: recovery
                ? "Выберите DOCX, XLSX, PDF или TXT и ключи в формате YAML."
                : "Выберите DOCX, RTF, XLSX, XLSM, TXT, PDF или ZIP.",
        };
    return { data: document, keys: key };
}
