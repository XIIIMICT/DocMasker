"use client";

import {
    Button,
    ButtonGroup,
    InputGroup,
    Label,
    Modal,
    Spinner,
    TextField,
    ToggleButton,
    ToggleButtonGroup,
} from "@heroui/react";
import { Check, Computer, HalfMoon, LogOut, SunLight, User } from "iconoir-react";
import { useTheme } from "next-themes";
import { useEffect, useMemo, useState, type Key } from "react";

import { updateUserTheme } from "@/shared/api/profile";
import { isThemePreference, type ThemePreference } from "@/shared/theme-preference";

import { LogoutConfirmationDialog } from "./logout-confirmation-dialog";

type ProfileModalProps = {
    email: string;
    isOpen: boolean;
    name: string;
    onOpenChange: (open: boolean) => void;
    onThemeSaved: (theme: ThemePreference) => void;
    theme: ThemePreference;
};

const THEME_OPTIONS = [
    { id: "system", label: "Системная тема", shortLabel: "Системная", Icon: Computer },
    { id: "light", label: "Светлая тема", shortLabel: "Светлая", Icon: SunLight },
    { id: "dark", label: "Тёмная тема", shortLabel: "Тёмная", Icon: HalfMoon },
] as const satisfies ReadonlyArray<{
    id: ThemePreference;
    label: string;
    shortLabel: string;
    Icon: typeof Computer;
}>;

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
    }, [isOpen, setTheme, theme]);

    const hasChanges = selectedTheme !== theme;

    function handleThemeChange(key: Key) {
        const next = String(key);
        if (!isThemePreference(next)) return;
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
                            <ThemeSelector value={selectedTheme} onChange={handleThemeChange} />
                            <TextField fullWidth value={name.trim() || email} isDisabled>
                                <Label>Имя</Label>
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

function ThemeSelector({
    value,
    onChange,
}: {
    value: ThemePreference;
    onChange: (key: Key) => void;
}) {
    const selectedKeys = useMemo(() => new Set([value]), [value]);

    return (
        <div className="theme-selector">
            <Label>Тема оформления</Label>
            <ToggleButtonGroup
                className="theme-selector__group"
                fullWidth
                selectionMode="single"
                selectedKeys={selectedKeys}
                onSelectionChange={(keys) => {
                    const selected = [...keys][0];
                    if (selected !== undefined) onChange(selected);
                }}
            >
                {THEME_OPTIONS.map((option, index) => {
                    const Icon = option.Icon;
                    return (
                        <ToggleButton
                            aria-label={option.label}
                            data-theme={option.id}
                            id={option.id}
                            key={option.id}
                        >
                            {index > 0 ? <ToggleButtonGroup.Separator /> : null}
                            <Icon className="size-4" aria-hidden="true" />
                            {option.shortLabel}
                        </ToggleButton>
                    );
                })}
            </ToggleButtonGroup>
        </div>
    );
}
