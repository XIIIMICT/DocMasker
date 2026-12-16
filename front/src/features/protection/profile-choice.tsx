"use client";

import { Radio, RadioGroup } from "@heroui/react";
import Image from "next/image";
import { useId } from "react";

import type { Profile } from "./download";

const profiles = [
    {
        id: "basic",
        annotation: "Используется для регулярных документов",
        title: "Базовый",
        description: "Общий изолированный обработчик. Пароль для YAML по желанию.",
    },
    {
        id: "enhanced",
        annotation:
            "Используется для чувствительных документов, обязательно шифруется, архив с паролем",
        title: "Повышенный",
        description: "Отдельная очередь и обработчик. Пароль для YAML обязателен.",
    },
    {
        id: "strict",
        annotation:
            "Для сверхсекретных документов, составляющих коммерческую тайну. Шифрование, раздельная обработка, максимально длинный пароль на архив",
        title: "Строгий",
        description: "Одноразовый обработчик. Пароль для YAML и ZIP обязателен.",
    },
] as const;

export function isProfile(value: unknown): value is Profile {
    return profiles.some(({ id }) => id === value);
}

export function ProfileChoice({
    value,
    onChange,
    available,
    layout = "rows",
}: {
    value: Profile | null;
    onChange: (profile: Profile) => void;
    available?: Readonly<Record<Profile, boolean>>;
    layout?: "rows" | "columns";
}) {
    const descriptionPrefix = useId();
    return (
        <RadioGroup
            aria-label="Профиль информационной безопасности"
            className={
                layout === "columns"
                    ? "poster-profiles poster-profiles--columns"
                    : "poster-profiles"
            }
            value={value ?? ""}
            onChange={(next) => {
                if (isProfile(next)) onChange(next);
            }}
        >
            {profiles.map(({ id, title, description, annotation }) => {
                const unavailable = available?.[id] === false;
                const descriptionId = `${descriptionPrefix}-${id}`;
                return (
                    <Radio
                        key={id}
                        value={id}
                        className="poster-profile"
                        aria-label={title}
                        aria-describedby={descriptionId}
                        isDisabled={unavailable}
                    >
                        <Radio.Content className="poster-profile__content">
                            <span className="poster-profile__portrait">
                                <Image
                                    alt=""
                                    height={360}
                                    src={`/protection/posters/${id}.webp`}
                                    unoptimized
                                    width={360}
                                />
                            </span>
                            <span className="poster-profile__text">
                                <strong>{title}</strong>
                                <span id={descriptionId}>
                                    <span className="poster-profile__description">
                                        {description}
                                    </span>
                                    <span className="poster-profile__annotation">{annotation}</span>
                                    {unavailable && " Сейчас недоступен."}
                                </span>
                            </span>
                            <Radio.Control>
                                <Radio.Indicator />
                            </Radio.Control>
                        </Radio.Content>
                    </Radio>
                );
            })}
        </RadioGroup>
    );
}
