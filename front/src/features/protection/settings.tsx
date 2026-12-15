"use client";

import { Checkbox, Popover } from "@heroui/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/shared/ui/button";

import {
    registerProtection,
    type PasswordRequest,
    type Profile,
    type RequestPassword,
} from "./download";
import { PasswordDialog, type GeneratorOptions } from "./password-dialog";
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
    const [request, setRequest] = useState<PasswordRequest | null>(null);
    const [generator, setGenerator] = useState<GeneratorOptions>({
        length: 24,
        symbols: false,
    });
    const pending = useRef<((value: string | null) => void) | null>(null);
    const ask = useCallback<RequestPassword>(
        (next) =>
            new Promise((resolve, reject) => {
                if (pending.current) {
                    reject(new DOMException("", "AbortError"));
                    return;
                }
                pending.current = (value) =>
                    value === null ? reject(new DOMException("", "AbortError")) : resolve(value);
                setRequest(next);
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
    function finish(value: string | null) {
        const complete = pending.current;
        pending.current = null;
        setRequest(null);
        complete?.(value);
    }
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
            {request && (
                <PasswordDialog
                    request={request}
                    generator={generator}
                    onGeneratorChange={setGenerator}
                    onFinish={finish}
                />
            )}
        </>
    );
}
