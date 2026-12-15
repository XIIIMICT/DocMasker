"use client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { generatePassword } from "./crypto";
import { registerProtection, type Profile, type RequestPassword } from "./download";

export function ProtectionSettings({
    profile,
    setProfile,
    strictAvailable,
    enhancedAvailable = false,
    locked,
}: {
    profile: Profile;
    setProfile: (p: Profile) => void;
    strictAvailable: boolean;
    enhancedAvailable?: boolean;
    locked: boolean;
}) {
    const [optional, setOptional] = useState(false);
    const [request, setRequest] = useState<{ minimum: number; opening: boolean } | null>(null);
    const [visible, show] = useState(false);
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
            <details className="relative shrink-0">
                <summary className="bg-default cursor-pointer rounded-full px-3 py-2 text-sm">
                    ИБ ·{" "}
                    {profile === "basic"
                        ? optional
                            ? "Базовый + пароль"
                            : "Базовый"
                        : profile === "strict"
                          ? "Строгий"
                          : "Повышенный"}
                </summary>
                <div className="border-default bg-background absolute left-0 z-50 mt-2 grid w-72 gap-3 rounded-2xl border p-4 text-sm shadow-lg">
                    <strong>Профиль защиты</strong>
                    <select
                        className="bg-default rounded-lg p-2"
                        aria-label="Профиль информационной безопасности"
                        value={profile}
                        disabled={locked}
                        onChange={(e) => {
                            setProfile(e.currentTarget.value as Profile);
                            e.currentTarget.closest("details")?.removeAttribute("open");
                        }}
                    >
                        <option value="basic">Базовый</option>
                        <option disabled={!enhancedAvailable} value="enhanced">
                            {enhancedAvailable ? "Повышенный" : "Повышенный · недоступен"}
                        </option>
                        <option disabled={!strictAvailable} value="strict">
                            {strictAvailable ? "Строгий" : "Строгий · недоступен"}
                        </option>
                    </select>
                    {profile === "basic" ? (
                        <label>
                            <input
                                type="checkbox"
                                disabled={locked}
                                checked={optional}
                                onChange={(e) => setOptional(e.target.checked)}
                            />{" "}
                            Защитить YAML и ZIP паролем
                        </label>
                    ) : profile === "strict" ? (
                        <p>Пароль обязателен для YAML и ZIP. Один пароль открывает оба слоя.</p>
                    ) : (
                        <p>Пароль обязателен для YAML. В ZIP документ доступен без пароля.</p>
                    )}
                    <p>Передавайте пароль отдельно. Восстановить забытый пароль нельзя.</p>
                    <p className="text-xs">
                        Пароль защищает скачанные файлы. Сервис обрабатывает их до шифрования.
                        Временные файлы Office доступны до 2 часов.
                    </p>
                </div>
            </details>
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
                                <button
                                    type="button"
                                    className="text-accent"
                                    onClick={() => {
                                        const s = generatePassword();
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
