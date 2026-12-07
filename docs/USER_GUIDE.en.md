# Kashtanka user guide

[Русский](USER_GUIDE.ru.md)

A three-step guide opens after entry. Dismiss it with the close icon, “Закрыть”,
“Понятно, начать работу”, or Escape. On mobile, content scrolls inside the dialog.
Use “Инструкция” in the header to reopen it at any step. It appears again on a
fresh application load; switching document format or mode does not reopen it.

1. **Upload.** Choose Word or Excel, masking or unmasking mode, and a document.
2. **Review.** Select a proposal card to navigate to its source. Accept, reject,
   or adjust the boundaries and type. Editing boundaries does not accept a
   proposal. Document search finds repeated text without case sensitivity.
3. **Save.** Inspect the result and processing statistics. Download the document,
   YAML keys, or the complete ZIP. Step 3 also provides printing and email-draft
   preparation. Attach the downloaded document to the email manually.

Keep keys separately: they contain original values. To restore them, select
“Демаскировка” and upload the masked document together with its keys.

To propose a dictionary rule, open an organization card at step 2 and select
“Предложить в словарь”. Choose “Всегда маскировать” (always mask) or
“Не маскировать” (never mask), give a reason, and consent to sending the fragment
to the administrator. The request never changes the dictionary automatically.
The document, filename, and surrounding context are excluded. Email notification
depends on the configured sender.

## Excel money review

At step 2 open «Поиск сумм». The workbook stays unchanged. Select a card to
navigate to its source sheet/cell, inspect its value, currency, role and
warnings, then confirm or reject it. Repeated amounts are independent. Check
hidden locations in Excel. Formula cells are separate observations: formulas
are not recalculated and cached values are not verified. A scale warning keeps
the normalized amount undefined even after confirmation. Money decisions never
create masks, YAML keys or changes to the downloaded workbook.
