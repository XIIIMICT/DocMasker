"use client";

import Image from "next/image";

import "./profile.css";

export type ProtectionProfile = "basic" | "enhanced" | "strict";
export type ProtectionAvailability = Record<ProtectionProfile, boolean>;

const labels = {
    basic: { title: "Базовый", description: "Общий обработчик; пароль для ключей по желанию." },
    enhanced: {
        title: "Повышенный",
        description: "Отдельные очередь и обработчик; пароль для ключей обязателен.",
    },
    strict: {
        title: "Строгий",
        description: "Одноразовый обработчик; пароль от 12 символов для ключей и комплекта.",
    },
} as const;

export function strongerProfile(a: ProtectionProfile, b: ProtectionProfile): ProtectionProfile {
    const rank = { basic: 0, enhanced: 1, strict: 2 };
    return rank[a] >= rank[b] ? a : b;
}

export function ProtectionProfileChoice({
    value,
    onChange,
    available,
    disabled,
}: {
    value: ProtectionProfile;
    onChange: (value: ProtectionProfile) => void;
    available: ProtectionAvailability;
    disabled: boolean;
}) {
    return (
        <fieldset className="protection-profile">
            <legend>Профиль защиты</legend>
            {(Object.keys(labels) as ProtectionProfile[]).map((id) => (
                <label key={id}>
                    <input
                        type="radio"
                        name="protection-profile"
                        value={id}
                        checked={value === id}
                        disabled={disabled || !available[id]}
                        onChange={() => onChange(id)}
                    />
                    <Image src={`/protection/${id}.png`} alt="" width={24} height={24} />
                    <span>
                        <strong>{labels[id].title}</strong> · {labels[id].description}
                        {!available[id] ? " Сейчас недоступен." : ""}
                    </span>
                </label>
            ))}
            {value === "strict" ? (
                <p>
                    Для каждой операции нужен отдельный одноразовый обработчик; после завершения он
                    остановится.
                </p>
            ) : null}
        </fieldset>
    );
}
