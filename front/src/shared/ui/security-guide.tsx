import type { ReactNode } from "react";

import security from "@/shared/help/security.ru.json";

type Block = { kind: string; text?: string; items?: string[] };

/** Authored text only: never evaluate Markdown, HTML or external resources. */
function Emphasis({ text }: { text: string }) {
    return text
        .split(/(\*\*.*?\*\*)/g)
        .map((part, index) =>
            part.startsWith("**") && part.endsWith("**") ? (
                <strong key={index}>{part.slice(2, -2)}</strong>
            ) : (
                part
            ),
        );
}

function Blocks({ blocks }: { blocks: Block[] }) {
    return blocks.map((block, index) => {
        if (block.kind === "paragraph")
            return (
                <p key={index}>
                    <Emphasis text={block.text ?? ""} />
                </p>
            );
        const items: ReactNode = block.items?.map((text) => (
            <li key={text}>
                <Emphasis text={text} />
            </li>
        ));
        const className = "space-y-2 pl-5";
        return block.kind === "ordered" ? (
            <ol key={index} className={`list-decimal ${className}`}>
                {items}
            </ol>
        ) : (
            <ul key={index} className={`list-disc ${className}`}>
                {items}
            </ul>
        );
    });
}

export function SecurityGuide() {
    return (
        <article
            aria-label="Информационная безопасность"
            className="text-foreground mx-auto flex max-w-4xl min-w-0 flex-col gap-6 text-sm leading-relaxed [overflow-wrap:anywhere]"
        >
            <header className="flex flex-col gap-3">
                <h3 className="text-lg font-semibold">{security.title}</h3>
                <Blocks blocks={security.introduction} />
            </header>
            {security.sections.map((section) => (
                <section key={section.id} aria-labelledby={section.id} className="space-y-3">
                    <h4 id={section.id} className="text-base font-semibold">
                        {section.title}
                    </h4>
                    <Blocks blocks={section.blocks} />
                </section>
            ))}
        </article>
    );
}
