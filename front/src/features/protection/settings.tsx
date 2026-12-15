"use client";

import { Checkbox, Popover } from "@heroui/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/shared/ui/button";

import { generatePassword } from "./crypto";
import { registerProtection, type Profile, type RequestPassword } from "./download";
import { ProfileChoice } from "./profile-choice";

export function ProtectionSettings({
    profile,
    setProfile,
    strictAvailable,
    enhancedAvailable = false,
    locked,
    awaitingProfile,
}: {
    profile: Profile;
    setProfile: (p: Profile) => void;
    strictAvailable: boolean;
    enhancedAvailable?: boolean;
    locked: boolean;
    awaitingProfile?: boolean;
}) {
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [optional, setOptional] = useState(false);
    const [request, setRequest] = useState<{ minimum: number; opening: boolean } | null>(null);
    const [visible, show] = useState(false);
    const [generatedLength, setGeneratedLength] = useState<16 | 24 | 32>(24);
    const [symbols, setSymbols] = useState(false);
    const [password, change] = useState("");
    const [repeat, confirm] = useState("");
    const [notice, setNotice] = useState("");
    const dialog = useRef<HTMLDialogElement>(null);
    const pending = useRef<((value: string | null) => void) | null>(null);
    const ask = useCallback<RequestPassword>(
        (minimum, opening) =>
            new Promise((resolve, reject) => {
                if (pending.current) {
                    reject(new DOMException("", "AbortError"));
                    return;
                }
                pending.current = (value) =>
                    value === null ? reject(new DOMException("", "AbortError")) : resolve(value);
                setRequest({ minimum, opening });
            }),
        [],
    );
    useLayoutEffect(
        () => registerProtection({ profile, protect: optional, ask }),
        [profile, optional, ask],
    );
    useLayoutEffect(
        () => () => {
            pending.current?.(null);
            pending.current = null;
        },
        [],
    );
    useLayoutEffect(() => {
        if (request) dialog.current?.showModal();
    }, [request]);
    function finish(value: string | null) {
        pending.current?.(value);
        pending.current = null;
        dialog.current?.close();
        setRequest(null);
        change("");
        confirm("");
        show(false);
        setNotice("");
    }
    const length = Array.from(password).length;
    const valid = request && length >= request.minimum && (request.opening || password === repeat);
    return (
        <>
            <Popover isOpen={settingsOpen} onOpenChange={setSettingsOpen}>
                <Button variant="secondary" size="sm" isDisabled={awaitingProfile}>
                    ИБ ·{" "}
                    {awaitingProfile
                        ? "Выберите профиль"
                        : profile === "basic"
                          ? optional
                              ? "Базовый + пароль"
                              : "Базовый"
                          : profile === "strict"
                            ? "Строгий"
                            : "Повышенный"}
                </Button>
                <Popover.Content placement="bottom start" className="poster-settings-popover">
                    <Popover.Dialog className="grid gap-3">
                        <Popover.Heading>Профиль защиты</Popover.Heading>
                        {locked ? (
                            <p className="text-muted text-sm">
                                Завершите проверку или вернитесь к загрузке, чтобы изменить профиль
                                для следующего документа.
                            </p>
                        ) : (
                            <ProfileChoice
                                layout="columns"
                                value={profile}
                                onChange={(value) => {
                                    setProfile(value);
                                    setSettingsOpen(false);
                                }}
                                available={{
                                    basic: true,
                                    enhanced: enhancedAvailable,
                                    strict: strictAvailable,
                                }}
                            />
                        )}
                        {profile === "basic" ? (
                            <Checkbox isSelected={optional} onChange={setOptional}>
                                <Checkbox.Content>
                                    <Checkbox.Control>
                                        <Checkbox.Indicator />
                                    </Checkbox.Control>
                                    Защитить YAML и ZIP паролем
                                </Checkbox.Content>
                            </Checkbox>
                        ) : (
                            <p className="text-sm">
                                {profile === "strict"
                                    ? "Один пароль защищает YAML и весь ZIP."
                                    : "Пароль защищает YAML. В ZIP документ доступен без пароля."}
                            </p>
                        )}
                        <p className="text-muted text-xs">
                            Передавайте пароль отдельно. Если его забыть, восстановить защищённые
                            файлы не получится.
                        </p>
                    </Popover.Dialog>
                </Popover.Content>
            </Popover>
            <dialog
                ref={dialog}
                onCancel={(e) => {
                    e.preventDefault();
                    finish(null);
                }}
                aria-label="Пароль файла"
                className="bg-background text-foreground m-auto w-96 max-w-[94vw] rounded-2xl p-5 shadow-xl backdrop:bg-black/50"
            >
                {request && (
                    <form
                        className="grid gap-3"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (valid) finish(password);
                        }}
                    >
                        <strong>
                            {request.opening
                                ? "Открыть защищённый файл"
                                : "Защитить скачиваемый файл"}
                        </strong>
                        {!request.opening && (
                            <p className="text-sm">
                                Не менее {request.minimum} символов. Сохраните пароль отдельно. Если
                                вы его забудете, восстановить файл не получится.
                            </p>
                        )}
                        <input
                            aria-label="Пароль"
                            className="bg-default rounded-lg p-3"
                            maxLength={256}
                            placeholder="Пароль"
                            autoComplete="off"
                            type={visible ? "text" : "password"}
                            value={password}
                            onChange={(e) => {
                                change(e.target.value);
                                setNotice("");
                            }}
                        />
                        {!request.opening && (
                            <>
                                <input
                                    aria-label="Повторите пароль"
                                    className="bg-default rounded-lg p-3"
                                    maxLength={256}
                                    placeholder="Повторите пароль"
                                    autoComplete="off"
                                    type={visible ? "text" : "password"}
                                    value={repeat}
                                    onChange={(e) => confirm(e.target.value)}
                                />
                                <span role="status" className="text-sm">
                                    {repeat && password !== repeat
                                        ? "Пароли не совпадают"
                                        : length < request.minimum
                                          ? "Слишком короткий"
                                          : length < 16 || new Set(password).size < 8
                                            ? "Рекомендуем сгенерировать надёжный пароль"
                                            : "Длинный пароль"}
                                </span>
                                <div className="flex flex-wrap items-center gap-3 text-sm">
                                    <label className="flex items-center gap-2">
                                        Длина пароля
                                        <select
                                            className="bg-default rounded-lg p-2"
                                            value={generatedLength}
                                            onChange={(e) => {
                                                const length = Number(e.target.value);
                                                if (length === 16 || length === 24 || length === 32)
                                                    setGeneratedLength(length);
                                            }}
                                        >
                                            <option value="16">16</option>
                                            <option value="24">24</option>
                                            <option value="32">32</option>
                                        </select>
                                    </label>
                                    <Checkbox isSelected={symbols} onChange={setSymbols}>
                                        <Checkbox.Content>
                                            <Checkbox.Control>
                                                <Checkbox.Indicator />
                                            </Checkbox.Control>
                                            Разрешить спецсимволы
                                        </Checkbox.Content>
                                    </Checkbox>
                                </div>
                                <button
                                    type="button"
                                    className="text-accent"
                                    onClick={() => {
                                        const s = generatePassword(generatedLength, symbols);
                                        change(s);
                                        confirm(s);
                                        show(true);
                                        setNotice("");
                                    }}
                                >
                                    Сгенерировать пароль
                                </button>
                                <button
                                    type="button"
                                    disabled={!password}
                                    onClick={async () => {
                                        try {
                                            await navigator.clipboard.writeText(password);
                                            setNotice("Пароль скопирован");
                                        } catch {
                                            setNotice("Скопируйте пароль вручную");
                                        }
                                    }}
                                >
                                    Скопировать пароль
                                </button>
                                <span role="status">{notice}</span>
                            </>
                        )}
                        <label>
                            <input
                                type="checkbox"
                                checked={visible}
                                onChange={(e) => show(e.target.checked)}
                            />{" "}
                            Показать пароль
                        </label>
                        <div className="flex justify-between">
                            <button type="button" onClick={() => finish(null)}>
                                Отмена
                            </button>
                            <button
                                type="submit"
                                disabled={!valid}
                                className="bg-accent text-accent-foreground rounded-full px-4 py-2 disabled:opacity-40"
                            >
                                {request.opening ? "Открыть" : "Зашифровать и скачать"}
                            </button>
                        </div>
                    </form>
                )}
            </dialog>
        </>
    );
}
