"use client";

import { Checkbox, Chip, Dropdown, Input, Label, Modal } from "@heroui/react";
import { useId, useState } from "react";

import { validExceptionSender } from "@/shared/exception-sender";
import { Button } from "@/shared/ui/button";

type Policy = "always_mask" | "never_mask";

const POLICIES: Record<Policy, string> = {
    always_mask: "Всегда маскировать",
    never_mask: "Не маскировать",
};

export function ExceptionRequestAction({
    value,
    label,
    labelTitle,
}: {
    value: string;
    label: string;
    labelTitle: string;
}) {
    const [open, setOpen] = useState(false);
    const [policy, setPolicy] = useState<Policy | null>(null);
    const [reason, setReason] = useState("");
    const [senderName, setSenderName] = useState("");
    const [senderEmail, setSenderEmail] = useState("");
    const [consent, setConsent] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const reasonId = useId();
    const nameId = useId();
    const emailId = useId();
    const senderValid = validExceptionSender(senderName, senderEmail.trim());

    async function submit() {
        if (!policy || !consent || !senderValid || reason.trim().length < 3 || busy) return;
        setBusy(true);
        setError(null);
        try {
            const response = await fetch("/api/exceptions/proposals", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    value,
                    label,
                    policy,
                    reason: reason.trim(),
                    sender_name: senderName.trim(),
                    sender_email: senderEmail.trim(),
                }),
                cache: "no-store",
            });
            const result = (await response.json()) as {
                email_sent?: boolean;
                telegram_sent?: boolean;
                error?: string;
            };
            if (!response.ok || (!result.email_sent && !result.telegram_sent))
                throw new Error(result.error ?? "Не удалось передать запрос администратору.");
            setMessage(
                result.email_sent && result.telegram_sent
                    ? "Запрос передан администратору в Telegram и по почте."
                    : result.email_sent
                      ? "Запрос передан администратору по почте."
                      : "Запрос передан администратору в Telegram.",
            );
            setOpen(false);
            setReason("");
            setPolicy(null);
            setConsent(false);
            setSenderName("");
            setSenderEmail("");
        } catch (submitError) {
            setError(
                submitError instanceof Error
                    ? submitError.message
                    : "Не удалось передать запрос администратору.",
            );
        } finally {
            setBusy(false);
        }
    }

    return (
        <>
            <Button
                size="sm"
                variant="tertiary"
                onPress={() => {
                    setError(null);
                    setOpen(true);
                }}
            >
                Предложить в словарь
            </Button>
            {message ? (
                <Chip size="sm" variant="soft" color="success" role="status">
                    {message}
                </Chip>
            ) : null}
            <Modal isOpen={open} onOpenChange={setOpen}>
                <Modal.Backdrop>
                    <Modal.Container size="lg">
                        <Modal.Dialog>
                            <Modal.CloseTrigger aria-label="Закрыть" />
                            <Modal.Header>
                                <Modal.Heading>Предложить правило администратору</Modal.Heading>
                            </Modal.Header>
                            <Modal.Body className="flex flex-col gap-4">
                                <div>
                                    <p className="text-muted text-sm">Фрагмент</p>
                                    <p className="font-medium [overflow-wrap:anywhere]">{value}</p>
                                    <p className="text-muted text-sm">Тип данных: {labelTitle}</p>
                                </div>
                                <div className="flex flex-col gap-1">
                                    <Label htmlFor={nameId}>ФИО сотрудника</Label>
                                    <Input
                                        id={nameId}
                                        value={senderName}
                                        maxLength={160}
                                        autoComplete="name"
                                        required
                                        placeholder="Иванов Иван Иванович"
                                        onChange={(event) => setSenderName(event.target.value)}
                                    />
                                </div>
                                <div className="flex flex-col gap-1">
                                    <Label htmlFor={emailId}>Email</Label>
                                    <Input
                                        id={emailId}
                                        type="email"
                                        value={senderEmail}
                                        maxLength={254}
                                        autoComplete="email"
                                        required
                                        placeholder="employee@example.test"
                                        onChange={(event) => setSenderEmail(event.target.value)}
                                    />
                                </div>
                                <Dropdown>
                                    <Button variant="secondary" aria-label="Правило для словаря">
                                        {policy ? POLICIES[policy] : "Выберите правило"}
                                    </Button>
                                    <Dropdown.Popover>
                                        <Dropdown.Menu
                                            aria-label="Правило для словаря"
                                            selectedKeys={policy ? new Set([policy]) : new Set()}
                                            selectionMode="single"
                                            onSelectionChange={(keys) => {
                                                if (keys === "all") return;
                                                const [key] = keys;
                                                if (key === "always_mask" || key === "never_mask")
                                                    setPolicy(key);
                                            }}
                                        >
                                            <Dropdown.Item id="always_mask">
                                                Всегда маскировать
                                            </Dropdown.Item>
                                            <Dropdown.Item id="never_mask">
                                                Не маскировать
                                            </Dropdown.Item>
                                        </Dropdown.Menu>
                                    </Dropdown.Popover>
                                </Dropdown>
                                <div className="flex flex-col gap-1">
                                    <Label htmlFor={reasonId}>Причина</Label>
                                    <Input
                                        id={reasonId}
                                        placeholder="Кратко объясните, почему нужно это правило"
                                        value={reason}
                                        maxLength={500}
                                        onChange={(event) => setReason(event.target.value)}
                                    />
                                </div>
                                <Checkbox isSelected={consent} onChange={setConsent}>
                                    <Checkbox.Content>
                                        <Checkbox.Control>
                                            <Checkbox.Indicator />
                                        </Checkbox.Control>
                                        <Label>
                                            Я согласен отправить мои ФИО и email, этот фрагмент, его
                                            тип и причину администратору
                                        </Label>
                                    </Checkbox.Content>
                                </Checkbox>
                                <p className="text-muted text-sm">
                                    ФИО, email, фрагмент, тип и причина уйдут администратору через
                                    Telegram и настроенную служебную почту; эти каналы могут хранить
                                    сообщение. Документ, имя файла и контекст не отправляются.
                                    Запрос не меняет словарь автоматически. После одобрения
                                    администратор внесёт правило в закрытую конфигурацию и
                                    перезапустит сервер.
                                </p>
                                {error ? (
                                    <p className="text-danger text-sm" role="alert">
                                        {error}
                                    </p>
                                ) : null}
                            </Modal.Body>
                            <Modal.Footer>
                                <Button variant="secondary" onPress={() => setOpen(false)}>
                                    Отмена
                                </Button>
                                <Button
                                    variant="primary"
                                    isDisabled={
                                        busy ||
                                        !policy ||
                                        !consent ||
                                        !senderValid ||
                                        reason.trim().length < 3
                                    }
                                    onPress={() => void submit()}
                                >
                                    {busy ? "Отправляем…" : "Отправить администратору"}
                                </Button>
                            </Modal.Footer>
                        </Modal.Dialog>
                    </Modal.Container>
                </Modal.Backdrop>
            </Modal>
        </>
    );
}
