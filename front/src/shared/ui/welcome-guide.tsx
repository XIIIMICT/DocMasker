"use client";

import { Card, Checkbox, Modal } from "@heroui/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/shared/ui/button";
import { Book, EditPencil, Search, StatsReport, Clock, ArrowLeft } from "@/shared/ui/icons";

import { HelpCenter, type HelpTab } from "./help-center";

/** Decorative artwork only; all controls and surfaces use HeroUI primitives. */
function StepIllustration({ step }: { step: 1 | 2 | 3 }) {
    return (
        <svg
            viewBox="0 0 240 160"
            className="text-foreground mx-auto h-32 w-full min-[40rem]:h-40"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {step === 1 ? (
                <>
                    <g transform="translate(10 10) rotate(-8 36 42) scale(.82)">
                        <path
                            d="M0 5Q0 0 5 0H51L72 21V83Q72 88 67 88H5Q0 88 0 83Z"
                            className="fill-surface"
                        />
                        <path d="M51 0V21H72" className="fill-accent stroke-accent" />
                        <rect
                            x="10"
                            y="29"
                            width="48"
                            height="18"
                            rx="4"
                            className="fill-accent stroke-accent"
                        />
                        <text
                            x="34"
                            y="42"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent-foreground"
                            fontSize="12"
                            fontWeight="700"
                        >
                            DOCX
                        </text>
                        <path d="M12 59H56M12 70H44" className="stroke-muted" />
                    </g>
                    <g transform="translate(88 8) scale(.82)">
                        <path
                            d="M0 5Q0 0 5 0H51L72 21V83Q72 88 67 88H5Q0 88 0 83Z"
                            className="fill-surface"
                        />
                        <path d="M51 0V21H72" className="fill-accent stroke-accent" />
                        <text
                            x="34"
                            y="42"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent"
                            fontSize="13"
                            fontWeight="700"
                        >
                            XLSX
                        </text>
                        <path
                            d="M12 54H60V77H12ZM12 65H60M28 54V77M44 54V77"
                            className="stroke-muted"
                        />
                    </g>
                    <g transform="translate(166 10) rotate(8 36 42) scale(.82)">
                        <path
                            d="M0 5Q0 0 5 0H51L72 21V83Q72 88 67 88H5Q0 88 0 83Z"
                            className="fill-surface"
                        />
                        <path d="M51 0V21H72" className="fill-accent stroke-accent" />
                        <text
                            x="34"
                            y="42"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent"
                            fontSize="14"
                            fontWeight="700"
                        >
                            PDF
                        </text>
                        <path
                            d="M12 60V53H20M48 53H56V60M56 71V78H48M20 78H12V71"
                            className="stroke-muted"
                        />
                        <text
                            x="34"
                            y="70"
                            textAnchor="middle"
                            stroke="none"
                            className="fill-accent"
                            fontSize="12"
                            fontWeight="700"
                        >
                            OCR
                        </text>
                    </g>
                    <path
                        d="M69 106L57 125V148H183V125L171 106M57 125H99L106 134H134L141 125H183"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M120 105V74M109 94L120 105L131 94" className="stroke-accent" />
                </>
            ) : step === 2 ? (
                <>
                    <path d="M48 9H144L165 30V139H48ZM144 9V30H165" className="fill-surface" />
                    <path d="M64 35H123M64 47H110M64 96H125M64 108H98" className="stroke-muted" />
                    <rect
                        x="63"
                        y="61"
                        width="73"
                        height="16"
                        rx="4"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M60 58H56V80H60M139 58H143V80H139" className="stroke-accent" />
                    <circle cx="169" cy="84" r="24" className="fill-surface" />
                    <path
                        d="M156 84A13 13 0 0 1 169 71M187 102L205 121"
                        className="stroke-accent"
                    />
                    <rect x="82" y="119" width="40" height="31" rx="7" className="fill-surface" />
                    <path d="M92 134L99 141L112 128" className="stroke-accent" />
                    <rect x="135" y="119" width="40" height="31" rx="7" className="fill-surface" />
                    <path d="M147 129L163 141M163 129L147 141" className="stroke-accent" />
                </>
            ) : (
                <>
                    <path d="M27 8H100L118 26V114H27ZM100 8V26H118" className="fill-surface" />
                    <path d="M42 39H98M42 50H83M42 89H92" className="stroke-muted" />
                    <rect
                        x="38"
                        y="62"
                        width="69"
                        height="16"
                        rx="3"
                        className="fill-accent-soft stroke-accent"
                    />
                    <text
                        x="72"
                        y="73"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="10"
                        fontWeight="700"
                    >
                        [PERSON_1]
                    </text>
                    <path d="M141 21H194L211 38V117H141ZM194 21V38H211" className="fill-surface" />
                    <text
                        x="174"
                        y="59"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="13"
                        fontWeight="700"
                    >
                        YAML
                    </text>
                    <path d="M151 76H195M151 89H181" className="stroke-muted" />
                    <rect
                        x="78"
                        y="103"
                        width="91"
                        height="48"
                        rx="9"
                        className="fill-accent-soft stroke-accent"
                    />
                    <path d="M122 103V117M119 110H125" className="stroke-accent" />
                    <text
                        x="123"
                        y="138"
                        textAnchor="middle"
                        stroke="none"
                        className="fill-accent"
                        fontSize="14"
                        fontWeight="700"
                    >
                        ZIP
                    </text>
                    <circle cx="192" cy="134" r="20" className="fill-surface" />
                    <path
                        d="M192 122V140M184 133L192 141L200 133M183 147H201"
                        className="stroke-accent"
                    />
                </>
            )}
        </svg>
    );
}

const STEPS = [
    {
        step: 1,
        title: "Загрузите",
        description: "Выберите формат и документ",
        detail: "Word / Excel · загрузите .docx или .xlsx; PDF / сканы — отдельно",
    },
    {
        step: 2,
        title: "Проверьте",
        description: "Примите, отклоните или измените фрагменты",
        detail: "Нажмите на карточку, чтобы перейти к найденному месту.",
    },
    {
        step: 3,
        title: "Сохраните",
        description: "Документ, ключи или комплект ZIP",
        detail: "Просмотрите результат и статистику. Доступны печать и подготовка письма.",
    },
] as const;

const FEATURES = [
    {
        Icon: Search,
        title: "Поиск по документу",
        detail: "Находите все вхождения без учёта регистра.",
    },
    {
        Icon: EditPencil,
        title: "Ручная корректировка",
        detail: "Уточняйте границы и тип. Изменение границ не принимает правку.",
    },
    {
        Icon: Book,
        title: "Заявка в словарь",
        detail: "В карточке организации: «Предложить в словарь». Правило одобряет администратор.",
    },
    {
        Icon: StatsReport,
        title: "Статистика обработки",
        detail: "Сравните автоматические находки и ручные исправления на шаге 3.",
    },
];

export function WelcomeGuide({ preferenceScope }: { preferenceScope: string | null }) {
    const [open, setOpen] = useState(false);
    const [hidden, setHidden] = useState(false);
    const storageKey = preferenceScope ? `kashtanka:welcome:v1:${preferenceScope}` : null;
    useEffect(() => {
        let suppressed = false;
        try {
            suppressed = !!storageKey && localStorage.getItem(storageKey) === "hidden";
        } catch {
            /* Storage may be unavailable. */
        }
        setHidden(suppressed);
        setOpen(!suppressed);
    }, [storageKey]);
    function updateHidden(next: boolean) {
        setHidden(next);
        try {
            if (storageKey) {
                if (next) localStorage.setItem(storageKey, "hidden");
                else localStorage.removeItem(storageKey);
            }
        } catch {
            /* Keep this session usable when storage is unavailable. */
        }
    }
    const [details, setDetails] = useState(false);
    const [helpTab, setHelpTab] = useState<HelpTab>("history");
    const detailsRoot = useRef<HTMLDivElement>(null);
    const whatsNewButton = useRef<HTMLButtonElement>(null);
    const returningToIntro = useRef(false);
    const opener = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLParagraphElement>(null);
    const focusFrame = useRef<number | null>(null);
    const openRef = useRef(open);
    openRef.current = open;
    function changeOpen(next: boolean) {
        openRef.current = next;
        setOpen(next);
        if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
        if (!next) {
            // FocusScope keeps the dialog present during its exit transition.
            // Restore the actual opener after that scope has been removed.
            const restore = () => {
                if (openRef.current) return;
                if (dialog.current?.isConnected)
                    focusFrame.current = requestAnimationFrame(restore);
                else opener.current?.focus({ preventScroll: true });
            };
            focusFrame.current = requestAnimationFrame(restore);
        }
    }
    useEffect(() => {
        let frame: number;
        const focusCurrentView = () => {
            if (!openRef.current) return;
            if (details) {
                const selected = detailsRoot.current?.querySelector<HTMLElement>(
                    '[role="tab"][aria-selected="true"]',
                );
                if (selected) selected.focus({ preventScroll: true });
                else frame = requestAnimationFrame(focusCurrentView);
            } else if (returningToIntro.current) {
                returningToIntro.current = false;
                whatsNewButton.current?.focus({ preventScroll: true });
            }
        };
        frame = requestAnimationFrame(focusCurrentView);
        return () => cancelAnimationFrame(frame);
    }, [details]);
    useEffect(
        () => () => {
            if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
        },
        [],
    );
    return (
        <Modal isOpen={open} onOpenChange={changeOpen}>
            <Button
                ref={opener}
                size="sm"
                variant="tertiary"
                className="shrink-0"
                onPress={() => {
                    returningToIntro.current = false;
                    setDetails(false);
                    changeOpen(true);
                }}
            >
                <Book className="size-4" aria-hidden="true" />
                Инструкция
            </Button>
            <Modal.Backdrop>
                <Modal.Container
                    size="lg"
                    scroll="inside"
                    className={
                        details
                            ? "w-full max-w-[82rem] p-3 min-[40rem]:p-8"
                            : "w-full max-w-[68rem] p-3 min-[40rem]:p-8"
                    }
                >
                    <Modal.Dialog
                        className={details ? "w-full max-w-[78rem]" : "w-full max-w-[64rem]"}
                    >
                        <Modal.CloseTrigger aria-label="Закрыть инструкцию" />
                        <Modal.Header className="pr-10">
                            <Modal.Heading className="text-xl min-[40rem]:text-2xl">
                                Каштанка: от документа к безопасной копии
                            </Modal.Heading>
                            <p ref={dialog} className="text-muted text-sm">
                                Три шага — все решения под вашим контролем
                            </p>
                        </Modal.Header>
                        <Modal.Body className="flex min-w-0 flex-col gap-5">
                            {details ? (
                                <div ref={detailsRoot} className="min-w-0">
                                    <HelpCenter tab={helpTab} onTabChange={setHelpTab} />
                                </div>
                            ) : (
                                <>
                                    <div className="grid gap-3 min-[48rem]:grid-cols-3">
                                        {STEPS.map(({ step, title, description, detail }) => (
                                            <Card key={step} variant="secondary">
                                                <Card.Content className="gap-2 text-center">
                                                    <StepIllustration step={step} />
                                                    <Card.Title className="text-lg">
                                                        <span className="text-accent">{step}.</span>{" "}
                                                        {title}
                                                    </Card.Title>
                                                    <p className="text-sm font-medium">
                                                        {description}
                                                    </p>
                                                    <Card.Description>{detail}</Card.Description>
                                                </Card.Content>
                                            </Card>
                                        ))}
                                    </div>
                                    <div className="grid gap-4 min-[40rem]:grid-cols-2 min-[64rem]:grid-cols-4">
                                        {FEATURES.map(({ Icon, title, detail }) => (
                                            <div key={title} className="flex items-start gap-3">
                                                <Icon
                                                    className="text-accent size-7 shrink-0"
                                                    aria-hidden="true"
                                                />
                                                <div>
                                                    <p className="text-sm font-semibold">{title}</p>
                                                    <p className="text-muted mt-1 text-xs">
                                                        {detail}
                                                    </p>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                    <p className="text-muted text-sm">
                                        Сохраните ключи отдельно — они позволяют восстановить
                                        исходные значения Word/Excel. Для восстановления выберите
                                        «Демаскировка»: документ и YAML одним выбором или
                                        ZIP-комплект. PDF по умолчанию необратим, без ключей. Явный
                                        вариант «PDF с ключами восстановления» возвращает только
                                        подготовленные пиксели точной скачанной пары. Его YAML
                                        содержит скрытые изображения; храните его отдельно.
                                        Структура исходного PDF, цвет, OCR, подписи, векторы,
                                        вложения и метаданные не возвращаются.
                                    </p>
                                </>
                            )}
                        </Modal.Body>
                        <Modal.Footer className="flex-wrap">
                            {(!details || helpTab === "history") && (
                                <div className="flex w-full justify-end">
                                    <Checkbox
                                        isSelected={details ? !hidden : hidden}
                                        onChange={(selected) =>
                                            updateHidden(details ? !selected : selected)
                                        }
                                    >
                                        <Checkbox.Content>
                                            <Checkbox.Control>
                                                <Checkbox.Indicator />
                                            </Checkbox.Control>
                                            {details
                                                ? "Показывать при загрузке"
                                                : "Больше не показывать это окно"}
                                        </Checkbox.Content>
                                    </Checkbox>
                                </div>
                            )}
                            {details ? (
                                <Button
                                    variant="tertiary"
                                    className="mr-auto"
                                    onPress={() => {
                                        returningToIntro.current = true;
                                        setDetails(false);
                                    }}
                                >
                                    <ArrowLeft className="size-4" aria-hidden="true" />
                                    Назад к инструкции
                                </Button>
                            ) : (
                                <Button
                                    ref={whatsNewButton}
                                    variant="tertiary"
                                    className="mr-auto"
                                    onPress={() => {
                                        setHelpTab("history");
                                        setDetails(true);
                                    }}
                                >
                                    <Clock className="size-4" aria-hidden="true" />
                                    Что нового
                                </Button>
                            )}
                            <Button slot="close" variant="secondary">
                                Закрыть
                            </Button>
                            {details ? null : (
                                <Button slot="close" variant="primary">
                                    Понятно, начать работу
                                </Button>
                            )}
                        </Modal.Footer>
                    </Modal.Dialog>
                </Modal.Container>
            </Modal.Backdrop>
        </Modal>
    );
}
