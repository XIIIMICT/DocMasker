import { afterEach, expect, test } from "bun:test";

import { cleanup, render } from "@testing-library/react";

import { CapabilitiesGuide, ReleaseHistoryView } from "@/shared/ui/help-center";
import { SecurityGuide } from "@/shared/ui/security-guide";

import type { ReleaseHistoryData } from "../release-history";
import security from "../security.ru.json";

afterEach(cleanup);
test("renders an inserted synthetic release first and hides internal-only cards", () => {
    const base = {
        title: "Синтетический выпуск",
        added: ["Синтетическая запись"],
        improved: [],
        fixed: [],
        important: [],
    };
    const history: ReleaseHistoryData = {
        schemaVersion: 1,
        draft: null,
        releases: [
            {
                ...base,
                version: "0.0.3-test",
                releasedAt: "2026-01-03",
                audience: "internal",
                internalReason: "Технический выпуск",
            },
            { ...base, version: "0.0.2-test", releasedAt: "2026-01-02", audience: "operators" },
            { ...base, version: "0.0.1-test", releasedAt: "2026-01-01", audience: "operators" },
        ],
    };
    const view = render(<ReleaseHistoryView history={history} />);
    expect(view.container.querySelector('[aria-label="Версия 0.0.3-test"]')).toBeNull();
    expect(
        [...view.container.querySelectorAll('[aria-label^="Версия"]')].map((item) =>
            item.getAttribute("aria-label"),
        ),
    ).toEqual(["Версия 0.0.2-test", "Версия 0.0.1-test"]);
});
test("guide renders real type tables, limitations and separate key warnings", () => {
    const view = render(<CapabilitiesGuide />);
    expect(view.container.textContent).toContain(
        "Названия листов XLSX пока не проверяются и не меняются",
    );
    expect(view.container.textContent).toContain("Подготовить письмо");
    expect(view.container.querySelectorAll("table")).toHaveLength(2);
    const icons = [...view.container.querySelectorAll("svg")];
    expect(icons.length).toBeGreaterThan(10);
    expect(
        icons.every(
            (icon) =>
                icon.getAttribute("aria-hidden") === "true" && icon.classList.contains("size-4"),
        ),
    ).toBe(true);
    expect(view.container.textContent).toContain(
        "YAML содержит исходные данные для восстановления. Не передавайте его вместе с замаскированным DOCX",
    );
});

test("draft content is never rendered in public history", () => {
    const view = render(
        <ReleaseHistoryView
            history={{
                schemaVersion: 1,
                releases: [],
                draft: {
                    title: "Private draft",
                    added: ["Unreleased detail"],
                    improved: [],
                    fixed: [],
                    important: [],
                },
            }}
        />,
    );
    expect(view.container.textContent).not.toContain("Unreleased detail");
    expect(view.container.textContent).not.toContain("Private draft");
});

test("security page preserves all authored blocks and visible protection limits", () => {
    const view = render(<SecurityGuide />);
    expect(view.container.querySelectorAll("h4")).toHaveLength(11);
    const blocks = [...security.introduction, ...security.sections.flatMap((item) => item.blocks)];
    for (const block of blocks) {
        expect(["paragraph", "list", "ordered"]).toContain(block.kind);
        const texts = "text" in block ? [block.text] : block.items;
        for (const text of texts) {
            if (text === undefined) throw new Error("Missing security paragraph");
            expect(view.container.textContent).toContain(text.replaceAll("**", ""));
        }
    }
    expect(view.container.textContent).toContain("Шифрование самого YAML не реализовано.");
    expect(view.container.textContent).toContain("открытом тестовом режиме");
    expect(view.container.textContent).toContain("не полная изоляция файловой системы и сети");
    expect(view.container.querySelectorAll("script, iframe, a")).toHaveLength(0);
    expect(
        [...view.container.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    ).toEqual(["/roschim-security.png", "/roschim-security-secret.png"]);
});
