"use client";

import { Button, InputGroup, Label, Modal, TextField } from "@heroui/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { generatePassword } from "./crypto";

type PasswordOptions = { action: "open" | "protect"; minimum?: number };
type Pending = {
    options: PasswordOptions;
    resolve: (value: string) => void;
    reject: (error: Error) => void;
};

export function usePasswordPrompt() {
    const pending = useRef<Pending | null>(null);
    const [request, setRequest] = useState<PasswordOptions | null>(null);
    const cancel = useCallback(() => {
        pending.current?.reject(new DOMException("", "AbortError"));
        pending.current = null;
        setRequest(null);
    }, []);
    const ask = useCallback((options: PasswordOptions) => {
        pending.current?.reject(new DOMException("", "AbortError"));
        setRequest(options);
        return new Promise<string>((resolve, reject) => {
            pending.current = { options, resolve, reject };
        });
    }, []);
    const submit = useCallback((value: string) => {
        const current = pending.current;
        pending.current = null;
        setRequest(null);
        current?.resolve(value);
    }, []);
    useEffect(
        () => () => {
            pending.current?.reject(new DOMException("", "AbortError"));
            pending.current = null;
        },
        [],
    );
    return { request, ask, cancel, submit };
}

export function PasswordDialog({
    request,
    cancel,
    submit,
}: {
    request: PasswordOptions | null;
    cancel: () => void;
    submit: (value: string) => void;
}) {
    const [value, setValue] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [visible, setVisible] = useState(false);
    const creating = request?.action === "protect";
    const minimum = request?.minimum ?? 8;
    const length = Array.from(value).length;
    const valid =
        value.length <= 256 &&
        (creating ? length >= minimum && value === confirmation : length > 0);
    useEffect(() => {
        setValue("");
        setConfirmation("");
        setVisible(false);
    }, [request]);
    return (
        <Modal.Backdrop
            isOpen={!!request}
            onOpenChange={(open) => {
                if (!open) cancel();
            }}
        >
            <Modal.Container>
                <Modal.Dialog className="profile-modal">
                    <Modal.CloseTrigger />
                    <Modal.Header>
                        <Modal.Heading>
                            {creating ? "Защита ключей паролем" : "Открыть файл ключей"}
                        </Modal.Heading>
                    </Modal.Header>
                    <Modal.Body>
                        <p>
                            {creating
                                ? `Используйте не менее ${minimum} символов. Пароль остаётся в браузере.`
                                : "Введите пароль, которым защищены ключи."}
                        </p>
                        <TextField fullWidth value={value} onChange={setValue}>
                            <Label>Пароль</Label>
                            <InputGroup fullWidth variant="secondary">
                                <InputGroup.Input
                                    type={visible ? "text" : "password"}
                                    autoComplete={creating ? "new-password" : "current-password"}
                                />
                            </InputGroup>
                        </TextField>
                        {creating ? (
                            <TextField fullWidth value={confirmation} onChange={setConfirmation}>
                                <Label>Повторите пароль</Label>
                                <InputGroup fullWidth variant="secondary">
                                    <InputGroup.Input
                                        type={visible ? "text" : "password"}
                                        autoComplete="new-password"
                                    />
                                </InputGroup>
                            </TextField>
                        ) : null}
                        <label>
                            <input
                                type="checkbox"
                                checked={visible}
                                onChange={(event) => setVisible(event.currentTarget.checked)}
                            />{" "}
                            Показать пароль
                        </label>
                        {creating ? (
                            <Button
                                variant="tertiary"
                                onPress={() => {
                                    const password = generatePassword();
                                    setValue(password);
                                    setConfirmation(password);
                                    setVisible(true);
                                }}
                            >
                                Создать пароль
                            </Button>
                        ) : null}
                    </Modal.Body>
                    <Modal.Footer>
                        <Button variant="tertiary" onPress={cancel}>
                            Отмена
                        </Button>
                        <Button isDisabled={!valid} onPress={() => submit(value)}>
                            {creating ? "Защитить и скачать" : "Открыть"}
                        </Button>
                    </Modal.Footer>
                </Modal.Dialog>
            </Modal.Container>
        </Modal.Backdrop>
    );
}
