"use client";

import { Drawer, ProgressBar } from "@heroui/react";
import { useRef, useState, type ReactNode } from "react";

import type { Profile } from "@/features/protection/download";
import { Button } from "@/shared/ui/button";

import { counters, measuredProgress, stableOrder, type QueueState } from "./queue-model";

import "./queue-dashboard.css";

export type QueueRow = {
    key: string;
    id: string;
    name: string;
    profile?: Profile;
    expires: number;
    state: QueueState;
    stage: ReactNode;
    phase: string;
    progress?: number;
    action?: ReactNode;
    extra?: ReactNode;
    remove: ReactNode;
};
const profiles = { basic: "Базовый", enhanced: "Повышенный", strict: "Строгий" };
const labels: Record<QueueState, string> = {
    queued: "В очереди",
    running: "В работе",
    review: "К проверке",
    export: "К выгрузке",
    error: "Ошибка",
    cancelled: "Отменён",
};
export function QueueDashboard({ rows, now }: { rows: QueueRow[]; now: number }) {
    const order = useRef<string[]>([]);
    order.current = stableOrder(
        order.current,
        rows.map((row) => row.key),
    );
    const [selected, setSelected] = useState<string | null>(null);
    const [drawer, setDrawer] = useState(false);
    const [search, setSearch] = useState("");
    const [filter, setFilter] = useState("all");
    const [profile, setProfile] = useState("all");
    const [format, setFormat] = useState("all");
    const [urgent, setUrgent] = useState(false);
    const count = counters(rows, now);
    const ordered = order.current.flatMap((key) => rows.find((row) => row.key === key) ?? []);
    const visible = ordered.filter(
        (row) =>
            row.name.toLocaleLowerCase("ru").includes(search.toLocaleLowerCase("ru")) &&
            (filter === "all" ||
                (filter === "active"
                    ? ["queued", "running"].includes(row.state)
                    : row.state === filter)) &&
            (profile === "all" || row.profile === profile) &&
            (format === "all" || row.name.split(".").at(-1)?.toLowerCase() === format) &&
            (!urgent || (row.expires > now && row.expires - now <= 900_000)),
    );
    const current = rows.find((row) => row.key === selected) ?? visible[0];
    const deadline = (row: QueueRow) =>
        !Number.isFinite(row.expires)
            ? "Нет данных"
            : row.expires <= now
              ? "Срок истёк"
              : row.expires - now <= 900_000
                ? `через ${Math.ceil((row.expires - now) / 60_000)} мин`
                : `до ${new Date(row.expires).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })}`;
    const details = current ? (
        <div className={"queue-b-details"}>
            <p className="text-muted text-xs">ДЕТАЛИ ЗАДАНИЯ · {labels[current.state]}</p>
            <h2 className="text-xl font-semibold break-all">{current.name}</h2>
            <p className="text-muted text-sm">
                {current.name.split(".").at(-1)?.toUpperCase()} · ИБ{" "}
                {current.profile ? profiles[current.profile] : "Нет данных"}
            </p>
            <div className={"queue-b-deadline"}>
                Удалится: {deadline(current)}
                {Number.isFinite(current.expires) && (
                    <p className="text-sm">{new Date(current.expires).toLocaleString("ru")}</p>
                )}
            </div>
            {current.stage}
            <div className="flex flex-wrap gap-2">
                {current.action}
                {current.extra}
                {current.remove}
            </div>
            <p className="text-muted text-xs break-all">Задание {current.id}</p>
        </div>
    ) : (
        <p className="text-muted p-4">Выберите задание</p>
    );
    return (
        <div className={"queue-b-dashboard"}>
            <div className={"queue-b-counters"}>
                {[
                    [count.active, "В работе", "Включая очередь"],
                    [count.review, "К проверке", "Действие оператора"],
                    [count.error, "Ошибки", "Нужно внимание"],
                    [count.soon, "Скоро удалится", "Менее 15 минут"],
                ].map(([value, name, note]) => (
                    <div key={name}>
                        <strong>{value}</strong>
                        <span>
                            <b>{name}</b>
                            <small>{note}</small>
                        </span>
                    </div>
                ))}
            </div>
            <div className={"queue-b-filters"}>
                <div className="flex flex-wrap gap-2">
                    {[
                        ["all", `Все ${rows.length}`],
                        ["active", `В работе ${count.active}`],
                        ["review", `К проверке ${count.review}`],
                        ["export", "К выгрузке"],
                        ["error", "Ошибки"],
                    ].map(([value, name]) => (
                        <Button
                            key={value}
                            size="sm"
                            variant={filter === value ? "primary" : "tertiary"}
                            onPress={() => setFilter(value)}
                        >
                            {name}
                        </Button>
                    ))}
                </div>
                <div className="flex flex-wrap gap-3">
                    <input
                        className={"queue-b-search"}
                        aria-label="Поиск по названию файла"
                        placeholder="Поиск по названию файла"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <select
                        aria-label="Формат"
                        value={format}
                        onChange={(event) => setFormat(event.target.value)}
                    >
                        <option value="all">Все форматы</option>
                        {[
                            ...new Set(
                                rows.map((row) => row.name.split(".").at(-1)?.toLowerCase()),
                            ),
                        ].map((ext) => (
                            <option key={ext} value={ext}>
                                {ext?.toUpperCase()}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Профиль ИБ"
                        value={profile}
                        onChange={(event) => setProfile(event.target.value)}
                    >
                        <option value="all">Все профили ИБ</option>
                        {Object.entries(profiles).map(([key, name]) => (
                            <option key={key} value={key}>
                                {name}
                            </option>
                        ))}
                    </select>
                    <label className="text-sm">
                        <input
                            type="checkbox"
                            checked={urgent}
                            onChange={(event) => setUrgent(event.target.checked)}
                        />{" "}
                        Только срочные
                    </label>
                </div>
            </div>
            <div className={"queue-b-workspace"}>
                <div className={"queue-b-list"}>
                    <table className={"queue-b-table"}>
                        <colgroup>
                            {["29%", "12%", "19%", "12%", "12%", "16%"].map((width, index) => (
                                <col key={index} style={{ width }} />
                            ))}
                        </colgroup>
                        <thead>
                            <tr>
                                {[
                                    "Файл",
                                    "Профиль ИБ",
                                    "Статус и этап",
                                    "Прогресс",
                                    "Удалится",
                                    "Действие",
                                ].map((name) => (
                                    <th key={name}>{name}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {visible.map((row) => (
                                <tr key={row.key} data-selected={current?.key === row.key}>
                                    <td>
                                        <button
                                            className={"queue-b-filename"}
                                            onClick={() => setSelected(row.key)}
                                        >
                                            {row.name}
                                        </button>
                                        <span className={"queue-b-mobileMeta"}>
                                            {labels[row.state]} · ИБ{" "}
                                            {row.profile ? profiles[row.profile] : "Нет данных"} ·{" "}
                                            {deadline(row)}
                                        </span>
                                        <Button
                                            className={"queue-b-mobileDetails"}
                                            size="sm"
                                            variant="tertiary"
                                            onPress={() => {
                                                setSelected(row.key);
                                                setDrawer(true);
                                            }}
                                        >
                                            Подробнее
                                        </Button>
                                    </td>
                                    <td>{row.profile ? profiles[row.profile] : "Нет данных"}</td>
                                    <td>
                                        <span className={"queue-b-status"} data-state={row.state}>
                                            {labels[row.state]}
                                        </span>
                                        <small className="text-muted block">{row.phase}</small>
                                    </td>
                                    <td>
                                        {row.state === "running" && !(row.expires <= now) ? (
                                            <ProgressBar
                                                size="sm"
                                                aria-label={`Прогресс задания ${row.id}`}
                                                value={measuredProgress(row.progress)}
                                                isIndeterminate={
                                                    measuredProgress(row.progress) === undefined
                                                }
                                            >
                                                {measuredProgress(row.progress) !== undefined && (
                                                    <ProgressBar.Output />
                                                )}
                                                <ProgressBar.Track>
                                                    <ProgressBar.Fill />
                                                </ProgressBar.Track>
                                            </ProgressBar>
                                        ) : (
                                            "—"
                                        )}
                                    </td>
                                    <td>{deadline(row)}</td>
                                    <td>
                                        {row.action ?? (
                                            <Button
                                                size="sm"
                                                variant="tertiary"
                                                onPress={() => setSelected(row.key)}
                                            >
                                                Подробнее
                                            </Button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {visible.length === 0 && (
                        <p role="status" className="p-4 text-sm">
                            Нет заданий по выбранным условиям.
                        </p>
                    )}
                    <p className="text-muted p-3 text-xs">
                        Показано {visible.length} из {rows.length}
                    </p>
                </div>
                <aside className={"queue-b-aside"} aria-label="Детали задания">
                    {details}
                </aside>
            </div>
            <Drawer isOpen={drawer} onOpenChange={setDrawer}>
                <Drawer.Backdrop>
                    <Drawer.Content placement="right">
                        <Drawer.Dialog>
                            <Drawer.Header>
                                <Drawer.Heading>Детали задания</Drawer.Heading>
                            </Drawer.Header>
                            <Drawer.Body>{details}</Drawer.Body>
                            <Drawer.Footer>
                                <Button slot="close" variant="tertiary">
                                    Закрыть
                                </Button>
                            </Drawer.Footer>
                        </Drawer.Dialog>
                    </Drawer.Content>
                </Drawer.Backdrop>
            </Drawer>
        </div>
    );
}
