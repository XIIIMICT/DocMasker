"use client";

import {
    Button,
    Card,
    Checkbox,
    CheckboxGroup,
    Chip,
    Input,
    Label,
    Radio,
    RadioGroup,
    TextField,
} from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { Brain, Community, Globe, SettingsProfiles } from "./icons";
import {
    freezeSnapshot,
    readStore,
    sameAttributes,
    saveProfile,
    storageKey,
    type DocumentFormat,
    type Profile,
    type ProfileCatalogue,
    type ProfileChoice,
} from "./model";

async function fetchCatalogue(format: DocumentFormat, signal: AbortSignal) {
    for (const delay of [0, 400, 1200, 2400]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        signal.throwIfAborted();
        const response = await fetch(`/api/masking-profiles?format=${format}`, {
            signal,
            cache: "no-store",
        }).catch((cause: unknown) => {
            signal.throwIfAborted();
            if (!(cause instanceof TypeError)) throw cause;
            return null;
        });
        if (response && ![502, 503, 504].includes(response.status)) return response;
    }
    throw new Error("Не удалось загрузить профили маскирования.");
}

/** A full workflow screen, not an overlay and not a second detection pipeline. */
export async function validateProfileChoice(
    choice: ProfileChoice,
    format: DocumentFormat,
    registryVersion: number,
    signal?: AbortSignal,
) {
    const response = await fetch("/api/masking-profiles/snapshot", {
        method: "POST",
        signal: signal ?? null,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            format,
            profile_id: choice.profile.id,
            profile_version: choice.profile.profile_version,
            registry_version: registryVersion,
            attribute_ids: choice.attributes,
        }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.detail ?? "Не удалось проверить настройки профиля.");
    return { ...choice, attributes: [...body.attribute_ids], snapshot: freezeSnapshot(body) };
}

export function ProfileScreen({
    fileName,
    format,
    initialChoice,
    hasReview,
    onDraft,
    onAnalyze,
    onAnalyzeAll,
    queue,
    onBack,
}: {
    fileName: string;
    format: DocumentFormat;
    initialChoice?: ProfileChoice | null;
    hasReview: boolean;
    onDraft: (choice: ProfileChoice) => void;
    onAnalyze: (choice: ProfileChoice) => void | Promise<void>;
    queue?: { remaining: number; protection: string };
    onAnalyzeAll?: (choice: ProfileChoice) => Promise<void>;
    onBack: () => void;
}) {
    const snapshotRequest = useRef<AbortController | null>(null);
    useEffect(() => () => snapshotRequest.current?.abort(), []);
    const [catalogue, setCatalogue] = useState<ProfileCatalogue | null>(null);
    const [custom, setCustom] = useState<Profile[]>([]);
    const [choice, setChoice] = useState<ProfileChoice | null>(initialChoice ?? null);
    const [undo, setUndo] = useState<ProfileChoice | null>(null);
    const [mine, setMine] = useState(Boolean(initialChoice && !initialChoice.profile.builtin));
    const [editor, setEditor] = useState<"new" | "edit" | null>(null);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [error, setError] = useState("");
    const [catalogueError, setCatalogueError] = useState("");
    const [catalogueAttempt, setCatalogueAttempt] = useState(0);
    const [busy, setBusy] = useState(false);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        void fetchCatalogue(format, abort.signal)
            .then(async (response) => {
                if (!response.ok) {
                    if (!abort.signal.aborted)
                        setCatalogueError(
                            response.status === 401
                                ? "Сессия истекла. Войдите заново."
                                : "Не удалось загрузить профили маскирования.",
                        );
                    return;
                }
                const data = (await response.json()) as ProfileCatalogue;
                if (abort.signal.aborted) return;
                const saved = readStore(localStorage, data.storage_scope);
                if (!initialChoice) {
                    const profile =
                        [...data.profiles, ...saved.profiles].find(
                            (p) => p.id === saved.lastProfileId,
                        ) ?? data.profiles[0];
                    if (profile === undefined) {
                        setCatalogueError("Каталог профилей не содержит доступных вариантов.");
                        return;
                    }
                    const next = { profile, attributes: [...profile.attribute_ids] };
                    setChoice(next);
                    setMine(!profile.builtin);
                    onDraft(next);
                }
                setCustom(saved.profiles);
                setCatalogue(data);
            })
            .catch(() => {
                if (!abort.signal.aborted)
                    setCatalogueError("Не удалось загрузить профили маскирования.");
            });
        return () => abort.abort();
        // Draft changes must not restart catalogue loading.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [format, catalogueAttempt]);
    function persist(profiles: Profile[], lastProfileId: string) {
        const currentCatalogue = catalogue;
        if (currentCatalogue === null) return;
        try {
            localStorage.setItem(
                storageKey(currentCatalogue.storage_scope),
                JSON.stringify({ schema_version: 1, profiles, lastProfileId }),
            );
        } catch {
            setError(
                "Браузер не разрешил сохранить профили. Текущий выбор доступен до закрытия страницы.",
            );
        }
    }
    function change(next: ProfileChoice) {
        setChoice(next);
        onDraft(next);
        setError("");
    }
    function choose(profile: Profile) {
        if (choice && !sameAttributes(choice.attributes, choice.profile.attribute_ids))
            setUndo(choice);
        else setUndo(null);
        change({ profile, attributes: [...profile.attribute_ids] });
        persist(custom, profile.id);
        setEditor(null);
    }
    function edit(mode: "new" | "edit") {
        setEditor(mode);
        setName(mode === "edit" ? (choice?.profile.name ?? "") : "");
        setDescription(mode === "edit" ? (choice?.profile.description ?? "") : "");
    }
    function save() {
        if (!choice) return;
        try {
            if (editor !== "edit" && custom.length >= 100)
                throw new Error("Можно сохранить до 100 профилей. Удалите ненужный профиль.");
            const profile = saveProfile(
                choice,
                name,
                description,
                editor === "edit" ? choice.profile : undefined,
            );
            const profiles = [...custom.filter((p) => p.id !== profile.id), profile];
            setCustom(profiles);
            persist(profiles, profile.id);
            change({ profile, attributes: [...profile.attribute_ids] });
            setEditor(null);
            setMine(true);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Не удалось сохранить профиль.");
        }
    }
    async function analyze(submit: typeof onAnalyze) {
        if (!choice || !catalogue || busy) return;
        setBusy(true);
        setError("");
        const controller = new AbortController();
        snapshotRequest.current = controller;
        try {
            const validated = await validateProfileChoice(
                choice,
                format,
                catalogue.registry_version,
                controller.signal,
            );
            if (!controller.signal.aborted) await submit(validated);
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : "Не удалось начать анализ.");
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }
    const changed = choice
        ? !sameAttributes(choice.attributes, choice.profile.attribute_ids)
        : false;
    const unsupported =
        choice?.attributes.filter((id) => !catalogue?.attributes.some((a) => a.id === id)) ?? [];
    const icons: Record<string, typeof Brain> = { ai: Brain, external: Community, public: Globe };
    return (
        <section
            aria-label={queue ? "Параметры анализа" : "Профиль маскирования"}
            className={
                queue
                    ? "text-foreground mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-3"
                    : "mx-auto flex min-h-0 w-full max-w-6xl min-w-0 flex-1 flex-col gap-3 overflow-hidden p-3"
            }
        >
            {queue ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-muted min-w-0 text-sm break-words">
                        Текущий файл ·{" "}
                        <strong className="text-foreground font-medium">{fileName}</strong> · К
                        добавлению: {queue.remaining}
                    </p>
                    <Chip variant="soft" size="sm">
                        Защита (ИБ) · {queue.protection} · Зафиксирован
                    </Chip>
                </div>
            ) : (
                <div className="flex min-w-0 shrink-0 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <p className="text-muted text-sm">Шаг 1 · Настройка анализа</p>
                        <h1 className="text-xl font-semibold">Профиль маскирования</h1>
                        <p className="text-muted max-w-[70vw] truncate text-sm" title={fileName}>
                            {fileName}
                        </p>
                    </div>
                    <Chip variant="soft" size="sm">
                        {changed ? "Изменено вручную" : "По профилю"}
                    </Chip>
                </div>
            )}
            {!catalogue || !choice ? (
                catalogueError ? (
                    <div className="flex flex-col gap-3">
                        <p role="alert" className="text-danger text-sm">
                            {catalogueError}
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                size="sm"
                                onPress={() => {
                                    setCatalogueError("");
                                    setCatalogueAttempt((attempt) => attempt + 1);
                                }}
                            >
                                Повторить загрузку профилей
                            </Button>
                            <Button size="sm" variant="tertiary" onPress={onBack}>
                                Назад к документу
                            </Button>
                        </div>
                    </div>
                ) : (
                    <p role="status">Загружаем профили…</p>
                )
            ) : (
                <>
                    <div
                        className={
                            queue
                                ? "flex min-w-0 flex-col gap-3"
                                : "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
                        }
                    >
                        {queue ? (
                            <RadioGroup
                                name="queue-masking-profile"
                                value={choice.profile.builtin ? choice.profile.id : ""}
                                isDisabled={busy}
                                onChange={(id) => {
                                    const profile = catalogue.profiles.find(
                                        (item) => item.id === id,
                                    );
                                    if (profile) {
                                        setMine(false);
                                        choose(profile);
                                    }
                                }}
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Label>Назначение анализа</Label>
                                    <Button
                                        size="sm"
                                        variant="tertiary"
                                        aria-expanded={mine}
                                        onPress={() => setMine(!mine)}
                                    >
                                        Мои профили
                                    </Button>
                                </div>
                                <div className="grid min-w-0 gap-2 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3">
                                    {catalogue.profiles.map((profile) => (
                                        <Radio
                                            key={profile.id}
                                            value={profile.id}
                                            className="bg-default data-[selected=true]:border-accent rounded-xl border border-transparent"
                                        >
                                            <Radio.Content className="min-h-12 w-full px-3 py-2">
                                                <Radio.Control>
                                                    <Radio.Indicator />
                                                </Radio.Control>
                                                <Label className="min-w-0 break-words">
                                                    {profile.name}
                                                </Label>
                                            </Radio.Content>
                                        </Radio>
                                    ))}
                                </div>
                                <p className="text-muted text-sm" role="status">
                                    {[
                                        !choice.profile.builtin && choice.profile.name,
                                        choice.profile.description,
                                        changed && "Изменён вручную",
                                    ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                </p>
                            </RadioGroup>
                        ) : (
                            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                                {catalogue.profiles.map((profile) => {
                                    const Icon = icons[profile.id] ?? Globe;
                                    return (
                                        <Button
                                            key={profile.id}
                                            variant={
                                                choice.profile.id === profile.id
                                                    ? "secondary"
                                                    : "outline"
                                            }
                                            aria-pressed={choice.profile.id === profile.id}
                                            onPress={() => {
                                                setMine(false);
                                                choose(profile);
                                            }}
                                            className="h-auto w-full min-w-0 items-start justify-start p-3 text-left whitespace-normal"
                                        >
                                            <span className="flex min-w-0 flex-col gap-1">
                                                <Icon
                                                    aria-hidden
                                                    className="text-accent size-5 shrink-0"
                                                />
                                                <span className="font-semibold">
                                                    {profile.name}
                                                </span>
                                                <span className="text-muted text-xs leading-4 font-normal">
                                                    {profile.description}
                                                </span>
                                            </span>
                                        </Button>
                                    );
                                })}
                                <Button
                                    variant={mine ? "secondary" : "outline"}
                                    aria-pressed={mine}
                                    onPress={() => setMine(!mine)}
                                    className="h-auto w-full min-w-0 items-start justify-start p-3 text-left whitespace-normal"
                                >
                                    <span className="flex min-w-0 flex-col gap-1">
                                        <SettingsProfiles
                                            aria-hidden
                                            className="text-accent size-5"
                                        />
                                        <span className="font-semibold">Мои профили</span>
                                        <span className="text-muted text-xs leading-4 font-normal">
                                            Индивидуальные настройки маскирования
                                        </span>
                                    </span>
                                </Button>
                            </div>
                        )}
                        {undo ? (
                            <div
                                role="status"
                                className="flex flex-wrap items-center gap-2 text-sm"
                            >
                                <span>Предыдущий ручной выбор можно вернуть.</span>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onPress={() => {
                                        change(undo);
                                        persist(custom, undo.profile.id);
                                        setUndo(null);
                                    }}
                                >
                                    Отменить смену профиля
                                </Button>
                            </div>
                        ) : null}
                        {mine ? (
                            <Card variant="secondary">
                                <Card.Header>
                                    <Card.Title>Мои профили</Card.Title>
                                    <Card.Description>
                                        Сохраняются в этом браузере. В профиле нет содержимого
                                        документов.
                                    </Card.Description>
                                </Card.Header>
                                <Card.Content className="flex flex-wrap gap-2">
                                    {custom.length ? (
                                        custom.map((profile) => (
                                            <Button
                                                key={profile.id}
                                                size="sm"
                                                variant={
                                                    choice.profile.id === profile.id
                                                        ? "primary"
                                                        : "tertiary"
                                                }
                                                onPress={() => choose(profile)}
                                            >
                                                {profile.name}
                                            </Button>
                                        ))
                                    ) : (
                                        <p className="text-muted text-sm">
                                            Пока нет сохранённых профилей. Настройте атрибуты и
                                            сохраните первый.
                                        </p>
                                    )}
                                </Card.Content>
                            </Card>
                        ) : null}
                        <Card>
                            <Card.Header className="gap-1 pb-2">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <Card.Title>
                                        {queue ? "Что искать для маскирования" : "Что маскировать?"}
                                    </Card.Title>
                                    <span className="text-muted text-sm">
                                        Выбрано: {choice.attributes.length} из{" "}
                                        {catalogue.attributes.length}
                                    </span>
                                </div>
                                {!queue && (
                                    <Card.Description>
                                        Профиль выбирает категории, но не принимает находки. Каждый
                                        фрагмент нужно проверить.
                                    </Card.Description>
                                )}
                            </Card.Header>
                            <Card.Content className="flex min-w-0 flex-col gap-3">
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        size="sm"
                                        variant="tertiary"
                                        onPress={() =>
                                            change({
                                                ...choice,
                                                attributes: catalogue.attributes.map((a) => a.id),
                                            })
                                        }
                                    >
                                        Выбрать всё
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onPress={() => change({ ...choice, attributes: [] })}
                                    >
                                        Снять выбор
                                    </Button>
                                    {(!queue || changed) && (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onPress={() =>
                                                change({
                                                    ...choice,
                                                    attributes: [...choice.profile.attribute_ids],
                                                })
                                            }
                                        >
                                            Сбросить к профилю
                                        </Button>
                                    )}
                                </div>
                                <div
                                    className={
                                        queue
                                            ? "grid min-w-0 gap-3 min-[600px]:grid-cols-2 min-[1000px]:grid-cols-4"
                                            : "grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4"
                                    }
                                >
                                    {catalogue.groups.map((group) => (
                                        <CheckboxGroup
                                            variant="secondary"
                                            key={group.id}
                                            value={choice.attributes.filter((id) =>
                                                catalogue.attributes.some(
                                                    (a) => a.id === id && a.group === group.id,
                                                ),
                                            )}
                                            onChange={(ids) =>
                                                change({
                                                    ...choice,
                                                    attributes: [
                                                        ...choice.attributes.filter(
                                                            (id) =>
                                                                !catalogue.attributes.some(
                                                                    (a) =>
                                                                        a.id === id &&
                                                                        a.group === group.id,
                                                                ),
                                                        ),
                                                        ...ids,
                                                    ],
                                                })
                                            }
                                            className={
                                                queue
                                                    ? "bg-default min-w-0 gap-1 rounded-xl p-3"
                                                    : "min-w-0 gap-2"
                                            }
                                        >
                                            <Label>{group.title}</Label>
                                            {catalogue.attributes
                                                .filter((a) => a.group === group.id)
                                                .map((attribute) => (
                                                    <Checkbox
                                                        key={attribute.id}
                                                        value={attribute.id}
                                                        className="min-w-0"
                                                    >
                                                        <Checkbox.Content className="min-w-0 items-start">
                                                            <Checkbox.Control
                                                                className={
                                                                    queue
                                                                        ? "border-muted shrink-0 border"
                                                                        : "shrink-0"
                                                                }
                                                            >
                                                                <Checkbox.Indicator />
                                                            </Checkbox.Control>
                                                            <Label className="min-w-0 break-words whitespace-normal">
                                                                {attribute.title}
                                                            </Label>
                                                        </Checkbox.Content>
                                                    </Checkbox>
                                                ))}
                                        </CheckboxGroup>
                                    ))}
                                </div>
                                <p className="text-muted text-xs">
                                    Банковские реквизиты объединяют поддерживаемые ИНН, КПП, БИК,
                                    счета и карты. Выбор категории не гарантирует обнаружение всех
                                    данных.
                                </p>
                                {catalogue.limitations.map((text) => (
                                    <p key={text} className="text-warning text-sm">
                                        {text}
                                    </p>
                                ))}
                                {unsupported.length ? (
                                    <p role="alert" className="text-warning text-sm">
                                        В профиле есть недоступные для этого формата категории.
                                        Измените набор или выберите другой профиль.
                                    </p>
                                ) : null}
                                {(!queue || mine) && (
                                    <div className="flex flex-wrap gap-2">
                                        <Button
                                            size="sm"
                                            variant="tertiary"
                                            onPress={() => edit("new")}
                                        >
                                            Сохранить как новый профиль
                                        </Button>
                                        {!choice.profile.builtin ? (
                                            <>
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onPress={() => edit("edit")}
                                                >
                                                    Редактировать профиль
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onPress={() => setDeleteId(choice.profile.id)}
                                                >
                                                    Удалить профиль
                                                </Button>
                                            </>
                                        ) : null}
                                    </div>
                                )}
                                {editor ? (
                                    <div className="flex flex-col gap-3">
                                        <TextField
                                            variant="secondary"
                                            value={name}
                                            onChange={setName}
                                        >
                                            <Label>Название профиля</Label>
                                            <Input maxLength={80} />
                                        </TextField>
                                        <TextField
                                            variant="secondary"
                                            value={description}
                                            onChange={setDescription}
                                        >
                                            <Label>Описание (необязательно)</Label>
                                            <Input maxLength={240} />
                                        </TextField>
                                        <div className="flex gap-2">
                                            <Button size="sm" onPress={save}>
                                                Сохранить профиль
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onPress={() => setEditor(null)}
                                            >
                                                Отмена
                                            </Button>
                                        </div>
                                    </div>
                                ) : null}
                                {deleteId ? (
                                    <div
                                        role="status"
                                        className="flex flex-wrap items-center gap-2"
                                    >
                                        <p>
                                            Удалить профиль из этого браузера? Текущее ревью
                                            сохранится.
                                        </p>
                                        <Button
                                            size="sm"
                                            variant="danger"
                                            onPress={() => {
                                                const next = custom.filter(
                                                    (p) => p.id !== deleteId,
                                                );
                                                setCustom(next);
                                                setDeleteId(null);
                                                persist(next, "ai");
                                                const firstBuiltin = catalogue.profiles[0];
                                                if (firstBuiltin !== undefined)
                                                    choose(firstBuiltin);
                                                persist(next, "ai");
                                            }}
                                        >
                                            Удалить
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onPress={() => setDeleteId(null)}
                                        >
                                            Отмена
                                        </Button>
                                    </div>
                                ) : null}
                            </Card.Content>
                        </Card>
                        {hasReview ? (
                            <Card variant="secondary">
                                <Card.Content className="text-sm">
                                    Новый анализ выполняется по оригиналу. После нажатия «Повторить
                                    анализ» прежние решения и результат будут сброшены. «Назад к
                                    документу» сохраняет текущее ревью.
                                </Card.Content>
                            </Card>
                        ) : null}
                        {!choice.attributes.length ? (
                            <p role="status" className="text-warning text-sm">
                                Выберите хотя бы один атрибут, чтобы начать анализ.
                            </p>
                        ) : null}
                    </div>
                    {queue ? (
                        <div className="bg-overlay border-default flex flex-wrap items-center justify-between gap-2 border-t pt-3 min-[900px]:sticky min-[900px]:bottom-0">
                            <p className="text-muted text-sm">
                                Находки проверяются отдельно в каждом документе.
                            </p>
                            <div className="flex w-full flex-wrap gap-2 min-[900px]:w-auto">
                                <Button
                                    size="sm"
                                    variant="tertiary"
                                    onPress={onBack}
                                    isDisabled={busy}
                                >
                                    К очереди
                                </Button>
                                <Button
                                    size="sm"
                                    variant={onAnalyzeAll ? "secondary" : "primary"}
                                    onPress={() => void analyze(onAnalyze)}
                                    isDisabled={
                                        busy || !choice.attributes.length || unsupported.length > 0
                                    }
                                >
                                    {onAnalyzeAll ? "Начать для этого файла" : "Начать анализ"}
                                </Button>
                                {onAnalyzeAll && (
                                    <Button
                                        size="sm"
                                        onPress={() => void analyze(onAnalyzeAll)}
                                        isDisabled={
                                            busy ||
                                            !choice.attributes.length ||
                                            unsupported.length > 0
                                        }
                                    >
                                        Начать для всех файлов ({queue.remaining})
                                    </Button>
                                )}
                            </div>
                            {busy && (
                                <p role="status" className="text-muted text-sm">
                                    Проверяем настройки и добавляем файлы…
                                </p>
                            )}
                        </div>
                    ) : (
                        <div className="grid shrink-0 grid-cols-1 gap-2 pt-1 sm:flex sm:items-center sm:justify-between">
                            <Button size="sm" variant="tertiary" onPress={onBack} isDisabled={busy}>
                                Назад к документу
                            </Button>
                            <div className="flex flex-wrap justify-end gap-2">
                                {onAnalyzeAll && (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onPress={() => void analyze(onAnalyzeAll)}
                                        isDisabled={
                                            busy ||
                                            !choice.attributes.length ||
                                            unsupported.length > 0
                                        }
                                    >
                                        Применить ко всем документам очереди
                                    </Button>
                                )}
                                <Button
                                    size="sm"
                                    onPress={() => void analyze(onAnalyze)}
                                    isDisabled={
                                        busy || !choice.attributes.length || unsupported.length > 0
                                    }
                                >
                                    {busy
                                        ? "Проверяем настройки…"
                                        : hasReview
                                          ? "Повторить анализ"
                                          : "Начать анализ"}
                                </Button>
                            </div>
                        </div>
                    )}
                </>
            )}
            {error ? (
                <p role="alert" className="text-danger text-sm">
                    {error}
                </p>
            ) : null}
        </section>
    );
}
