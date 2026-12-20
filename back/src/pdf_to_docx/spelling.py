"""Bounded, offline Hunspell proposals; source text and mask decisions are immutable."""

import os
import re
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

from src.native_environment import native_environment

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
# Whole-cell anchors distinguish an OCR artefact from a real quantity. These
# finite variants never authorize generic digit replacement or prose rewriting.
_ESTIMATE_HEADING = re.compile(
    r"\s*(?P<name>[нh][ \t\u00a0]*а(?:именование|минование|менование))"
    r"\s+(?P<work>работ(?:[ \t]+6)?)\s+и\s+затрат,\s+единица\s+измерения\s*",
    re.IGNORECASE,
)
_SPLIT_WORD = re.compile(r"(?<![\w])([А-Яа-яЁё]{1,16})[ \t\u00a0]+([А-Яа-яЁё]{2,24})(?![\w])")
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
        "работ",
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


def _dictionary(argv: list[str], payload: bytes, *, descriptors: tuple[int, ...] = ()) -> bytes:
    return subprocess.run(  # noqa: S603 - fixed helper and server-configured dictionary
        argv,
        input=payload,
        capture_output=True,
        timeout=8 if descriptors else 3,
        check=True,
        pass_fds=descriptors,
        env=native_environment(),
    ).stdout


def _command() -> list[str]:
    return [os.getenv("HUNSPELL_CMD", "hunspell"), "-a", "-i", "UTF-8", "-p", os.devnull, "-d", str(_ROOT / "ru_RU")]


def _supervise_dictionary() -> int:
    from src.native_supervisor import guard_monitor, monitor_child  # noqa: PLC0415

    if sys.argv[1] == "--monitor":
        descriptors = tuple(map(int, sys.argv[2].split(",")))
        return monitor_child(descriptors, _command(), input_fd=int(sys.argv[3]), seconds=3)
    descriptors = tuple(map(int, sys.argv[1].split(",")))
    # Stdin carries only the bounded Hunspell request. A distinct pipe reports
    # caller death so completing a normal request write cannot cancel the work.
    with os.fdopen(os.dup(0), "rb") as payload:
        fd = payload.fileno()
        argv = [sys.executable, "-m", "src.pdf_to_docx.spelling", "--monitor", sys.argv[1], str(fd)]
        return guard_monitor(descriptors, argv, control_fd=int(sys.argv[2]), payload_fds=(fd,))


def _guarded_dictionary(payload: bytes, descriptors: tuple[int, ...]) -> bytes:
    reader, writer = os.pipe()
    try:
        inherited = ",".join(str(fd) for fd in descriptors)
        argv = [sys.executable, "-m", "src.pdf_to_docx.spelling", inherited, str(reader)]
        return _dictionary(argv, payload, descriptors=(*descriptors, reader))
    finally:
        os.close(reader)
        os.close(writer)


def _choices(words: list[str]) -> list[list[str] | None]:
    """One fixed local process; escape the Hunspell command protocol, no shell."""
    if not words:
        return []
    from src.config import get_settings  # noqa: PLC0415
    from src.jobs.capacity import native_operation  # noqa: PLC0415

    payload = "".join(f"^{word}\n" for word in words).encode()
    with native_operation(get_settings(), "generic", "basic", format_group="txt") as guard:
        descriptors = guard.descriptors if guard else ()
        output = _guarded_dictionary(payload, descriptors) if descriptors else _dictionary(_command(), payload)
    if len(output) > 65536:
        msg = "spelling_limit"
        raise OSError(msg)
    header = output.decode("utf-8").split("\n", 1)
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
    issues = []
    heading = _ESTIMATE_HEADING.fullmatch(text) if not protected else None
    if heading:
        for group, target in (("name", "наименование"), ("work", "работ")):
            word = heading[group]
            replacement = _case(target, word)
            if word != replacement:
                issues.append(_issue(*heading.span(group), word, [replacement], obvious=True))
    if not obvious_only:
        # Only one cell and a unique technical term; split words stay advisory.
        for match in list(_SPLIT_WORD.finditer(text))[:MAX_TOKENS]:
            if match[1].lower() in {"и", "в", "на", "за", "по", "из", "от", "до"}:
                continue
            joined = (match[1] + match[2]).lower()
            choices = [
                candidate
                for candidate in _HEADINGS
                if abs(len(joined) - len(candidate)) <= 1 and _distance(joined, candidate) <= 1
            ]
            if len(choices) == 1 and not _overlaps(match.start(), match.end(), protected, issues):
                issues.append(_issue(match.start(), match.end(), match[0], [_case(choices[0], match[0])]))
            if len(issues) >= MAX_ISSUES:
                break
    tokens = list(_TOKENS.finditer(text))
    selected = []
    skipped = 0
    limited = len(tokens) > MAX_TOKENS
    for token in tokens[:MAX_TOKENS]:
        if len(issues) >= MAX_ISSUES:
            limited = True
            break
        word, lower = token.group(), token.group().lower()
        overlaps = _overlaps(token.start(), token.end(), protected, issues)
        heading = not obvious_only and any(
            abs(len(lower) - len(candidate)) <= 2 and _distance(lower, candidate) <= 2 for candidate in _HEADINGS
        )
        mixed = not obvious_only and word == word.lower() and bool(re.fullmatch(r"[а-яё]+6[а-яё]+", word))
        if (
            overlaps
            or (obvious_only and word not in _OBVIOUS)
            or lower in _terms()
            or (
                word not in _OBVIOUS
                and (not (_RUSSIAN.fullmatch(word) or mixed) or ((word.isupper() or word.istitle()) and not heading))
            )
        ):
            skipped += 1
            continue
        selected.append(token)
        if len(selected) == MAX_UNKNOWN:
            limited = len(tokens) > len(selected) + skipped
            break
    queries = [token.group().lower().replace("6", "б") for token in selected if token.group() not in _OBVIOUS]
    answers = iter(_choices(queries))
    checked = 0
    for token in selected:
        word = token.group()
        obvious = word in _OBVIOUS
        choices = [_OBVIOUS[word]] if obvious else next(answers)
        checked += 1
        if choices is None:
            if "6" not in word:
                continue
            choices = [word.replace("6", "б")]
        if not obvious:
            nearby = [
                candidate
                for candidate in _HEADINGS
                if abs(len(word) - len(candidate)) <= 2 and _distance(word.lower(), candidate) <= 2
            ]
            if len(nearby) == 1:
                choices = list(dict.fromkeys([nearby[0], *choices]))[:3]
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
        "issues": sorted(issues[:MAX_ISSUES], key=lambda issue: issue["start"]),
        "checked_words": checked,
        "skipped_words": skipped,
        "limited": limited,
        "dictionary": DICTIONARY,
    }


def _case(replacement: str, original: str) -> str:
    return (
        replacement.upper()
        if original.isupper()
        else replacement.capitalize()
        if original[0].isupper()
        else replacement
    )


def _issue(start: int, end: int, word: str, suggestions: list[str], *, obvious: bool = False) -> dict:
    return {
        "start": start,
        "end": end,
        "word": word,
        "suggestions": suggestions,
        "obvious": obvious,
        "reason": "Типовая OCR-ошибка в полном заголовке сметы."
        if obvious
        else "Возможная OCR-опечатка: сверьте со сканом.",
    }


def _overlaps(start: int, end: int, protected: list[tuple[int, int]], issues: list[dict]) -> bool:
    return any(a < end and start < b for a, b in protected) or any(
        issue["start"] < end and start < issue["end"] for issue in issues
    )


def check_obvious_cells(texts: list[str]) -> dict:
    """Use exactly the existing protected finite rules, without dictionary guessing."""
    return {"reports": [check_spelling(text, obvious_only=True) for text in texts]}


if __name__ == "__main__":
    raise SystemExit(_supervise_dictionary())
