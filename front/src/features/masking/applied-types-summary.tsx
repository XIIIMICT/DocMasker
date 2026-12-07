import { LABEL_CATALOGUE } from "@/shared/api/labels.generated";

/** Counts come from the server result manifest, never the active filter. */
export function AppliedTypesSummary({ counts }: { counts: Record<string, number> | undefined }) {
    if (!counts) return null;
    const applied = Object.entries(counts).filter(([, count]) => count > 0);
    return (
        <p aria-label="Применённые типы" className="text-sm">
            Применено в файле:{" "}
            {applied.length
                ? applied
                      .map(
                          ([label, count]) =>
                              `${LABEL_CATALOGUE.find((item) => item.id === label)?.title ?? label} — ${count}`,
                      )
                      .join("; ")
                : "нет замен"}
            .
        </p>
    );
}
