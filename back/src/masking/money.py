"""Conservative deterministic money detection for Russian DOCX review."""

from __future__ import annotations

import re
from bisect import bisect_right
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation

_SPACE = " \t\u00a0\u202f\u2009"
_NUMBER = rf"(?:\d{{1,3}}(?:[{_SPACE}]\d{{3}})+(?:[.,]\d{{1,2}})?|\d{{1,3}}(?:[.,]\d{{3}})+(?:[.,]\d{{1,2}})?|\d+(?:[.,]\d{{1,2}})?)"
_NUMERIC_RE = re.compile(
    rf"(?<![\w\d])(?P<sign>[+\-−]?\s*\(?\s*)?(?P<number>{_NUMBER})(?P<scale>\s*(?:тыс\.?|млн\.?|миллион\w*|млрд\.?|миллиард\w*))?(?![\w\d])",
    re.IGNORECASE,
)
_CURRENCY_PREFIX_RE = re.compile(r"(?i)(?:\b(?:RUB|USD|EUR|GBP)\s*|[$€£₽]\s*)$")
_CURRENCY_SUFFIX_RE = re.compile(r"(?i)^\s*(?:руб(?:\.|лей|ля|лю|лях|лями)?|₽|RUB|USD|EUR|GBP|€|£)(?!\w)")
_KOPEK_RE = re.compile(r"(?i)\s*(?P<value>\d{1,2})\s*(?:коп(?:\.|еек|ейки|ейка|еек)?)(?!\w)")
_KOPEK_WORD_RE = re.compile(r"(?i)\s*(?P<unit>коп(?:\.|еек|ейки|ейка|еек)?)(?!\w)")
_DATE_RE = re.compile(r"(?<![\w\d])(?:\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})(?![\w\d])")
_PERCENT_RE = re.compile(r"^\s*%")
_NON_MONEY_AFTER_RE = re.compile(
    r"(?i)^\s*(?:%|шт\.?|ед\.?|м²|м2|кв\.?\s*м|см|мм|км|кг|г\.?|т\.?|л\.?|мл(?!н)|час\w*|дн\.?|мес\.?|год\w*)(?!\w)"
)
_NEGATIVE_BEFORE_RE = re.compile(
    r"(?i)(?:№\s*|\b(?:договор\w*|сч[её]т\w*|накладн\w*|позици\w*|артикул\w*|ИНН|КПП|ОГРН|БИК|СНИЛС|паспорт\w*)\s*(?:№|номер)?\s*[:№]?\s*)$"
)
_MONEY_LABEL_RE = re.compile(
    r"(?i)\b(?:цена(?:\s+за\s+(?:единицу|ед\.?))?|стоимость|сумма|к\s+оплате|итого|всего|аванс|предоплата|скидка|сумма\s+ндс|ндс\s*,?\s*(?:руб|рублей|₽)|без\s+ндс|с\s+ндс)\b"
)
_VAT_AMOUNT_RE = re.compile(
    r"(?i)(?:сумма\s+ндс|в\s+том\s+числе\s+ндс(?:\s+\d{1,2}\s*%)?|ндс\s+(?:сверху|сверх)|ндс\s+\d{1,2}\s*%|ндс\s*,?\s*(?:руб|рублей|₽))"
)
_VAT_RELATION_RE = re.compile(
    r"(?i)(?:в\s+том\s+числе\s+ндс|ндс\s+(?:сверху|сверх)|сумма\s+без\s+ндс|без\s+ндс|с\s+ндс)\s*[:=—-]?\s*(?:\d{1,2}\s*%\s*[:=—-]?\s*)?"
)
_ROLE_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("vat_amount", _VAT_AMOUNT_RE, "Сумма НДС"),
    ("base", re.compile(r"(?i)\b(?:сумма\s+)?без\s+ндс\b"), "Сумма без НДС"),
    ("total", re.compile(r"(?i)\b(?:итого|всего|к\s+оплате|с\s+ндс)\b"), "Итоговая сумма"),
    ("unit_price", re.compile(r"(?i)\bцена(?:\s+за\s+(?:единицу|ед\.?))?\b"), "Цена"),
    ("advance", re.compile(r"(?i)\b(?:аванс|предоплата)\b"), "Аванс"),
    ("discount", re.compile(r"(?i)\bскидка\b"), "Скидка"),
    ("money", re.compile(r"(?i)\b(?:стоимость|сумма)\b"), "Денежная сумма"),
)

_ONES = {
    "ноль": 0,
    "один": 1,
    "одна": 1,
    "одну": 1,
    "одного": 1,
    "одной": 1,
    "два": 2,
    "две": 2,
    "двух": 2,
    "три": 3,
    "трёх": 3,
    "трех": 3,
    "четыре": 4,
    "пять": 5,
    "шесть": 6,
    "семь": 7,
    "восемь": 8,
    "девять": 9,
    "десять": 10,
    "одиннадцать": 11,
    "двенадцать": 12,
    "тринадцать": 13,
    "четырнадцать": 14,
    "пятнадцать": 15,
    "шестнадцать": 16,
    "семнадцать": 17,
    "восемнадцать": 18,
    "девятнадцать": 19,
}
_TENS = {
    "двадцать": 20,
    "тридцать": 30,
    "сорок": 40,
    "пятьдесят": 50,
    "шестьдесят": 60,
    "семьдесят": 70,
    "восемьдесят": 80,
    "девяносто": 90,
}
_HUNDREDS = {
    "сто": 100,
    "двести": 200,
    "триста": 300,
    "четыреста": 400,
    "пятьсот": 500,
    "шестьсот": 600,
    "семьсот": 700,
    "восемьсот": 800,
    "девятьсот": 900,
}
_SCALE = {
    "тысяча": 1_000,
    "тысячи": 1_000,
    "тысяч": 1_000,
    "миллион": 1_000_000,
    "миллиона": 1_000_000,
    "миллионов": 1_000_000,
    "миллиард": 1_000_000_000,
    "миллиарда": 1_000_000_000,
    "миллиардов": 1_000_000_000,
}
_NUMBER_WORDS = set(_ONES) | set(_TENS) | set(_HUNDREDS) | set(_SCALE)
_RUBLE_RE = re.compile(r"(?i)(?:руб(?:\.|лей|ля|лю|лях|лями)?|₽)")
_WORDS_RE = re.compile(r"[А-Яа-яЁё]+")
_WORDS_BEFORE_CURRENCY = re.compile(r"(?i)\b(?:руб(?:\.|лей|ля|лю|лях|лями)?|₽)")
_FORMULA_CONTEXT_RE = re.compile(r"(?i)кол-?во|количество|цена|сумма|итого|всего|ндс")
_MULTIPLY_EQUALS_RE = re.compile(
    rf"(?i)(?P<quantity>\d{{1,6}})\s*(?:шт\.?|ед\.?)\s*[×*xх]\s*"
    rf"(?P<price>{_NUMBER})\s*(?:руб(?:\.|лей|ля)?|₽)?\s*=\s*"
    rf"(?P<total>{_NUMBER})\s*(?:руб(?:\.|лей|ля)?|₽)"
)


@dataclass(frozen=True)
class MoneyCandidate:
    """A display span plus exact source ranges that contain numeric value text."""

    start: int
    end: int
    mask_ranges: tuple[tuple[int, int], ...]
    canonical: str | None
    currency: str | None
    reason: str
    role: str | None
    status: str
    warning: str | None = None
    kind: str = "numeric"


def _parse_number(value: str, scale: str = "") -> Decimal | None:
    compact = re.sub(rf"[{_SPACE}]", "", value)
    separators = [index for index, char in enumerate(compact) if char in ",."]
    decimal_separator: str | None = None
    if "," in compact and "." in compact:
        decimal_separator = "," if compact.rfind(",") > compact.rfind(".") else "."
        integer = compact.rsplit(decimal_separator, 1)[0]
        fraction = compact.rsplit(decimal_separator, 1)[1]
        grouping = "." if decimal_separator == "," else ","
        groups = integer.split(grouping) if grouping in integer else [integer]
        if not (1 <= len(fraction) <= 2 and groups[0].isdigit() and 1 <= len(groups[0]) <= 3):
            return None
        if len(groups) > 1 and any(len(group) != 3 or not group.isdigit() for group in groups[1:]):
            return None
        compact = "".join(groups) + "." + fraction
    elif separators:
        separator = compact[separators[0]]
        pieces = compact.split(separator)
        if len(pieces) > 1 and all(len(piece) == 3 and piece.isdigit() for piece in pieces[1:]):
            if len(pieces) == 2:
                # A single 1.250 / 1,250 is ambiguous without external locale data.
                return None
            compact = "".join(pieces)
        elif len(pieces) == 2 and 1 <= len(pieces[1]) <= 2 and pieces[0].isdigit():
            compact = pieces[0] + "." + pieces[1]
        else:
            return None
    try:
        result = Decimal(compact)
    except InvalidOperation:
        return None
    if scale:
        key = scale.lower().strip().rstrip(".")
        multiplier = (
            1_000
            if key == "тыс"
            else 1_000_000
            if key in {"млн", "миллион", "миллиона", "миллионов"}
            else 1_000_000_000
        )
        result *= multiplier
    return result


def _parse_cardinal(words: list[str]) -> int | None:
    if not words or len(words) > 24 or any(word not in _NUMBER_WORDS for word in words):
        return None
    total = 0
    group = 0
    for word in words:
        if word in _HUNDREDS:
            group += _HUNDREDS[word]
        elif word in _TENS:
            group += _TENS[word]
        elif word in _ONES:
            group += _ONES[word]
        else:
            scale = _SCALE[word]
            total += max(group, 1) * scale
            group = 0
    return total + group


def _role(context: str) -> tuple[str | None, str | None]:
    for role, pattern, title in _ROLE_PATTERNS:
        if pattern.search(context):
            return role, title
    return None, None


def _money_warning(text: str, candidate: MoneyCandidate) -> str | None:
    before = text[max(0, candidate.start - 110) : candidate.start]
    after = text[candidate.end : min(len(text), candidate.end + 30)]
    local = before + text[candidate.start : candidate.end] + after
    if _VAT_RELATION_RE.search(local) and re.search(r"(?i)ндс(?:\s+(?:сверху|сверх))?\s*\d{1,2}\s*%", local):
        return "Сумма связана с НДС и ставкой: проверьте, можно ли восстановить её расчётом."
    return candidate.warning


def _currency(before: str, after: str) -> tuple[str | None, int, int]:
    prefix = _CURRENCY_PREFIX_RE.search(before)
    suffix = _CURRENCY_SUFFIX_RE.match(after)
    if prefix:
        token = prefix.group(0).strip().upper()
        code = {"$": "USD", "€": "EUR", "£": "GBP", "₽": "RUB"}.get(token, token)
        return code, -len(prefix.group(0)), len(suffix.group(0)) if suffix else 0
    if suffix:
        token = suffix.group(0).strip().upper().rstrip(".")
        code = "RUB" if token in {"₽", "РУБ", "РУБЛЕЙ", "РУБЛЯ", "РУБЛЮ", "РУБЛЯХ", "РУБЛЯМИ"} else token
        return code, 0, len(suffix.group(0))
    return None, 0, 0


def _numeric_candidates(text: str, table_header: str) -> list[MoneyCandidate]:
    found: list[MoneyCandidate] = []
    dates = [item.span() for item in _DATE_RE.finditer(text)]
    for match in _NUMERIC_RE.finditer(text):
        number_start, number_end = match.span("number")
        if any(number_start < end and start < number_end for start, end in dates):
            continue
        sign = match.group("sign") or ""
        raw_number = match.group("number")
        scale = match.group("scale") or ""
        if _PERCENT_RE.match(text[number_end:]) or _NON_MONEY_AFTER_RE.match(text[number_end:]):
            continue
        before = text[max(0, number_start - 24) : number_start]
        after = text[match.end() : min(len(text), match.end() + 32)]
        currency, prefix_len, suffix_len = _currency(before, after)
        paired_words = bool(
            re.match(r"\s*\(\s*[а-яё]", text[number_end : min(len(text), number_end + 8)], re.IGNORECASE)
        ) and bool(
            re.search(r"(?i)\bруб(?:\.|лей|ля|лю|лях|лями)?\b", text[number_end : min(len(text), number_end + 140)])
        )
        context_start = max(0, number_start - 55)
        local_context = text[context_start:number_end]
        role, role_title = _role(table_header or local_context)
        header_money = bool(
            re.search(r"(?i)\b(?:цена|сумма|стоимость|итого|всего|оплате|ндс\s*,?\s*(?:руб|сумм))\b", table_header)
        )
        if not currency and not role and not header_money and not paired_words:
            continue
        if _NEGATIVE_BEFORE_RE.search(before):
            continue
        parsed = _parse_number(raw_number, scale)
        negative = sign.strip().startswith(("-", "−"))
        start = number_start + prefix_len
        if negative:
            start = number_start - len(sign.lstrip())
        end = match.end() + suffix_len
        reason = (
            "валюта"
            if currency
            else "заголовок денежной колонки"
            if header_money
            else role_title or "денежный контекст"
        )
        status = "явное денежное обозначение" if currency and parsed is not None else "проверьте формат или контекст"
        mask_ranges = [(start if negative else number_start, number_end)]
        canonical = format(parsed, "f") if parsed is not None else None
        # A ruble/kopeck pair is one proposal with two exact editable values.
        if currency == "RUB" and parsed is not None:
            kop = _KOPEK_RE.match(text[end:])
            if kop:
                kop_start = end + kop.start("value")
                kop_end = end + kop.end("value")
                try:
                    kopeks = int(kop.group("value"))
                except ValueError:
                    kopeks = 100
                if kopeks < 100:
                    parsed += Decimal(kopeks).scaleb(-2)
                    canonical = format(parsed, "f")
                    mask_ranges.append((kop_start, kop_end))
                    end += kop.end()
        if parsed is not None:
            if negative:
                parsed = -parsed
            canonical = format(parsed, "f")
        header_currency = None
        if table_header:
            token = re.search(r"(?i)руб\w*\.?|₽|\bRUB\b|\bUSD\b|\bEUR\b|\bGBP\b|[$€£]", table_header)
            if token:
                header_currency = _currency("", token.group())[0] or _currency(token.group(), "")[0]
        warning = None
        if currency and header_currency and currency != header_currency:
            warning = "Валюта ячейки отличается от валюты заголовка; проверьте валютный контекст."
        if currency is None:
            currency = header_currency
        found.append(
            MoneyCandidate(
                start=start,
                end=end,
                mask_ranges=tuple(mask_ranges),
                canonical=canonical,
                currency=currency,
                reason=reason,
                role=role,
                status=status,
                warning=warning,
            )
        )
    return found


def _word_candidates(text: str) -> list[MoneyCandidate]:
    result: list[MoneyCandidate] = []
    tokens = list(_WORDS_RE.finditer(text))
    token_ends = [token.end() for token in tokens]
    for currency_match in _WORDS_BEFORE_CURRENCY.finditer(text):
        currency_start, currency_end = currency_match.span()
        prior_end = bisect_right(token_ends, currency_start)
        prior = tokens[max(0, prior_end - 24) : prior_end]
        if not prior:
            continue
        selected: list[re.Match[str]] = []
        boundary = currency_start
        for token in reversed(prior):
            word = token.group(0).lower()
            if word not in _NUMBER_WORDS or not text[token.end() : boundary].isspace():
                break
            selected.append(token)
            boundary = token.start()
        selected.reverse()
        values = [token.group(0).lower() for token in selected]
        numeric = _parse_cardinal(values)
        if numeric is None:
            continue
        start, end = selected[0].start(), currency_end
        ranges = [(start, selected[-1].end())]
        kop = _KOPEK_RE.match(text[end:])
        amount = Decimal(numeric)
        if kop:
            kop_value = int(kop.group("value"))
            if kop_value < 100:
                amount += Decimal(kop_value).scaleb(-2)
                ranges.append((end + kop.start("value"), end + kop.end("value")))
                end += kop.end()
        else:
            following = text[end : end + 80]
            following_words = list(_WORDS_RE.finditer(following))[:4]
            kop_words: list[re.Match[str]] = []
            for token in following_words:
                if token.group(0).lower() not in _NUMBER_WORDS:
                    break
                kop_words.append(token)
            if kop_words:
                word_kop = _KOPEK_WORD_RE.match(following[kop_words[-1].end() :])
                kop_value = _parse_cardinal([token.group(0).lower() for token in kop_words])
                if word_kop and kop_value is not None and 0 <= kop_value < 100:
                    amount += Decimal(kop_value).scaleb(-2)
                    ranges.append((end + kop_words[0].start(), end + kop_words[-1].end()))
                    end += kop_words[-1].end() + word_kop.end()
        result.append(
            MoneyCandidate(
                start=start,
                end=end,
                mask_ranges=tuple(ranges),
                canonical=format(amount, "f"),
                currency="RUB",
                reason="сумма прописью",
                role="money",
                status="явная сумма прописью",
                kind="words",
            )
        )
        closing = re.match(r"\s*\)", text[end:])
        if closing:
            result[-1] = replace(result[-1], end=end + closing.end())
    return result


def detect_money(text: str, *, table_header: str = "", table_context: str = "") -> list[MoneyCandidate]:
    """Find explicit currency amounts, labelled amounts and Russian amounts in words."""
    candidates = _numeric_candidates(text, table_header) + _word_candidates(text)
    candidates.sort(key=lambda item: (item.start, -(item.end - item.start)))
    output: list[MoneyCandidate] = []
    for item in candidates:
        if output and item.start < output[-1].end:
            continue
        output.append(item)

    # Link an adjacent numeral and its parenthetical wording only when the parsed
    # value and currency agree. A mismatch remains two review items with a warning.
    for index, first in enumerate(output):
        if first.canonical is None:
            continue
        for other_index in range(index + 1, len(output)):
            second = output[other_index]
            gap = text[first.end : second.start]
            if second.start - first.end > 8:
                break
            if first.kind == second.kind or not re.fullmatch(r"\s*\(?\s*", gap):
                continue
            same_currency = first.currency is None or second.currency is None or first.currency == second.currency
            same_value = second.canonical is not None and Decimal(first.canonical) == Decimal(second.canonical)
            if same_currency and same_value:
                linked = MoneyCandidate(
                    start=first.start,
                    end=second.end,
                    mask_ranges=tuple(sorted((*first.mask_ranges, *second.mask_ranges))),
                    canonical=first.canonical,
                    currency=first.currency or second.currency,
                    reason="цифры и совпадающая сумма прописью",
                    role=first.role or second.role,
                    status="цифры и пропись совпадают",
                    kind="paired",
                )
                output[index] = linked
                output.pop(other_index)
            else:
                warning = "Сумма цифрами и сумма прописью расходятся; проверьте обе записи."
                output[index] = replace(first, warning=warning)
                output[other_index] = replace(second, warning=warning)
            break
    for relation in _MULTIPLY_EQUALS_RE.finditer(text):
        price = _parse_number(relation.group("price"))
        total = _parse_number(relation.group("total"))
        if price is None or total is None:
            continue
        try:
            exact = Decimal(relation.group("quantity")) * price == total
        except InvalidOperation:
            exact = False
        if not exact:
            continue
        price_range = relation.span("price")
        total_range = relation.span("total")
        warning = (
            "В тексте есть явная связь «количество × цена = сумма»; проверьте все связанные значения перед экспортом."
        )
        output = [
            replace(
                candidate,
                warning=warning,
            )
            if (candidate.start < price_range[1] and price_range[0] < candidate.end)
            or (candidate.start < total_range[1] and total_range[0] < candidate.end)
            else candidate
            for candidate in output
        ]
    table_context = table_context or table_header
    formula_context = (
        bool(_FORMULA_CONTEXT_RE.search(table_context))
        and bool(re.search(r"(?i)кол-?во|количество", table_context))
        and bool(re.search(r"(?i)цена", table_context))
        and bool(re.search(r"(?i)ндс|итого|всего|сумм", table_context))
    )
    if formula_context:
        warning = "В таблице есть количество, цена и НДС/итог: проверьте, можно ли восстановить сумму расчётом."
        output = [replace(candidate, warning=candidate.warning or warning) for candidate in output]
    output = [replace(candidate, warning=_money_warning(text, candidate)) for candidate in output]
    return sorted(output, key=lambda item: item.start)
