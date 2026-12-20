"use client";

import { Button, ButtonGroup, InputGroup, Label, Modal, Spinner, TextField } from "@heroui/react";
import { Check, LogOut, User } from "iconoir-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

import { updateUserTheme } from "@/shared/api/profile";
import type { ThemePreference } from "@/shared/theme-preference";
import { ThemeSwitcher } from "@/shared/ui/theme-switcher";

import { LogoutConfirmationDialog } from "./logout-confirmation-dialog";

type ProfileModalProps = {
    email: string;
    isOpen: boolean;
    name: string;
    onOpenChange: (open: boolean) => void;
    onThemeSaved: (theme: ThemePreference) => void;
    theme: ThemePreference;
};

export function ProfileModal({
    email,
    isOpen,
    name,
    onOpenChange,
    onThemeSaved,
    theme,
}: ProfileModalProps) {
    const { setTheme } = useTheme();
    const [selectedTheme, setSelectedTheme] = useState<ThemePreference>(theme);
    const [isPending, setIsPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirmLogout, setConfirmLogout] = useState(false);

    useEffect(() => {
        if (isOpen) setSelectedTheme(theme);
        else {
            setError(null);
            setConfirmLogout(false);
        }
    }, [isOpen, theme]);

    const hasChanges = selectedTheme !== theme;

    function handleThemeChange(next: ThemePreference) {
        setSelectedTheme(next);
        setError(null);
    }

    async function saveTheme() {
        if (!hasChanges) return;
        setIsPending(true);
        setError(null);
        try {
            const saved = await updateUserTheme(selectedTheme);
            setTheme(saved);
            onThemeSaved(saved);
            onOpenChange(false);
        } catch {
            setError("Не удалось сохранить тему оформления. Повторите попытку.");
        } finally {
            setIsPending(false);
        }
    }

    return (
        <>
            <Modal.Backdrop
                isOpen={isOpen}
                isDismissable={!isPending}
                isKeyboardDismissDisabled={isPending}
                onOpenChange={onOpenChange}
            >
                <Modal.Container>
                    <Modal.Dialog className="profile-modal">
                        <Modal.CloseTrigger />
                        <Modal.Header className="profile-modal__header">
                            <User aria-hidden="true" />
                            <Modal.Heading className="profile-modal__title">Профиль</Modal.Heading>
                        </Modal.Header>
                        <Modal.Body className="profile-modal__body">
                            <ThemeSwitcher
                                theme={selectedTheme}
                                onThemeChange={handleThemeChange}
                                isDisabled={isPending}
                            />
                            <TextField fullWidth value={name.trim() || email} isDisabled>
                                <Label>ФИО</Label>
                                <InputGroup fullWidth variant="secondary">
                                    <InputGroup.Input autoComplete="name" />
                                </InputGroup>
                            </TextField>
                            <TextField fullWidth value={email} isDisabled>
                                <Label>Email</Label>
                                <InputGroup fullWidth variant="secondary">
                                    <InputGroup.Input autoComplete="username" />
                                </InputGroup>
                            </TextField>
                            {error ? (
                                <div className="form-error" role="alert">
                                    {error}
                                </div>
                            ) : null}
                        </Modal.Body>
                        <Modal.Footer>
                            <ButtonGroup>
                                <Button
                                    className="profile-modal__logout"
                                    variant="danger"
                                    isDisabled={isPending}
                                    onPress={() => setConfirmLogout(true)}
                                >
                                    <LogOut aria-hidden="true" />
                                    Выйти
                                </Button>
                                <Button
                                    className="profile-modal__save"
                                    variant="primary"
                                    isDisabled={!hasChanges || isPending}
                                    onPress={() => void saveTheme()}
                                >
                                    <ButtonGroup.Separator />
                                    {isPending ? (
                                        <Spinner color="current" size="sm" />
                                    ) : (
                                        <Check aria-hidden="true" />
                                    )}
                                    Сохранить
                                </Button>
                            </ButtonGroup>
                        </Modal.Footer>
                    </Modal.Dialog>
                </Modal.Container>
            </Modal.Backdrop>

            <LogoutConfirmationDialog
                isDisabled={isPending}
                isOpen={confirmLogout}
                onOpenChange={setConfirmLogout}
            />
        </>
    );
}
