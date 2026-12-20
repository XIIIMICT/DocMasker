"use client";

import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { readErrorDetail } from "@/features/masking/mask-requests";
import { downloadBlob } from "@/features/masking/result-download";
import { strongerProfile, type ProtectionProfile } from "@/features/protection/profile";
import type {
    ClearResult,
    QueueItem as GeneratedQueueItem,
    QueuePage as GeneratedQueuePage,
} from "@/shared/api/generated/openapi";

import { collectDocuments } from "./download-documents";

import "./queue-dashboard.css";

type Category = "all" | "active" | "review" | "done" | "error" | "cancelled";
type QueueItem = Omit<GeneratedQueueItem, "type"> & {
    type: GeneratedQueueItem["type"] | "pdf";
    processing_profile?: ProtectionProfile;
};
type QueuePage = Omit<GeneratedQueuePage, "items"> & { items: QueueItem[] };

const filters: { id: Category; label: string }[] = [
    { id: "all", label: "Все" },
    { id: "active", label: "В работе" },
    { id: "review", label: "К проверке" },
    { id: "done", label: "Готово" },
    { id: "error", label: "Ошибки" },
    { id: "cancelled", label: "Отменены" },
];

const stateNames: Record<string, string> = {
    found: "Подготовка",
    staging: "Подготовка",
    queued: "В очереди",
    processing: "В работе",
    read: "В работе",
    running: "В работе",
    cancelling: "Отменяется",
    ready: "К проверке",
    confirmed: "Готово",
    succeeded: "Готово",
    error: "Ошибка",
    failed: "Ошибка",
    cancelled: "Отменено",
    expired: "Срок истёк",
};

function itemName(item: QueueItem) {
    if (item.name) return item.name;
    if (item.type === "office") return `Документ ${item.kind.toUpperCase()}`;
    if (item.type === "pdf")
        return (
            {
                mask_analyze: "Проверка PDF",
                mask_rotate: "Поворот PDF",
                convert_analyze: "Распознавание PDF",
                convert_rotate: "Поворот распознанной страницы",
                mask_export: "Маскировка PDF",
                mask_export_reversible: "Маскировка PDF с ключами",
                convert_docx: "PDF в DOCX",
                convert_xlsx: "PDF в XLSX",
                restore: "Восстановление PDF",
            }[item.kind] ?? "Задание PDF"
        );
    return (
        {
            mask_text: "Маскировка текста",
            unmask_text: "Демаскировка текста",
            mask_file: "Маскировка документа",
            unmask_file: "Демаскировка документа",
            restore_original: "Восстановление документа",
        }[item.kind] ?? "Задание"
    );
}

function dateTime(value: string) {
    return new Date(value).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

export function QueueDashboard({
    onBack,
    onOpenOffice,
    onOpenPdf = async () => false,
    onDeleteOffice,
    onDeletePdf = () => {},
    onClearOffice,
    onClearPdf = () => {},
    workspaceBusy,
    requestPassword,
    protection = "basic",
}: {
    onBack: () => void;
    onOpenOffice: (id: string) => Promise<boolean>;
    onOpenPdf?: (id: string, target: "pdf" | "docx") => Promise<boolean>;
    onDeleteOffice: (id: string) => void;
    onDeletePdf?: (id: string) => void;
    onClearOffice: () => void;
    onClearPdf?: () => void;
    workspaceBusy: boolean;
    requestPassword: (minimum: number) => Promise<string>;
    protection?: ProtectionProfile;
}) {
    const [category, setCategory] = useState<Category>("all");
    const [cursors, setCursors] = useState<(string | null)[]>([null]);
    const [pageIndex, setPageIndex] = useState(0);
    const [page, setPage] = useState<QueuePage | null>(null);
    const [refresh, setRefresh] = useState(0);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [selected, setSelected] = useState<
        Record<string, { extension: "docx" | "xlsx"; protection: ProtectionProfile }>
    >({});
    const archiveRequest = useRef<AbortController | null>(null);
    const mounted = useRef(true);
    const cursor = cursors[pageIndex] ?? null;
    const selectedCount = Object.keys(selected).length;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            archiveRequest.current?.abort();
        };
    }, []);

    useEffect(() => {
        let controller = new AbortController();
        const load = async () => {
            controller.abort();
            controller = new AbortController();
            const signal = controller.signal;
            const params = new URLSearchParams({ category });
            if (cursor) params.set("cursor", cursor);
            try {
                const response = await fetch(`/api/queue?${params}`, { cache: "no-store", signal });
                if (!response.ok) throw new Error(await readErrorDetail(response));
                const value = (await response.json()) as QueuePage;
                if (!signal.aborted) {
                    setPage(value);
                    setError("");
                }
            } catch (cause) {
                if (!signal.aborted)
                    setError(
                        cause instanceof Error ? cause.message : "Не удалось загрузить очередь.",
                    );
            }
        };
        void load();
        const timer = setInterval(() => void load(), 5000);
        return () => {
            clearInterval(timer);
            controller.abort();
        };
    }, [category, cursor, refresh]);

    function selectCategory(next: Category) {
        setCategory(next);
        setCursors([null]);
        setPageIndex(0);
        setPage(null);
    }

    async function perform(item: QueueItem, action: "cancel" | "delete" | "retry") {
        if (busy) return;
        if (
            action === "retry" &&
            item.processing_profile === "strict" &&
            !window.confirm("Для повтора будет использован одноразовый обработчик. Продолжить?")
        )
            return;
        if (action === "delete" && !window.confirm("Удалить задание и связанные с ним файлы?"))
            return;
        setBusy(item.id);
        setError("");
        try {
            const url =
                item.type === "office"
                    ? `/api/office/documents/${item.id}${action === "retry" ? "/retry" : ""}`
                    : item.type === "pdf" && action === "retry"
                      ? `/api/pdf/jobs/${item.id}/retry`
                      : action === "retry"
                        ? `/api/queue/jobs/${item.id}/retry`
                        : action === "cancel"
                          ? `/api/jobs/${item.id}`
                          : `/api/queue/jobs/${item.id}`;
            const response = await fetch(url, { method: action === "retry" ? "POST" : "DELETE" });
            if (!response.ok && !(action === "delete" && response.status === 404))
                throw new Error(await readErrorDetail(response));
            if (action === "delete" && item.type === "office") {
                onDeleteOffice(item.id);
                setSelected((value) => {
                    const next = { ...value };
                    delete next[item.id];
                    return next;
                });
            }
            if (action === "delete" && item.type === "pdf") onDeletePdf(item.id);
            setRefresh((value) => value + 1);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось изменить задание.");
        } finally {
            setBusy(null);
        }
    }

    async function clearAll() {
        if (busy || !window.confirm("Очистить все задания и удалить связанные с ними файлы?"))
            return;
        setBusy("all");
        setError("");
        setNotice("");
        try {
            const response = await fetch("/api/queue", { method: "DELETE" });
            if (!response.ok) throw new Error(await readErrorDetail(response));
            const result = (await response.json()) as ClearResult;
            onClearOffice();
            onClearPdf();
            setSelected({});
            setNotice(
                `Очистка запрошена для ${result.pending} заданий. Файлы удаляются в фоновом режиме.`,
            );
            setCategory("all");
            setCursors([null]);
            setPageIndex(0);
            setRefresh((value) => value + 1);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось очистить очередь.");
        } finally {
            setBusy(null);
        }
    }

    function toggleSelection(item: QueueItem) {
        setSelected((value) => {
            const next = { ...value };
            if (item.id in next) delete next[item.id];
            else if (Object.keys(next).length < 20)
                next[item.id] = {
                    extension: item.kind === "xlsx" || item.kind === "xlsm" ? "xlsx" : "docx",
                    protection: strongerProfile(item.processing_profile ?? "basic", protection),
                };
            return next;
        });
    }

    async function downloadSelected() {
        if (busy || !selectedCount) return;
        const controller = new AbortController();
        archiveRequest.current = controller;
        setBusy("archive");
        setError("");
        setNotice("Подготавливаем архив документов…");
        try {
            const files = Object.entries(selected).map(([id, entry]) => ({
                id,
                extension: entry.extension,
            }));
            const blob = await collectDocuments(files, controller.signal, (completed, total) =>
                setNotice(`Подготовлено документов: ${completed} из ${total}.`),
            );
            if (!controller.signal.aborted) {
                downloadBlob(blob, "документы.zip");
                setNotice("Архив содержит только документы. Ключи скачиваются отдельно.");
            }
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось собрать архив.");
            else if (mounted.current) setNotice("Сборка архива отменена.");
        } finally {
            if (archiveRequest.current === controller) {
                archiveRequest.current = null;
                if (mounted.current) setBusy(null);
            }
        }
    }

    async function downloadPairs(encryptArchive: boolean) {
        if (busy || !selectedCount) return;
        const controller = new AbortController();
        archiveRequest.current = controller;
        setBusy("archive");
        setError("");
        setNotice("");
        try {
            const minimumProfile = Object.values(selected).reduce(
                (level, entry) => strongerProfile(level, entry.protection),
                protection,
            );
            const minimum = minimumProfile === "strict" ? 12 : 8;
            const password =
                encryptArchive || minimumProfile !== "basic"
                    ? await requestPassword(minimum)
                    : null;
            const ids = Object.keys(selected);
            const pairs: Blob[] = [];
            let size = 0;
            for (const id of ids) {
                controller.signal.throwIfAborted();
                const response = await fetch(`/api/office/documents/${id}/artifacts/pair`, {
                    cache: "no-store",
                    signal: controller.signal,
                });
                if (!response.ok) throw new Error(await readErrorDetail(response));
                const pair = await response.blob();
                size += pair.size;
                if (size > 100 * 1024 ** 2) throw new Error("Размер комплекта превышает 100 МиБ.");
                pairs.push(pair);
                setNotice(`Подготовлено пар: ${pairs.length} из ${ids.length}.`);
            }
            const { makePairsArchive } = await import("@/features/protection/archive");
            const blob = await makePairsArchive(
                pairs,
                password,
                minimum,
                controller.signal,
                encryptArchive || minimumProfile === "strict",
            );
            if (!controller.signal.aborted) {
                downloadBlob(blob, "комплект документов и ключей.zip");
                setNotice(
                    password
                        ? "Комплект содержит защищённые ключи восстановления. Передавайте пароль отдельно."
                        : "Комплект содержит ключи восстановления. Передавайте их отдельно от документов.",
                );
            }
        } catch (cause) {
            if (
                !(cause instanceof DOMException && cause.name === "AbortError") &&
                !controller.signal.aborted
            )
                setError(cause instanceof Error ? cause.message : "Не удалось собрать комплект.");
            else if (mounted.current) setNotice("Сборка комплекта отменена.");
        } finally {
            if (archiveRequest.current === controller) {
                archiveRequest.current = null;
                if (mounted.current) setBusy(null);
            }
        }
    }

    async function downloadPdfKeys(item: QueueItem) {
        if (busy) return;
        setBusy(item.id);
        setError("");
        try {
            const minimum =
                strongerProfile(protection, item.processing_profile ?? "basic") === "strict"
                    ? 12
                    : 8;
            const password = await requestPassword(minimum);
            const { pdfFile } = await import("@/features/pdf/api");
            const { protectKeys } = await import("@/features/protection/crypto");
            downloadBlob(
                await protectKeys(await pdfFile(item.id, "keys.yaml"), password, minimum),
                "ключи PDF.yaml",
            );
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setError(cause instanceof Error ? cause.message : "Не удалось скачать ключи.");
        } finally {
            setBusy(null);
        }
    }

    async function downloadProtectedJob(item: QueueItem, keysOnly: boolean) {
        if (busy) return;
        setBusy(item.id);
        setError("");
        try {
            const level = strongerProfile(protection, item.processing_profile ?? "basic");
            const minimum = level === "strict" ? 12 : 8;
            const password = keysOnly ? await requestPassword(minimum) : null;
            const response = await fetch(`/api/jobs/${item.id}/result`, { cache: "no-store" });
            if (!response.ok) throw new Error(await readErrorDetail(response));
            const blob = await response.blob();
            if (!blob.size || blob.size > 60 * 1024 ** 2)
                throw new Error("Результат задания слишком большой.");
            const { default: JSZip } = await import("jszip");
            const archive = await JSZip.loadAsync(await blob.arrayBuffer());
            const entries = Object.values(archive.files).filter((entry) => !entry.dir);
            let result: Blob;
            let name: string;
            if (item.kind === "mask_text") {
                const json = archive.file("result.json");
                if (!json) throw new Error("Результат задания недоступен.");
                const raw = await json.async("string");
                if (raw.length > 4 * 1024 ** 2)
                    throw new Error("Результат задания слишком большой.");
                const payload: unknown = JSON.parse(raw);
                if (
                    !payload ||
                    typeof payload !== "object" ||
                    !("text" in payload) ||
                    typeof payload.text !== "string" ||
                    !("keys" in payload) ||
                    typeof payload.keys !== "string"
                )
                    throw new Error("Результат задания повреждён.");
                result = new Blob([keysOnly ? payload.keys : payload.text], {
                    type: keysOnly ? "application/yaml" : "text/plain",
                });
                name = keysOnly ? "ключи.yaml" : "результат.txt";
            } else {
                const candidates = entries.filter((entry) =>
                    keysOnly ? /\.yaml$/i.test(entry.name) : /\.docx$/i.test(entry.name),
                );
                if (candidates.length !== 1 || !candidates[0])
                    throw new Error("Результат задания повреждён.");
                result = await candidates[0].async("blob");
                name = keysOnly ? "ключи.yaml" : "результат.docx";
            }
            if (keysOnly && password) {
                const { protectKeys } = await import("@/features/protection/crypto");
                result = await protectKeys(result, password, minimum);
            }
            downloadBlob(result, name);
        } catch (cause) {
            if (!(cause instanceof DOMException && cause.name === "AbortError"))
                setError(cause instanceof Error ? cause.message : "Не удалось скачать результат.");
        } finally {
            setBusy(null);
        }
    }

    return (
        <section className="personal-queue" aria-label="Очередь заданий">
            <div className="personal-queue__top">
                <div>
                    <h1>Очередь заданий</h1>
                    <p>Ваши документы и результаты доступны до окончания срока хранения.</p>
                </div>
                <Button variant="secondary" onPress={onBack}>
                    Вернуться к работе
                </Button>
            </div>
            <div className="personal-queue__counters">
                {filters.slice(1, 5).map((filter) => (
                    <button key={filter.id} type="button" onClick={() => selectCategory(filter.id)}>
                        <strong>{page?.counts[filter.id] ?? "—"}</strong>
                        <span>{filter.label}</span>
                    </button>
                ))}
            </div>
            <div className="personal-queue__filters" aria-label="Фильтры очереди">
                {filters.map((filter) => (
                    <Button
                        key={filter.id}
                        size="sm"
                        variant={category === filter.id ? "primary" : "tertiary"}
                        onPress={() => selectCategory(filter.id)}
                    >
                        {filter.label} {page?.counts[filter.id] ?? ""}
                    </Button>
                ))}
                <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={!!busy || !page?.counts.all}
                    onPress={() => void clearAll()}
                >
                    Очистить всё
                </Button>
            </div>
            {selectedCount ? (
                <div className="personal-queue__archive">
                    <span>
                        Выбрано документов: {selectedCount} из 20. Ключи скачиваются отдельно.
                    </span>
                    {busy === "archive" ? (
                        <Button
                            size="sm"
                            variant="tertiary"
                            onPress={() => archiveRequest.current?.abort()}
                        >
                            Отменить сборку
                        </Button>
                    ) : (
                        <div className="personal-queue__actions">
                            <Button
                                size="sm"
                                variant="secondary"
                                isDisabled={!!busy}
                                onPress={() => void downloadSelected()}
                            >
                                Скачать документы ZIP
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                isDisabled={!!busy}
                                onPress={() => void downloadPairs(false)}
                            >
                                Скачать комплект ZIP
                            </Button>
                            <Button
                                size="sm"
                                variant="secondary"
                                isDisabled={!!busy}
                                onPress={() => void downloadPairs(true)}
                            >
                                Скачать комплект ZIP с паролем
                            </Button>
                        </div>
                    )}
                </div>
            ) : null}
            {error ? (
                <p role="alert" className="personal-queue__error">
                    {error}
                </p>
            ) : null}
            {notice ? (
                <p role="status" className="personal-queue__notice">
                    {notice}
                </p>
            ) : null}
            {!page && !error ? <p role="status">Загрузка очереди…</p> : null}
            {page && page.items.length === 0 ? (
                <p className="personal-queue__empty">Здесь пока нет заданий.</p>
            ) : null}
            <div className="personal-queue__list">
                {page?.items.map((item) => (
                    <article key={`${item.type}:${item.id}`} className="personal-queue__item">
                        <div className="personal-queue__item-main">
                            {item.type === "office" && item.has_result ? (
                                <label className="personal-queue__select">
                                    <input
                                        type="checkbox"
                                        checked={item.id in selected}
                                        disabled={
                                            !!busy ||
                                            (!(item.id in selected) && selectedCount >= 20)
                                        }
                                        onChange={() => toggleSelection(item)}
                                    />
                                    <span>Добавить в архив</span>
                                </label>
                            ) : null}
                            <strong>{itemName(item)}</strong>
                            <span>
                                {stateNames[item.state] ?? "Обработка"} · создано{" "}
                                {dateTime(item.created_at)}
                            </span>
                            {item.expires_at ? (
                                <small>Хранение до {dateTime(item.expires_at)}</small>
                            ) : null}
                            {item.error_detail ? (
                                <small className="personal-queue__error">{item.error_detail}</small>
                            ) : null}
                            {item.category === "active" ? (
                                <div className="personal-queue__progress">
                                    <progress
                                        max={100}
                                        value={item.progress}
                                        aria-label={`Обработка: ${itemName(item)}`}
                                    />
                                    <span>{item.progress}%</span>
                                </div>
                            ) : null}
                        </div>
                        <div className="personal-queue__actions">
                            {item.type === "office" ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={workspaceBusy || !!busy}
                                    onPress={() =>
                                        void onOpenOffice(item.id).then((opened) => {
                                            if (!opened)
                                                setError(
                                                    "Не удалось открыть документ. Обновите очередь.",
                                                );
                                        })
                                    }
                                >
                                    Открыть
                                </Button>
                            ) : item.type === "pdf" && item.category === "review" ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={workspaceBusy || !!busy}
                                    onPress={() =>
                                        void onOpenPdf(
                                            item.id,
                                            item.kind.startsWith("mask_") ? "pdf" : "docx",
                                        ).then((opened) => {
                                            if (!opened)
                                                setError(
                                                    "Не удалось открыть проверку PDF. Обновите очередь.",
                                                );
                                        })
                                    }
                                >
                                    Открыть проверку
                                </Button>
                            ) : item.type === "pdf" && item.has_result ? (
                                <>
                                    <a
                                        className="personal-queue__download"
                                        href={`/api/pdf/jobs/${item.id}/files/${item.kind.startsWith("mask_export") ? "masked.pdf" : item.kind === "restore" ? "restored.pdf" : item.kind === "convert_xlsx" ? "recognized.xlsx" : "recognized.docx"}`}
                                        download
                                    >
                                        Скачать файл
                                    </a>
                                    {item.kind === "mask_export_reversible" ? (
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            isDisabled={!!busy}
                                            onPress={() => void downloadPdfKeys(item)}
                                        >
                                            Скачать ключи с паролем
                                        </Button>
                                    ) : null}
                                </>
                            ) : item.has_result &&
                              ["mask_text", "mask_file"].includes(item.kind) &&
                              strongerProfile(protection, item.processing_profile ?? "basic") !==
                                  "basic" ? (
                                <>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        isDisabled={!!busy}
                                        onPress={() => void downloadProtectedJob(item, false)}
                                    >
                                        Скачать результат
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="tertiary"
                                        isDisabled={!!busy}
                                        onPress={() => void downloadProtectedJob(item, true)}
                                    >
                                        Скачать ключи с паролем
                                    </Button>
                                </>
                            ) : item.has_result ? (
                                <a
                                    className="personal-queue__download"
                                    href={
                                        item.kind === "restore_original"
                                            ? `/api/office/recover/${item.id}`
                                            : `/api/jobs/${item.id}/result`
                                    }
                                    download
                                >
                                    {item.kind === "restore_original"
                                        ? "Скачать оригинал"
                                        : "Скачать ZIP"}
                                </a>
                            ) : null}
                            {item.retryable ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={!!busy}
                                    onPress={() => void perform(item, "retry")}
                                >
                                    Повторить анализ
                                </Button>
                            ) : null}
                            {item.type !== "office" && item.category === "active" ? (
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isDisabled={!!busy}
                                    onPress={() => void perform(item, "cancel")}
                                >
                                    Отменить
                                </Button>
                            ) : (
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    isDisabled={workspaceBusy || !!busy}
                                    onPress={() => void perform(item, "delete")}
                                >
                                    Удалить
                                </Button>
                            )}
                        </div>
                    </article>
                ))}
            </div>
            <div className="personal-queue__pages">
                <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={pageIndex === 0}
                    onPress={() => setPageIndex((value) => value - 1)}
                >
                    Назад
                </Button>
                <span>Страница {pageIndex + 1}</span>
                <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={!page?.next_cursor}
                    onPress={() => {
                        if (!page?.next_cursor) return;
                        setCursors((value) => [...value.slice(0, pageIndex + 1), page.next_cursor]);
                        setPageIndex((value) => value + 1);
                    }}
                >
                    Дальше
                </Button>
            </div>
        </section>
    );
}
