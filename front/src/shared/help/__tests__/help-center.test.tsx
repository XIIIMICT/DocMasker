import { afterEach, expect, test } from "bun:test";

import { cleanup, fireEvent, render, within } from "@testing-library/react";

import { CapabilitiesGuide, ReleaseHistoryView } from "@/shared/ui/help-center";
import { SecurityGuide } from "@/shared/ui/security-guide";
import { SecurityHelp } from "@/shared/ui/security-help";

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
    for (const blocks of [
        security.introduction,
        ...security.sections.map((section) => section.blocks),
    ]) {
        for (const block of blocks) {
            expect(["paragraph", "list", "ordered"]).toContain(block.kind);
            const texts =
                "text" in block && block.text
                    ? [block.text]
                    : "items" in block
                      ? (block.items ?? [])
                      : [];
            for (const item of texts) {
                const text = typeof item === "string" ? item : item.text;
                expect(view.container.textContent).toContain(text.replaceAll("**", ""));
                if (typeof item !== "string")
                    expect(
                        view.container.querySelector(`time[datetime="${item.verifiedAt}"]`),
                    ).not.toBeNull();
            }
        }
    }
    expect(view.container.textContent).toContain(
        "Парольная защита скачивания применяется в браузере",
    );
    expect(view.container.textContent).toContain("2 часа с момента загрузки.");
    expect(view.container.textContent).toContain("открытом тестовом режиме");
    expect(view.container.textContent).toContain("Контрольное чтение постороннего файла");
    expect(view.container.querySelectorAll("script, iframe, a")).toHaveLength(0);
    expect(
        [...view.container.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    ).toEqual(["/roschim-security.png", "/roschim-security-secret.png"]);
});

test("security backlog distinguishes local acceptance from the public pilot", () => {
    const view = render(<SecurityHelp />);
    fireEvent.click(view.getByRole("button", { name: "Бэклог ИБ" }));
    const backlog = view.getByRole("article", { name: "Бэклог ИБ" });
    function card(id: string) {
        return within(backlog.querySelector<HTMLElement>(`[aria-labelledby="backlog-${id}"]`)!);
    }
    for (const id of ["build-tls", "recovery", "postgres-runtime"]) {
        expect(card(id).getByText("Проверено локально")).toBeDefined();
        expect(card(id).getByText("Требование ИБ")).toBeDefined();
    }
    expect(card("recovery").getByText(/Активный комплект восстановлен/)).toBeDefined();
    expect(card("office-retention").getByText("Подтверждено")).toBeDefined();
    expect(card("corporate-sso").getByText("Запланировано")).toBeDefined();
    expect(card("dependency-migration").getByText(/два известных предупреждения/)).toBeDefined();
});
