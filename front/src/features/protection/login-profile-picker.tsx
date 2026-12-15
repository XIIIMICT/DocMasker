"use client";

import { Card } from "@heroui/react";
import { useEffect, useState } from "react";

import type { Profile } from "./download";
import { ProfileChoice } from "./profile-choice";
import { readProfileIntent, rememberProfileIntent } from "./profile-intent";

export function LoginProfilePicker() {
    const [profile, setProfile] = useState<Profile | null>(null);
    const [ready, setReady] = useState(false);
    useEffect(() => {
        setProfile(readProfileIntent());
        setReady(true);
    }, []);

    return (
        <>
            <Card.Header>
                <Card.Title>Профиль защиты</Card.Title>
                <Card.Description>
                    Выберите профиль. Если он доступен, Каштанка применит его сразу после входа.
                </Card.Description>
            </Card.Header>
            <Card.Content>
                {ready && (
                    <ProfileChoice
                        value={profile}
                        onChange={(value) => {
                            setProfile(value);
                            rememberProfileIntent(value);
                        }}
                    />
                )}
            </Card.Content>
        </>
    );
}
