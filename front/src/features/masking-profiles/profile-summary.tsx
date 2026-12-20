"use client";

import { Button } from "@heroui/react";
import type { RefObject } from "react";

import { SettingsProfiles } from "./icons";
import { sameAttributes, type ProfileCatalogue, type ProfileChoice } from "./model";

export function ProfileSummary({
    trigger,
    catalogue,
    choice,
    error,
    busy,
    onConfigure,
}: {
    trigger: RefObject<HTMLButtonElement | null>;
    catalogue: ProfileCatalogue | undefined;
    choice: ProfileChoice | null;
    error: string;
    busy: boolean;
    onConfigure: () => void;
}) {
    const changed = choice && !sameAttributes(choice.profile.attribute_ids, choice.attributes);
    const ready = !!choice && !!catalogue;
    return (
        <div className="mask-profile-summary">
            <SettingsProfiles aria-hidden className="text-accent size-5 shrink-0" />
            <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Профиль маскировки</p>
                {error ? (
                    <p className="text-danger text-sm" role="alert">
                        {error}
                    </p>
                ) : ready ? (
                    <p className="text-muted flex min-w-0 flex-wrap gap-x-1 text-sm">
                        <span className="truncate" title={choice.profile.name}>
                            {choice.profile.name}
                        </span>
                        <span>
                            · {choice.attributes.length} из {catalogue.attributes.length}
                            {changed ? " · Изменено вручную" : ""}
                        </span>
                    </p>
                ) : (
                    <p className="text-muted text-sm" role="status">
                        Загружаем профили…
                    </p>
                )}
            </div>
            <Button
                size="sm"
                ref={trigger}
                variant="tertiary"
                aria-label={error ? "Повторить загрузку профилей" : "Настроить профиль маскировки"}
                isDisabled={busy || (!ready && !error)}
                onPress={onConfigure}
            >
                {error ? "Повторить" : "Настроить"}
            </Button>
        </div>
    );
}
