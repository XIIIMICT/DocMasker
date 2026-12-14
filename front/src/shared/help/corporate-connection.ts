import data from "./corporate-connection.ru.json";

export const corporateConnection = data;

export function corporateReferences(ids: string[]) {
    return ids.map((id) => data.sources[id as keyof typeof data.sources]);
}

export function corporateConnectionMarkdown(): string {
    return (
        [
            `# ${data.title}`,
            data.intro,
            ...data.sections.map(({ title, audience, items, references }) =>
                [
                    `## ${title}`,
                    audience,
                    items.map((item) => `- ${item}`).join("\n"),
                    corporateReferences(references)
                        .map(({ label, url }) => `[${label}](${url})`)
                        .join(" · "),
                ]
                    .filter(Boolean)
                    .join("\n\n"),
            ),
        ].join("\n\n") + "\n"
    );
}
