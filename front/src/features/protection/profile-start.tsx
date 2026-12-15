"use client";

import { Card, Spinner } from "@heroui/react";
import { useEffect, useState } from "react";

import type { OfficeFeatures } from "@/features/office/api";
import { Button } from "@/shared/ui/button";

import type { Profile } from "./download";
import { ProfileChoice } from "./profile-choice";
import { clearProfileIntent, readProfileIntent } from "./profile-intent";

export function useProfileStart(features: OfficeFeatures & { loading: boolean }) {
    const [intent, setIntent] = useState<Profile | null>(null);
    const [confirmed, setConfirmed] = useState<Profile | null>(null);
    useEffect(() => setIntent(readProfileIntent()), []);

    const available = { basic: true, enhanced: !!features.enhanced, strict: !!features.strict };
    const approvedIntent = !features.loading && intent && available[intent] ? intent : null;
    useEffect(() => {
        if (confirmed === null && approvedIntent) {
            clearProfileIntent();
            setConfirmed(approvedIntent);
        }
    }, [approvedIntent, confirmed]);

    const pending = confirmed === null && features.loading;
    const required =
        confirmed === null &&
        approvedIntent === null &&
        Boolean(intent || features.enhanced || features.strict);

    function confirm(profile: Profile) {
        if (features.loading || !available[profile]) return;
        clearProfileIntent();
        setConfirmed(profile);
    }

    return {
        intent,
        protection: confirmed ?? approvedIntent ?? "basic",
        available,
        pending,
        required,
        confirm,
    };
}

export function ProfileStart({
    intent,
    available,
    pending,
    onConfirm,
}: {
    intent: Profile | null;
    available: Readonly<Record<Profile, boolean>>;
    pending: boolean;
    onConfirm: (profile: Profile) => void;
}) {
    const [choice, setChoice] = useState<Profile | null>(null);
    const selected = choice ?? intent;

    return (
        <Card className="poster-profile-start">
            <Card.Header>
                <Card.Title>Профиль защиты перед загрузкой</Card.Title>
                <Card.Description>
                    Выберите, в каком режиме обрабатывать следующие документы.
                </Card.Description>
            </Card.Header>
            <Card.Content>
                {pending ? (
                    <Spinner aria-label="Проверяем доступные профили" />
                ) : (
                    <ProfileChoice value={selected} onChange={setChoice} available={available} />
                )}
            </Card.Content>
            {!pending && (
                <Card.Footer>
                    <Button
                        variant="primary"
                        isDisabled={!selected || !available[selected]}
                        onPress={() => {
                            if (selected) onConfirm(selected);
                        }}
                    >
                        Подтвердить профиль
                    </Button>
                </Card.Footer>
            )}
        </Card>
    );
}
