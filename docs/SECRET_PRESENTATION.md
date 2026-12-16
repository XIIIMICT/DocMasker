# Secret Kashtanka presentation

Owner-approved illustrated game splash and full-application presentation.
Version 0.6.0 includes the presentation source in Git with explicit owner
authorization. Deployment verification is recorded separately from this guide.

## Инструкция оператора

На странице входа нажмите на обычную собаку семь раз подряд. Между нажатиями
допускается пауза до пяти секунд; после более длинной паузы счёт начинается
заново. Можно перейти к собаке клавишей Tab и нажимать Enter или пробел.
Удержание клавиши не заменяет отдельные нажатия. Первые шесть нажатий оформление
не меняют. Седьмое включает игровую заставку; обычная кнопка входа работает как
раньше. Временный доступ показывает «Войти», Telegram сохраняет свой механизм
и сообщения ожидания/ошибок.

Режим продолжается **во всём приложении после входа**: выбор Word / Excel и PDF / сканы,
профиль и категории, проверка, правки/OCR, результат, ключи, печать, письмо и
демаскировка. Семь нажатий на LOGIN — способ включения, не граница оформления.
Выбранное оформление сохраняется при перезагрузке в этом браузере.

«Обычный режим» возвращает отдельно выбранную текущую/корпоративную палитру и
светлую/тёмную/системную тему. Документ, формат, типы данных, черновик OCR,
принятые решения, текущий шаг и сформированный результат сохраняются без
повторного анализа. Секретный режим не добавлен третьей вкладкой в «Палитру».
Обычный первый вход остаётся корпоративным при включённом прежнем флаге;
существующее явное предпочтение пользователя имеет прежний приоритет.

Если браузер запрещает хранилище, оформление действует на текущей странице,
но после перехода/перезагрузки может потребоваться включение заново. Изменение
секретного предпочтения в соседней вкладке синхронизируется без сброса работы.

Неоновый стиль относится к интерфейсу. Сам документ, таблица, скан и скачанные
файлы сохраняют собственное оформление. Office выдаёт документ и отдельные
ключи YAML. В адаптации для обратимого PDF восстановление относится только к
подготовленному растровому документу с его собственными ключами, не к произвольному
скану. Доступность реального PDF-восстановления определяется интегрированным
контрактом, а не оформлением.
PDF → Word/Excel восстанавливает исправленный распознанный текст, а не скан.
Тексты предупреждений о тестовом ресурсе и сроке хранения сохраняются
из текущей базы 0.5.9: закрытие вкладки не гарантирует немедленного удаления.

## Implementation boundary

- `secret-state.ts`: literal `on` admission under
  `kashtanka.secret-presentation`, bounded seven-activation sequence and a tiny
  pre-paint bootstrap. Invalid/missing/blocked storage means off. Only `on/off`
  is stored; no files, values, names, decisions, keys, session/auth data.
- `SecretProvider`: stable ancestor inside existing providers, separate from
  `PaletteProvider` and next-themes. Updates the root `data-secret` and context,
  never a workflow key, route or child type. Handles the browser storage event
  for same-origin tab synchronization; setting presentation grants no access.
- `LoginMascot`: native button on login only, one click per activation, primary
  pointer/Enter/Space support, modifiers ignored, key-repeat suppressed. The
  sequence resets after activation or a pause over five seconds. Focus moves
  to the visible exit action when entering through the mascot.
- `PaletteChooser`: while secret is active, renders its exit action instead
  of ordinary palette tabs (including when their test flag is off). Exiting
  never calls `setPalette` or writes the normal theme key.
- `Button`: retains HeroUI props/ref/group behavior and ordinary SSR workaround;
  after hydration secret presentation promotes legacy aria-disabled props to
  native disabled just like the accepted corporate presentation.
- `secret.css`: scoped override loaded after existing styles; supplies angular
  HeroUI surfaces, original format symbols, yellow actions and pink/gold detail.
  The existing format Tabs become the menu; their event handlers/uploader stay
  unchanged. Condensed font applies to selected UI headings, not document text.
  Scrolling entry panels use content-sized grid rows to prevent overlapping
  controls on short desktops. Work/review headers stay compact. On narrow
  screens the header actions wrap to keep them inside the viewport.

No alternate viewer, detector, uploader, auth mode or backend contract is added.
No transform/filter is applied to document, Excel canvas, OCR scan, masking
overlays or source-selection geometry. Native document styles stay local to
their viewers. Printing hides the decorative presentation and uses the existing
print/export handlers. Reduced motion disables presentation animations and
transitions; there is no flashing effect.

The owner-requested chestnut/dollar snowfall is a deterministic CSS animation
of 18 decorative background particles (10 on phones), via `SecretSnow` in both
login variants and the app shell. It has `aria-hidden`, no pointer events or
focus targets, and a lower stacking layer than the working/document panes.
It is absent in ordinary presentation, reduced motion and print. It does not
run a JavaScript frame loop, touch any viewer or alter exported bytes.

## Local assets

`front/public/secret/kashtanka-owner.jpg` is the exact supplied owner artwork
(SHA-256 `fadb255b9d05bf64f969a897bd0d4d145156a78dec35e746f433bdbd39d0d738`).
It is not redrawn. Login preserves the full composition at 1920 × 1080; narrow
screens display the entire poster above the live menu and notices. The small
working-header dog is a CSS viewport of the same art. The ROSHIM mark asset is
unchanged.

Oswald variable font is served locally, licensed SIL OFL 1.1; source and license
are next to the font under `public/secret/`. No font CDN, tracker or network art
dependency. Existing action handlers remain; `icons.tsx` retains ordinary Iconoir
drawings and pairs them with original comic silhouettes from `game-icon.tsx`.
CSS selects only one presentation before paint. The new pack uses dark ink,
offset pink depth, cream paper, gold hardware and violet glass. Original corporate
green does not color secret action icons. The original brand mark remains a
brand asset, separate from the action icon pack.

The format menu, upload, document placeholder, profile, search, editing,
downloads/keys/ZIP, print/mail, help and appearance controls share this pack.
Functional pictograms keep their meaning: scanning has a flatbed scanner with
an illuminated glass, search a magnifier, upload/download directional arrows
and trays, recovery a key, ZIP an archive with a zipper, print a printer and
mail an envelope. Office shows a document and table, not a briefcase or money.
There is no accessory strip or money/weapon substitution for an action.
The existing dog poster and its bytes are unchanged. Ordinary presentation
keeps its previous icons. No document coordinates, canvas or exported bytes are styled.

## Verification

`e2e/secret-icons.smoke.spec.ts` verifies semantic upload/scanner drawings,
absence of inherited green in the visible icon artwork, CSS-only presentation
switching and draft preservation. Ordinary icons and the original brand return
on exit; source/document SVGs never share the icon classes.

Unit cases: strict storage admission and blocked bootstrap, first-six/seventh,
sequence reset/pause/clock reversal, ordinary preference separation, native
disabled, component/draft/decision identity and exit with blocked persistence.

`e2e/secret-presentation.smoke.spec.ts` uses real temporary entry, login and
reload, keyboard/focus, reduced motion, narrow layout, ordinary light/dark and
current/corporate restoration, DOCX/XLSX profile/review/result preservation,
actual document/YAML/ZIP downloads and own-key restoration. The login scenario
confirms the Basic protection profile through the UI when the profile screen
appears before entering a draft. Tests exercise
cross-tab synchronization using the native StorageEvent contract, not an app
test endpoint. `e2e/secret-pdf.smoke.spec.ts` checks actual local PDF raster
export, an accepted region, unsaved OCR correction and acknowledgement across
presentation changes. It requires external synthetic fixture paths.

Existing security-access, OCR-document/text and PDF-conversion regressions
remain independently runnable. `E2E_SECRET_PRESENTATION=on` optionally seeds
only browser storage in Playwright configuration for those suites. Run normal
regressions without that variable. `SECRET_UI_REPORT` optionally writes local
screenshots. Tests use an isolated temporary entry stand and synthetic fixtures;
they do not authorize deployment or sending mail.

## Unified entry adaptation (local integration)

The presentation exposes two logical entries, Office (Word / Excel) and PDF /
scans, through the parent workflow selector. FormatIcon accepts office for the
combined document/table symbol; loaded document format remains parent-owned.
The shared real upload accepts supported recovery pairs/ZIP through the parent
parser. Drag feedback is noninteractive and cannot intercept nested drops.
Hover, keyboard focus, disabled controls, errors and progress have distinct
secret surfaces. No labels, retention notices, export actions or restore
contracts are replaced by presentation code. Ordinary appearance is unchanged.

The 0.5.9 Word result-tab fix stays in the parent. Shared masker-page adapter
hunks are delivered separately for integration; do not overwrite that file with
the older secret snapshot. Combined browser evidence must name exact parent
snapshots and actual downloaded artifacts before claiming all-format acceptance.

On narrow secret PDF results, the existing delivery card precedes the tall native
PDF canvas so real PDF/YAML/ZIP actions and separate-key limitations are visible
before scrolling through the document. The native PDF canvas keeps a neutral
background; no source coordinates, raster bytes or viewer transforms change.

On phones, input/result label rows wrap their existing stats indicator below
the tabs; long recovery status must not expand the page horizontally.
