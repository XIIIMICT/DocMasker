import { Chip } from "@heroui/react";
import type { ReactNode } from "react";

import security from "@/shared/help/security.ru.json";

import styles from "./security-guide.module.css";

type VerifiedItem = { text: string; verifiedAt: string };
type Block = { kind: string; text?: string; items?: Array<string | VerifiedItem> };

const verifiedDate = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
});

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
        const items: ReactNode = block.items?.map((item) =>
            typeof item === "string" ? (
                <li key={item}>
                    <Emphasis text={item} />
                </li>
            ) : (
                <li key={item.text} className={styles.recent}>
                    <div className={styles.recentMeta}>
                        <Chip size="sm" variant="soft" color="accent">
                            Новое
                        </Chip>
                        <span>
                            Подтверждено{" "}
                            <time dateTime={item.verifiedAt}>
                                {verifiedDate.format(new Date(item.verifiedAt))}
                            </time>
                        </span>
                    </div>
                    <Emphasis text={item.text} />
                </li>
            ),
        );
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
        <article aria-label="Информационная безопасность" className={styles.document}>
            <header className={styles.hero}>
                <SecurityLogo />
                <div className={styles.heroText}>
                    <p className={styles.eyebrow}>Каштанка · Документация</p>
                    <h3 className={styles.heading}>{security.title}</h3>
                    <div className={styles.date}>
                        <Blocks blocks={security.introduction.slice(0, 1)} />
                    </div>
                </div>
            </header>
            <div className={styles.scope}>
                <Blocks blocks={security.introduction.slice(1, 2)} />
            </div>
            <div className={styles.notice}>
                <Blocks blocks={security.introduction.slice(2)} />
            </div>
            {security.sections.map((section, index) => (
                <section
                    key={section.id}
                    aria-labelledby={section.id}
                    className={`${styles.card} ${index === security.sections.length - 1 ? styles.pending : ""}`}
                >
                    <h4 id={section.id} className={styles.sectionHeading}>
                        <span className={styles.number} aria-hidden="true">
                            {index === security.sections.length - 1
                                ? "!"
                                : String(index + 1).padStart(2, "0")}
                        </span>
                        <span>{section.title.replace(/^\d+\.\s/, "")}</span>
                    </h4>
                    <div className={styles.body}>
                        <Blocks blocks={section.blocks} />
                    </div>
                </section>
            ))}
        </article>
    );
}

export function SecurityLogo() {
    return (
        <div className={styles.logo}>
            <div className={`${styles.logoLayers} ${styles.ordinaryLogo}`}>
                <img
                    src="/roschim-security.png"
                    alt="Росхим — информационная безопасность"
                    width={1254}
                    height={1254}
                    className={styles.stationaryWordmark}
                />
                <div className={styles.spinningEmblem} aria-hidden="true" />
            </div>
            <img
                src="/roschim-security-secret.png"
                alt="Росхим — информационная безопасность"
                width={1254}
                height={1254}
                className={`${styles.logoImage} ${styles.secretLogo}`}
            />
        </div>
    );
}
