"""Bounded, offline Hunspell proposals; source text and mask decisions are immutable."""

import os
import re
import subprocess
from functools import lru_cache
from pathlib import Path

MAX_TEXT = 8000
MAX_TOKENS = 256
MAX_ISSUES = 32
MAX_UNKNOWN = 64
DICTIONARY = "hunspell+LibreOffice-ru-eff9495+project-v1"
_TOKENS = re.compile(r"[\w\u0300-\u036f]+(?:[-'’][\w\u0300-\u036f]+)*")
_RUSSIAN = re.compile(r"[А-Яа-яЁё]{3,32}\Z")
_ROOT = Path(__file__).resolve().parents[2] / "config" / "ocr"
# An explicit finite OCR confusion rule, not an arbitrary digit-to-letter map.
_OBVIOUS = {"догов0р": "договор"}
_HEADINGS = frozenset(
    {
        "количество",
        "стоимость",
        "наименование",
        "итого",
        "единица",
        "измерения",
        "цена",
        "всего",
        "сумма",
        "работы",
        "материалы",
        "эксплуатация",
        "машины",
        "заработная",
        "плата",
        "затраты",
        "оборудование",
        "документ",
        "организация",
        "рублей",
        "копеек",
        "договор",
        "исполнитель",
        "согласовано",
        "утверждаю",
        "расчёт",
        "смета",
        "проверка",
        "страница",
    }
)
_PROTECTED = re.compile(
    r'https?://\S+|\S+@\S+|«[^»]*»|"[^"\n]*"'
    r"|(?im:^.*(?:\bИНН\b|\bСНИЛС\b|\bФИО\b|паспорт|\bадрес\b|\bООО\b|\bПАО\b|\bАО\b|№|\bБИК\b|\bКПП\b|\bсч[её]т\b).*$)"
    r"|[+−\-]?\d[\d\s.,OОoоЗЗIІl]*(?:руб\w*|коп\w*|₽|%|USD|EUR|RUB)"
    r"|\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b",
    re.IGNORECASE,
)


@lru_cache(maxsize=1)
def _terms() -> frozenset[str]:
    # Only the versioned static project vocabulary is cached. No document learning.
    return frozenset(
        line.strip().casefold()
        for line in (_ROOT / "project-terms.txt").read_text().splitlines()
        if line.strip() and not line.startswith("#")
    )


def _distance(left: str, right: str) -> int:
    previous_previous: list[int] = []
    previous = list(range(len(right) + 1))
    for row, char in enumerate(left, 1):
        current = [row]
        for column, other in enumerate(right, 1):
            value = min(current[-1] + 1, previous[column] + 1, previous[column - 1] + (char != other))
            if row > 1 and column > 1 and char == right[column - 2] and left[row - 2] == other:
                value = min(value, previous_previous[column - 2] + 1)
            current.append(value)
        previous_previous, previous = previous, current
    return previous[-1]


def _choices(words: list[str]) -> list[list[str] | None]:
    """One fixed local process; escape the Hunspell command protocol, no shell."""
    if not words:
        return []
    result = subprocess.run(  # noqa: S603 - fixed CLI and dictionary, bounded validated words over stdin
        [os.getenv("HUNSPELL_CMD", "hunspell"), "-a", "-i", "UTF-8", "-p", os.devnull, "-d", str(_ROOT / "ru_RU")],
        input="".join(f"^{word}\n" for word in words).encode(),
        capture_output=True,
        timeout=3,
        check=True,
    )
    if len(result.stdout) > 65536:
        msg = "spelling_limit"
        raise OSError(msg)
    header = result.stdout.decode("utf-8").split("\n", 1)
    if len(header) != 2 or not header[0].startswith("@(#)"):
        msg = "spelling_protocol"
        raise OSError(msg)
    sections = header[1].strip().split("\n\n")
    if len(sections) != len(words):
        msg = "spelling_protocol"
        raise OSError(msg)
    output = []
    for word, section in zip(words, sections, strict=True):
        if section in ("*", "-", "+") or section.startswith("+ "):
            output.append(None)
        elif section.startswith(f"& {word} ") and ": " in section:
            output.append(
                [choice for choice in section.split(": ", 1)[1].split(", ") if _RUSSIAN.fullmatch(choice)][:3]
            )
        elif section.startswith(f"# {word} "):
            output.append([])
        else:
            # Never guess which result belongs to a split or ambiguous input token.
            msg = "spelling_protocol"
            raise OSError(msg)
    return output


def check_spelling(text: str, *, obvious_only: bool = False) -> dict:
    protected = [match.span() for match in _PROTECTED.finditer(text)]
    tokens = list(_TOKENS.finditer(text))
    selected = []
    skipped = 0
    limited = len(tokens) > MAX_TOKENS
    for token in tokens[:MAX_TOKENS]:
        word, lower = token.group(), token.group().lower()
        overlaps = any(a < token.end() and token.start() < b for a, b in protected)
        heading = not obvious_only and any(
            abs(len(lower) - len(candidate)) <= 2 and _distance(lower, candidate) <= 2 for candidate in _HEADINGS
        )
        if (
            overlaps
            or (obvious_only and word not in _OBVIOUS)
            or lower in _terms()
            or (
                word not in _OBVIOUS
                and (not _RUSSIAN.fullmatch(word) or ((word.isupper() or word.istitle()) and not heading))
            )
        ):
            skipped += 1
            continue
        selected.append(token)
        if len(selected) == MAX_UNKNOWN:
            limited = len(tokens) > len(selected) + skipped
            break
    queries = [token.group().lower() for token in selected if token.group() not in _OBVIOUS]
    answers = iter(_choices(queries))
    issues = []
    checked = 0
    for token in selected:
        word = token.group()
        obvious = word in _OBVIOUS
        choices = [_OBVIOUS[word]] if obvious else next(answers)
        checked += 1
        if choices is None:
            continue
        choices = [
            choice.upper() if word.isupper() else choice.capitalize() if word.istitle() else choice
            for choice in choices
        ]
        issues.append(
            {
                "start": token.start(),
                "end": token.end(),
                "word": word,
                "suggestions": choices,
                "obvious": obvious,
                "reason": "Типовая OCR-опечатка отдельного обычного слова вне защищённого участка."
                if obvious
                else "Словарное предложение: обязательно сверьте слово со сканом.",
            }
        )
        if len(issues) == MAX_ISSUES:
            limited = True
            break
    return {
        "issues": issues,
        "checked_words": checked,
        "skipped_words": skipped,
        "limited": limited,
        "dictionary": DICTIONARY,
    }


def check_obvious_cells(texts: list[str]) -> dict:
    """Use exactly the existing protected finite rules, without dictionary guessing."""
    return {"reports": [check_spelling(text, obvious_only=True) for text in texts]}
