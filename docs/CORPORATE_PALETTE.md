# Corporate palette acceptance branch

This presentation change was accepted locally; the owner explicitly authorized
commit, push and deployment on 2026-12-09. Rollout remains controlled by
CORPORATE_PALETTE_TEST. No authentication, masking, OCR, keys or Office export
contracts change.

## Operator instructions / Инструкция оператора

Установите `CORPORATE_PALETTE_TEST=true` в окружении фронтенда и перезапустите
его. На странице входа и в
шапке приложения появится «Палитра»: «Текущая» и «Корпоративная». Выбор применяется
сразу и сохраняется только в этом браузере под ключом `kashtanka.palette`.
При первом входе без сохранённого выбора включается «Корпоративная». Явно
выбранная «Текущая» сохраняется после входа и перезагрузки. Неверное значение
или недоступное хранилище считаются отсутствием выбора.
Обычная кнопка входа работает как прежде. Корпоративный вариант сохраняет
белую шапку и серые вспомогательные кнопки в светлой схеме; иконки и основные
действия используют зелёный цвет. Синей заливки шапки нет. Светлая, тёмная и системная схема
выбираются независимо существующим переключателем. Открытый документ, решения и
черновики сохраняются при смене палитры. Если браузер запретил хранилище, выбор
действует до перезагрузки; при загрузке с включённым флагом используется
корпоративная палитра.

Без флага или при любом значении кроме точного `true` переключателя нет, и
сохранённая корпоративная палитра не применяется даже перед первым кадром.
Палитра принята оператором; production-включение разрешено отдельно. Локальный адрес приёмки:
<http://127.0.0.1:15005> (отдельный backend 18005).

## Implementation

`palette-state.ts` owns admission/storage/bootstrap. A synchronous head script
sets `data-theme` before the body is painted and catches storage denial. With
the flag enabled, absent/invalid/blocked storage defaults to corporate while an
explicitly stored default remains current; with the flag disabled, current is
always forced without consulting storage. The
root layout is dynamic, so the server reads the runtime flag for every route,
including otherwise prerendered pages, and supplies it to PaletteProvider.
The production flag is not baked into static HTML or a Docker build argument. The provider changes
only presentation context and the root attribute, never document state or keys.
The chooser uses the existing icon Tabs presentation, with two accessible Russian
labels, tooltips and arrow-key navigation. Its swatch and check icons distinguish
the current and corporate palettes. The login artwork/card keep their existing outline.

`globals.css` owns role tokens and component-state rules: neutral navigation, green
primary actions/icons, existing gray secondary controls, neutral gray selected fragment
and matching row, opaque gray disabled controls and a dark-green/white focus ring.
Raster highlights use a transparent gray fill to keep the printed source readable;
these screen decorations never enter exported bytes.
The owner explicitly revised the PDF reference during acceptance: no blue header,
no decorative login line, and no new rectangular button/group frames.
The later owner correction also removes the warm fill and brown border from
selected proposals/fragments in favor of neutral gray in both appearances.
Light/dark classes remain independent; default palette selectors exclude `.dark`.
Corporate dark mode retains dark neutral surfaces and uses lighter ordinary
accent text while primary buttons keep the approved green/white pair.

The shared Button adapter retains HeroUI 3.2.8 props/ref, press handling and
ButtonGroup composition. After hydration, corporate controls promote legacy
aria-disabled to `isDisabled`, producing the real native disabled attribute.
Default behavior and its SSR workaround remain unchanged. No DOM observers or
workflow remounts are used. Existing inline disabled explanations remain visible.

## Validation

Unit coverage includes flag admission, pre-paint refusal, denied/corrupt storage,
palette-only persistence, draft identity, hidden chooser and native disabled.
Browser and screen/state coverage, commands, limitations and screenshots are
recorded outside Git in the acceptance report under
`/Users/Maxutka/Kashtanka-archive/Отчёты/2026-12-09-corporate-palette`.
