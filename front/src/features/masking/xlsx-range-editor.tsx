"use client";

import { Modal, Tabs } from "@heroui/react";
import { useState } from "react";

import { Button } from "@/shared/ui/button";

import {
    expandWordLeft,
    expandWordRight,
    shrinkWordLeft,
    shrinkWordRight,
    type TextRange,
} from "./corrections";

export function XlsxRangeEditor({
    value,
    range,
    neighbors,
    onSave,
    onClose,
}: {
    value: string;
    range: TextRange;
    neighbors: TextRange[];
    onSave: (range: TextRange) => void;
    onClose: () => void;
}) {
    const [draft, setDraft] = useState(range);
    const [unit, setUnit] = useState<"word" | "character">("word");
    // The API offsets index Unicode code points, rather than UTF-16 units.
    const characters = Array.from(value);
    const word = unit === "word";
    const label = word ? "слово" : "символ";
    const actions = [
        {
            label: `+ ${label} слева`,
            next: word ? expandWordLeft(characters, draft) : { ...draft, start: draft.start - 1 },
        },
        {
            label: `− ${label} слева`,
            next: word ? shrinkWordLeft(characters, draft) : { ...draft, start: draft.start + 1 },
        },
        {
            label: `+ ${label} справа`,
            next: word ? expandWordRight(characters, draft) : { ...draft, end: draft.end + 1 },
        },
        {
            label: `− ${label} справа`,
            next: word ? shrinkWordRight(characters, draft) : { ...draft, end: draft.end - 1 },
        },
    ];
    const fragment = characters.slice(draft.start, draft.end).join("");
    const changed = draft.start !== range.start || draft.end !== range.end;

    function canMove(next: TextRange) {
        return (
            (next.start !== draft.start || next.end !== draft.end) &&
            next.start >= 0 &&
            next.end <= characters.length &&
            next.start < next.end &&
            characters.slice(next.start, next.end).join("").trim().length > 0 &&
            !neighbors.some((item) => next.start < item.end && item.start < next.end)
        );
    }

    return (
        <Modal isOpen onOpenChange={(open) => !open && onClose()}>
            <Modal.Backdrop>
                <Modal.Container size="lg">
                    <Modal.Dialog>
                        <Modal.CloseTrigger aria-label="Закрыть" />
                        <Modal.Header>
                            <Modal.Heading>Изменить фрагмент</Modal.Heading>
                        </Modal.Header>
                        <Modal.Body className="flex flex-col gap-4">
                            <p className="max-h-44 overflow-auto [overflow-wrap:anywhere] whitespace-pre-wrap">
                                {characters.slice(0, draft.start).join("")}
                                <mark className="xlsx-review__mark">{fragment}</mark>
                                {characters.slice(draft.end).join("")}
                            </p>
                            <Tabs
                                selectedKey={unit}
                                onSelectionChange={(key) =>
                                    setUnit(key === "word" ? "word" : "character")
                                }
                            >
                                <Tabs.ListContainer>
                                    <Tabs.List aria-label="Шаг изменения границ">
                                        <Tabs.Tab id="word">
                                            По слову <Tabs.Indicator />
                                        </Tabs.Tab>
                                        <Tabs.Tab id="character">
                                            По символу <Tabs.Indicator />
                                        </Tabs.Tab>
                                    </Tabs.List>
                                </Tabs.ListContainer>
                            </Tabs>
                            <div className="flex flex-wrap gap-2">
                                {actions.map(({ label: action, next }) => (
                                    <Button
                                        key={action}
                                        size="sm"
                                        variant="secondary"
                                        isDisabled={!canMove(next)}
                                        onPress={() => setDraft(next)}
                                    >
                                        {action}
                                    </Button>
                                ))}
                            </div>
                        </Modal.Body>
                        <Modal.Footer>
                            <Button variant="secondary" onPress={onClose}>
                                Отмена
                            </Button>
                            <Button
                                variant="primary"
                                isDisabled={!changed}
                                onPress={() => onSave(draft)}
                            >
                                Сохранить границы
                            </Button>
                        </Modal.Footer>
                    </Modal.Dialog>
                </Modal.Container>
            </Modal.Backdrop>
        </Modal>
    );
}
