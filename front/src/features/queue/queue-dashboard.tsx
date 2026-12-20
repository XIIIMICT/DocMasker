"use client";

import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { readErrorDetail } from "@/features/masking/mask-requests";
import { downloadBlob } from "@/features/masking/result-download";
import type { ClearResult, QueueItem, QueuePage } from "@/shared/api/generated/openapi";

import { collectDocuments } from "./download-documents";

import "./queue-dashboard.css";

type Category = "all" | "active" | "review" | "done" | "error" | "cancelled";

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
    return (
        {
            mask_text: "Маскировка текста",
            unmask_text: "Демаскировка текста",
            mask_file: "Маскировка документа",
            unmask_file: "Демаскировка документа",
        }[item.kind] ?? "Задание"
    );
}

function dateTime(value: string) {
    return new Date(value).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

export function QueueDashboard({
    onBack,
    onOpenOffice,
    onDeleteOffice,
    onClearOffice,
    workspaceBusy,
}: {
    onBack: () => void;
    onOpenOffice: (id: string) => Promise<boolean>;
    onDeleteOffice: (id: string) => void;
    onClearOffice: () => void;
    workspaceBusy: boolean;
}) {
    const [category, setCategory] = useState<Category>("all");
    const [cursors, setCursors] = useState<(string | null)[]>([null]);
    const [pageIndex, setPageIndex] = useState(0);
    const [page, setPage] = useState<QueuePage | null>(null);
    const [refresh, setRefresh] = useState(0);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [selected, setSelected] = useState<Record<string, "docx" | "xlsx">>({});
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
        if (action === "delete" && !window.confirm("Удалить задание и связанные с ним файлы?"))
            return;
        setBusy(item.id);
        setError("");
        try {
            const url =
                item.type === "office"
                    ? `/api/office/documents/${item.id}${action === "retry" ? "/retry" : ""}`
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
                next[item.id] = item.kind === "xlsx" || item.kind === "xlsm" ? "xlsx" : "docx";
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
            const files = Object.entries(selected).map(([id, extension]) => ({ id, extension }));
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
                        <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={!!busy}
                            onPress={() => void downloadSelected()}
                        >
                            Скачать документы ZIP
                        </Button>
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
                            ) : item.has_result ? (
                                <a
                                    className="personal-queue__download"
                                    href={`/api/jobs/${item.id}/result`}
                                    download
                                >
                                    Скачать ZIP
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
                            {item.type === "job" && item.category === "active" ? (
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
