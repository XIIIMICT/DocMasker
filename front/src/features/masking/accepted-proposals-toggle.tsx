import { Chip } from "@heroui/react";

import { Button } from "@/shared/ui/button";

export function AcceptedProposalsToggle({
    count,
    expanded,
    onToggle,
}: {
    count: number;
    expanded: boolean;
    onToggle: () => void;
}) {
    return (
        <Button
            type="button"
            variant="secondary"
            className="review-accepted-stack__toggle"
            aria-expanded={expanded}
            onPress={onToggle}
        >
            <Chip size="sm" variant="soft" color="success">
                ✓ {count}
            </Chip>
            <span className="review-accepted-stack__copy">
                <strong>Принятые предложения</strong>
                <small>{expanded ? "Свернуть список" : "Показать список"}</small>
            </span>
            <span className="review-accepted-stack__chevron" aria-hidden="true">
                {expanded ? "⌃" : "⌄"}
            </span>
        </Button>
    );
}
