"use client";

import { AlertDialog, Button } from "@heroui/react";
import { LogOut, Xmark } from "iconoir-react";

export function LogoutConfirmationDialog({
    isDisabled = false,
    isOpen,
    onOpenChange,
}: {
    isDisabled?: boolean;
    isOpen: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    return (
        <AlertDialog.Backdrop
            isOpen={isOpen}
            isDismissable={!isDisabled}
            isKeyboardDismissDisabled={isDisabled}
            onOpenChange={onOpenChange}
        >
            <AlertDialog.Container>
                <AlertDialog.Dialog>
                    <AlertDialog.Header>
                        <AlertDialog.Icon status="warning">
                            <LogOut aria-hidden="true" />
                        </AlertDialog.Icon>
                        <AlertDialog.Heading>Выйти из приложения?</AlertDialog.Heading>
                    </AlertDialog.Header>
                    <AlertDialog.Body>
                        Сессия будет завершена, потребуется войти заново.
                    </AlertDialog.Body>
                    <AlertDialog.Footer>
                        <Button
                            slot="close"
                            variant="tertiary"
                            isDisabled={isDisabled}
                            onPress={() => onOpenChange(false)}
                        >
                            <Xmark aria-hidden="true" />
                            Отмена
                        </Button>
                        <Button
                            className="logout-confirmation__confirm profile-modal__logout-confirm"
                            slot="close"
                            variant="danger"
                            isDisabled={isDisabled}
                            onPress={() => window.location.assign("/api/auth/logout")}
                        >
                            Выйти
                        </Button>
                    </AlertDialog.Footer>
                </AlertDialog.Dialog>
            </AlertDialog.Container>
        </AlertDialog.Backdrop>
    );
}
