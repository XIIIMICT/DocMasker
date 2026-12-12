import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";
import JSZip from "jszip";

for (const kind of ["docx", "xlsx"] as const)
    for (const entity of ["Организации", "СНИЛС"]) {
        test(`${kind} ${entity}: result returns to original review, adds a missed entity and regenerates keys`, async ({
            page,
            context,
        }, info) => {
            test.setTimeout(60000);
            page.setDefaultTimeout(15000);
            test.skip(process.env.AUTH_ACCESS_MODE !== "temporary", "Requires test entry");
            const login = await context.request.post("/api/auth/temporary", {
                headers: { Origin: process.env.AUTH_APP_ORIGIN! },
                maxRedirects: 0,
            });
            expect(login.headers().location).not.toContain("error=");
            await page.goto("/");
            await page.getByRole("button", { name: "Закрыть инструкцию" }).click();
            await page.getByRole("tab", { name: kind === "docx" ? /Word/ : /Excel/ }).click();
            const zip = await JSZip.loadAsync(
                await readFile(new URL(`./fixtures/review-attributes.${kind}`, import.meta.url)),
            );
            if (kind === "docx")
                zip.file(
                    "word/document.xml",
                    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ООО «Тестовая Компания»; пропущено: ясенелист.</w:t></w:r></w:p></w:body></w:document>',
                );
            else
                zip.file(
                    "xl/worksheets/sheet1.xml",
                    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Значение</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>ООО «Тестовая Компания»</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>ясенелист</t></is></c></row></sheetData></worksheet>',
                );
            await page.setInputFiles(`input[type="file"][accept*=".${kind}"]`, {
                name: `synthetic.${kind}`,
                mimeType: "application/octet-stream",
                buffer: await zip.generateAsync({ type: "nodebuffer" }),
            });
            await page.getByRole("button", { name: "Снять выбор", exact: true }).click();
            await page.getByRole("checkbox", { name: "Организации", exact: true }).press("Space");
            if (entity !== "Организации") await page.getByText(entity, { exact: true }).click();
            await page
                .getByRole("button", {
                    name: "Начать анализ",
                    exact: true,
                })
                .click();
            await page
                .getByRole("button", {
                    name:
                        kind === "docx"
                            ? "Принять оставшиеся предложения"
                            : "Принять все оставшиеся",
                    exact: true,
                })
                .click();
            const result = page.getByRole("button", {
                name: kind === "docx" ? /^Только DOCX/ : /^Только XLSX/,
            });
            await expect(result).toBeEnabled();
            const download = page.waitForEvent("download");
            await result.click();
            const first = await download;
            await first.saveAs(info.outputPath(`before-edit.${kind}`));
            await page.getByRole("tab", { name: "Шаг 2", exact: true }).click();
            await expect(page.getByRole("tab", { name: "Шаг 2", exact: true })).toHaveAttribute(
                "aria-selected",
                "true",
            );
            await expect(
                page.getByRole("tab", { name: "Оригинал с пометками", exact: true }),
            ).toHaveAttribute("aria-selected", "true");
            if (kind === "docx") {
                await expect(page.locator(".docx-viewer__surface")).toContainText("ясенелист");
                await page
                    .locator(".docx-viewer__surface p")
                    .filter({ hasText: "ясенелист" })
                    .first()
                    .evaluate((element) => {
                        const w = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                        while (w.nextNode()) {
                            const node = w.currentNode as Text;
                            const pos = node.data.indexOf("ясенелист");
                            if (pos < 0) continue;
                            const range = document.createRange();
                            range.setStart(node, pos);
                            range.setEnd(node, pos + "ясенелист".length);
                            const selection = window.getSelection()!;
                            selection.removeAllRanges();
                            selection.addRange(range);
                            const rect = range.getBoundingClientRect();
                            element.dispatchEvent(
                                new MouseEvent("mouseup", {
                                    bubbles: true,
                                    button: 0,
                                    clientX: rect.x,
                                    clientY: rect.y,
                                }),
                            );
                            return;
                        }
                        throw new Error("Missing synthetic text");
                    });
                await page.getByRole("menuitem", { name: entity, exact: true }).click();
                const manual = page.locator(".review-card.is-selected");
                await expect(manual).toContainText("ясенелист");
                await expect(manual).toHaveClass(/pending/);
                await manual.getByRole("button", { name: "Принять", exact: true }).click();
                await page.getByRole("tab", { name: "Шаг 3", exact: true }).click();
            } else {
                await expect(page.locator(".xlsx-review__silurus-viewer")).toHaveAttribute(
                    "aria-busy",
                    "false",
                );
                await page.getByRole("button", { name: "Указать строку или столбец" }).click();
                await page.getByRole("textbox", { name: "Строка или столбец" }).fill("3");
                await page.getByRole("button", { name: /— назначить тип/ }).click();
                await page.getByRole("menuitem", { name: entity, exact: true }).click();
                await expect(page.getByRole("tab", { name: "Шаг 3", exact: true })).toBeEnabled();
                await page.getByRole("tab", { name: "Шаг 3", exact: true }).click();
            }
            await expect(result).toBeEnabled();
            const secondDownload = page.waitForEvent("download");
            await result.click();
            const second = await secondDownload;
            await second.saveAs(info.outputPath(`after-edit.${kind}`));
            const finalZip = await JSZip.loadAsync(await readFile((await second.path())!));
            const parts = await Promise.all(
                Object.values(finalZip.files)
                    .filter((f) => /(?:word\/document|xl\/worksheets\/sheet1)\.xml$/.test(f.name))
                    .map((f) => f.async("string")),
            );
            expect(parts.join("")).not.toContain("ясенелист");
            const keysDownload = page.waitForEvent("download");
            await page.getByRole("button", { name: /^Только ключи/ }).click();
            const keys = await keysDownload;
            expect(await readFile((await keys.path())!, "utf8")).toContain("ясенелист");
            await page.screenshot({ path: info.outputPath("regenerated.png"), fullPage: true });
        });
    }
