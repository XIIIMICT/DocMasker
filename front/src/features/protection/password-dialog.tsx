"use client";

import {
    Alert,
    Checkbox,
    Disclosure,
    InputGroup,
    Label,
    ListBox,
    Modal,
    Select,
    TextField,
} from "@heroui/react";
import { Copy, Download, Eye, EyeClosed, Key, Sparks } from "iconoir-react";
import { useState } from "react";

import { Button } from "@/shared/ui/button";
import { CheckCircle } from "@/shared/ui/icons";

import { generatePassword } from "./crypto";
import type { PasswordRequest } from "./download";

const lengths = [16, 24, 32] as const;
const still = "/protection/roschim-shield-still.webp";
export type GeneratorOptions = { length: (typeof lengths)[number]; symbols: boolean };

export function PasswordDialog({
    request,
    generator,
    onGeneratorChange,
    onFinish,
}: {
    request: PasswordRequest;
    generator: GeneratorOptions;
    onGeneratorChange: (options: GeneratorOptions) => void;
    onFinish: (value: string | null) => void;
}) {
    const [password, setPassword] = useState("");
    const [repeat, setRepeat] = useState("");
    const [visible, setVisible] = useState(false);
    const [notice, setNotice] = useState("");
    const opening = request.action === "open";
    const zip = request.action === "zip";
    const length = Array.from(password).length;
    const valid = length >= request.minimum && (opening || password === repeat);
    const mismatch = repeat.length > 0 && password !== repeat;
    const title = opening
        ? "Открыть защищённый файл"
        : zip
          ? "Защитить ZIP паролем"
          : "Защитить ключи восстановления";
    const status = mismatch
        ? "Пароли не совпадают"
        : length < request.minimum
          ? `Не менее ${request.minimum} символов`
          : valid
            ? "Пароли совпадают"
            : "Повторите пароль";

    async function copyPassword() {
        try {
            await navigator.clipboard.writeText(password);
            setNotice("Пароль скопирован");
        } catch {
            setNotice("Скопируйте пароль вручную");
        }
    }

    return (
        <Modal>
            <Modal.Backdrop
                isOpen
                isDismissable={false}
                onOpenChange={(open) => {
                    if (!open) onFinish(null);
                }}
            >
                <Modal.Container
                    placement="center"
                    scroll="inside"
                    size="md"
                    className="p-3 min-[640px]:p-10"
                >
                    <Modal.Dialog
                        aria-label="Пароль файла"
                        className="w-full max-w-[29.5rem] min-w-0 p-4 min-[640px]:p-6"
                    >
                        <form
                            className="flex min-h-0 flex-col gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (valid) onFinish(password);
                            }}
                        >
                            <Modal.CloseTrigger aria-label="Закрыть" />
                            <Modal.Header className="grid grid-cols-[auto_1fr] items-center gap-3 pr-7 text-left">
                                <Modal.Icon className="m-0 h-20 w-16 shrink-0 overflow-hidden rounded-xl min-[640px]:h-[7rem] min-[640px]:w-[5.6rem]">
                                    <picture className="block h-full w-full">
                                        <source
                                            media="(prefers-reduced-motion: reduce)"
                                            srcSet={still}
                                        />
                                        <img
                                            src={
                                                opening
                                                    ? still
                                                    : "/protection/roschim-shield-motion.webp"
                                            }
                                            width={304}
                                            height={380}
                                            alt=""
                                            className="h-full w-full object-contain"
                                        />
                                    </picture>
                                </Modal.Icon>
                                <div className="grid min-w-0 gap-1">
                                    <Modal.Heading className="text-xl leading-tight font-bold">
                                        {title}
                                    </Modal.Heading>
                                    {!opening && (
                                        <p className="text-muted text-sm">
                                            {zip
                                                ? "Документ и ключи восстановления"
                                                : "Файл YAML для восстановления"}
                                        </p>
                                    )}
                                </div>
                            </Modal.Header>
                            <Modal.Body className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                                <TextField
                                    autoFocus
                                    value={password}
                                    onChange={(value) => {
                                        setPassword(value);
                                        setNotice("");
                                    }}
                                >
                                    <Label>Пароль</Label>
                                    <InputGroup variant="secondary" fullWidth className="min-w-0">
                                        <InputGroup.Prefix>
                                            <Key aria-hidden="true" />
                                        </InputGroup.Prefix>
                                        <InputGroup.Input
                                            className="min-w-0"
                                            type={visible ? "text" : "password"}
                                            maxLength={256}
                                            autoComplete="off"
                                        />
                                        <InputGroup.Suffix className="gap-1 px-1">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                isIconOnly
                                                aria-label={
                                                    visible ? "Скрыть пароль" : "Показать пароль"
                                                }
                                                onPress={() => setVisible(!visible)}
                                            >
                                                {visible ? (
                                                    <EyeClosed aria-hidden="true" />
                                                ) : (
                                                    <Eye aria-hidden="true" />
                                                )}
                                            </Button>
                                            {!opening && (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    isIconOnly
                                                    aria-label="Скопировать пароль"
                                                    isDisabled={!password}
                                                    onPress={() => void copyPassword()}
                                                >
                                                    <Copy aria-hidden="true" />
                                                </Button>
                                            )}
                                        </InputGroup.Suffix>
                                    </InputGroup>
                                </TextField>
                                {!opening && (
                                    <>
                                        <TextField
                                            value={repeat}
                                            onChange={(value) => {
                                                setRepeat(value);
                                                setNotice("");
                                            }}
                                            isInvalid={mismatch}
                                        >
                                            <Label>Повторите пароль</Label>
                                            <InputGroup
                                                variant="secondary"
                                                fullWidth
                                                className="min-w-0"
                                            >
                                                <InputGroup.Input
                                                    className="min-w-0"
                                                    type={visible ? "text" : "password"}
                                                    maxLength={256}
                                                    autoComplete="off"
                                                />
                                                {valid && (
                                                    <InputGroup.Suffix>
                                                        <CheckCircle
                                                            aria-hidden="true"
                                                            className="text-accent"
                                                        />
                                                    </InputGroup.Suffix>
                                                )}
                                            </InputGroup>
                                        </TextField>
                                        <div className="text-muted flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                                            <span
                                                role="status"
                                                className={
                                                    mismatch
                                                        ? "text-danger"
                                                        : valid
                                                          ? "text-accent"
                                                          : undefined
                                                }
                                            >
                                                {notice || status}
                                            </span>
                                            <span>{length} симв.</span>
                                        </div>
                                        <PasswordGenerator
                                            options={generator}
                                            onChange={onGeneratorChange}
                                            onGenerate={() => {
                                                const value = generatePassword(
                                                    generator.length,
                                                    generator.symbols,
                                                );
                                                setPassword(value);
                                                setRepeat(value);
                                                setNotice("");
                                            }}
                                        />
                                        <Alert
                                            status="accent"
                                            className="bg-accent-soft rounded-xl"
                                        >
                                            <Alert.Indicator>
                                                <Key aria-hidden="true" />
                                            </Alert.Indicator>
                                            <Alert.Content className="min-w-0">
                                                <Alert.Title>Передайте пароль отдельно</Alert.Title>
                                                <Alert.Description>
                                                    Если забыть пароль, открыть{" "}
                                                    {zip ? "архив" : "ключи"} не получится.
                                                </Alert.Description>
                                            </Alert.Content>
                                        </Alert>
                                    </>
                                )}
                            </Modal.Body>
                            <Modal.Footer className="flex flex-wrap justify-between gap-2">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onPress={() => onFinish(null)}
                                >
                                    Отмена
                                </Button>
                                <Button type="submit" variant="primary" isDisabled={!valid}>
                                    {!opening && <Download aria-hidden="true" />}
                                    {opening ? "Открыть" : "Зашифровать и скачать"}
                                </Button>
                            </Modal.Footer>
                        </form>
                    </Modal.Dialog>
                </Modal.Container>
            </Modal.Backdrop>
        </Modal>
    );
}

function PasswordGenerator({
    options,
    onChange,
    onGenerate,
}: {
    options: GeneratorOptions;
    onChange: (options: GeneratorOptions) => void;
    onGenerate: () => void;
}) {
    return (
        <Disclosure className="border-border border-y">
            <Disclosure.Heading>
                <Button
                    slot="trigger"
                    type="button"
                    variant="ghost"
                    fullWidth
                    className="text-accent justify-start rounded-none px-0"
                >
                    <Sparks aria-hidden="true" />
                    <span className="flex-1 text-left">Генератор пароля</span>
                    <Disclosure.Indicator />
                </Button>
            </Disclosure.Heading>
            <Disclosure.Content>
                <Disclosure.Body className="grid gap-3 pt-1 pb-3">
                    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                        <Select
                            className="min-w-32"
                            value={String(options.length)}
                            onChange={(key) => {
                                const length = Number(key);
                                if (length === 16 || length === 24 || length === 32)
                                    onChange({ ...options, length });
                            }}
                        >
                            <Label>Длина пароля</Label>
                            <Select.Trigger>
                                <Select.Value />
                                <Select.Indicator />
                            </Select.Trigger>
                            <Select.Popover>
                                <ListBox>
                                    {lengths.map((count) => (
                                        <ListBox.Item key={count} id={String(count)}>
                                            {count} символов
                                            <ListBox.ItemIndicator />
                                        </ListBox.Item>
                                    ))}
                                </ListBox>
                            </Select.Popover>
                        </Select>
                        <Checkbox
                            className="pb-2"
                            isSelected={options.symbols}
                            onChange={(symbols) => onChange({ ...options, symbols })}
                        >
                            <Checkbox.Content>
                                <Checkbox.Control>
                                    <Checkbox.Indicator />
                                </Checkbox.Control>
                                Разрешить спецсимволы
                            </Checkbox.Content>
                        </Checkbox>
                    </div>
                    <Button type="button" variant="secondary" onPress={onGenerate}>
                        <Sparks aria-hidden="true" />
                        Сгенерировать пароль
                    </Button>
                </Disclosure.Body>
            </Disclosure.Content>
        </Disclosure>
    );
}
