"""
Deterministic, rule-based PII masking for Russian text (Phase 4).

Hybrid of morphological extraction (`natasha`), `phonenumbers` and targeted
regular expressions; fully deterministic, no model download, no GPU. All
curated vocabulary and exception data lives in `config/masking/` and is loaded
into one immutable snapshot at startup (`masking/config.py`). Algorithms,
normalization, span merging and safe matching stay in Python — configuration
is literal data only, never executable code or regex.
"""

import difflib
import re
import threading
import unicodedata
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Protocol

import phonenumbers
from natasha import AddrExtractor, MorphVocab, NamesExtractor

from src.config import get_settings

from .config import ExceptionValue, MaskingConfig, get_config
from .detectors import DETECTORS
from .money import detect_money
from .windowed import dedupe_boundary_spans, iter_windows

# --- Label vocabulary --------------------------------------------------------
PERSON = "person"
PHONE = "phone"
EMAIL = "email"
ADDRESS = "address"
ORGANIZATION = "organization"
LINK = "link"
AMOUNT = "amount"
SNILS = "snils"
PASSPORT_RU = "passport_ru"
BANK_DETAILS = "bank_details"

#: Stable detector run order (the profile abstraction was removed in Phase 4).
DETECTOR_ORDER: tuple[str, ...] = (
    "email",
    "link",
    "bank_details",
    "phone",
    "snils",
    "passport_ru",
    "person",
    "address",
    "organization",
)

# --- Structural regexes (algorithm, not vocabulary) -------------------------
_EMAIL_RE = re.compile(
    r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)+",
)
_URL_RE = re.compile(r"\b[a-z][a-z0-9+.\-]*://[^\s/$.?#].[^\s]*", re.IGNORECASE)
_WORD_RE = re.compile(r"[А-Яа-яЁёA-Za-z][А-Яа-яЁёA-Za-z\-]*")
_WORD_CHAR = re.compile(r"[A-Za-zА-Яа-яЁё0-9]")
_ORG_GAP_RE = re.compile(r"[\s,.;:()\-–—]+")
_ORG_NAME = r"[А-ЯЁ][\w\-]*(?:\s+[А-ЯЁ][\w\-]*){0,4}"
_ORG_QUOTED = (
    r"\"[^\"\n]{1,80}\""
    r"|«[^»\n]{1,80}»"
    r"|„[^“\n]{1,80}“"
    r"|“[^”\n]{1,80}”"
    r"|‘[^’\n]{1,80}’"
    r"|'[^'\n]{1,80}'"
    r"|<[^>\n]{1,80}>"
)
_ORG_NAME_PART = rf"(?:{_ORG_QUOTED})|{_ORG_NAME}"
_ORG_NAME_RE = re.compile(_ORG_NAME)
_ORG_QUOTED_RE = re.compile(_ORG_QUOTED)
_ORG_LEMMA_RATIO = 0.9
_MIN_ADDRESS_PART = 3
_ADDITIONAL_TRIM = "."
_INITIAL = r"[А-ЯЁ]\.\s*"
_INITIALS_SURNAME_RE = re.compile(rf"(?<!\w){_INITIAL}{_INITIAL}(?P<surname>[А-ЯЁ][а-яё]+)")
_SURNAME_INITIALS_RE = re.compile(rf"(?<!\w)(?P<surname>[А-ЯЁ][а-яё]+)\s+{_INITIAL}{_INITIAL}")
_NAME_PAIR_RE = re.compile(r"(?=(?P<first>[А-ЯЁ][а-яё]+)[ \t]+(?P<last>[А-ЯЁ][а-яё]+))")
_ADDRESS_MARKER = r"\bадрес\w*(?:\s+[\w-]+){0,4}\s*:"
_ADDRESS_LINE_RE = re.compile(rf"(?im){_ADDRESS_MARKER}\s*(?P<value>[^\n]+)")
_ADDRESS_SENTENCE_END_RE = re.compile(r"[.!?\n]+\s*")
# A line introduced by `адрес ...:` can run to the end of a DOCX paragraph.
# Stop at the next labelled field or at legal prose; otherwise the address
# would swallow SNILS/passport values and the rest of the clause.
_ADDRESS_STOP_RE = re.compile(
    r"\b(?:снилс|телефон|тел\.?|email|e-mail|инн|огрн|кпп|р/с|сч[её]т)\s*:"
    r"|\bпаспорт(?:ные\s+данные|\s+рф)?\b(?=\s*(?:[:№0-9]|(?:,\s*)?серия\b))"
    r"|\(\s*далее\b"
    r"|\bс\s+другой\s+стороны\b"
    r"|\bвместе\s+именуемые\b"
    r"|\bзаключили\s+настоящий\b",
    re.IGNORECASE,
)
_SNILS_RE = re.compile(r"(?<![0-9])(?:[0-9][ \t\u00a0\u202f-]?){10}[0-9](?![0-9])")
_PASSPORT_DIGIT_GAP = r"[ \t\u00a0\u202f-]?"
_PASSPORT_SPACE = r"[ \t\u00a0\u202f]*"
_PASSPORT_NUMBER_LABEL = (
    rf"{_PASSPORT_SPACE}(?:[,;:]{_PASSPORT_SPACE})?"
    rf"(?:номер{_PASSPORT_SPACE}(?::{_PASSPORT_SPACE})?(?:№{_PASSPORT_SPACE})?|№{_PASSPORT_SPACE})"
)
_PASSPORT_RE = re.compile(
    rf"(?<![0-9])(?:[0-9]{_PASSPORT_DIGIT_GAP}){{3}}[0-9]"
    rf"(?:{_PASSPORT_DIGIT_GAP}|{_PASSPORT_NUMBER_LABEL})"
    rf"(?:[0-9]{_PASSPORT_DIGIT_GAP}){{5}}[0-9](?![0-9])",
    re.IGNORECASE,
)
_PASSPORT_CONTEXT_RE = re.compile(r"паспорт|серия|номер|паспортные\s+данные", re.IGNORECASE)
_BANK_DETAILS_CONTEXT_RE = re.compile(
    r"(?i)(?:\b(?:БИК|КПП|ИНН)\b|\bр/с\b|\bк/с\b|"
    r"\bрасч[её]тный\s+сч[её]т\b|\bкорреспондентский\s+сч[её]т\b|\b(?:номер\s+)?карт(?:а|ы|у|е)\b)"
)
_BANK_DETAILS_PATTERNS: dict[str, re.Pattern[str]] = {
    "БИК": re.compile(r"(?i)\bБИК\s*[:№]?\s*(\d{9})(?!\d)"),
    "КПП": re.compile(r"(?i)\bКПП\s*[:№]?\s*(\d{9})(?!\d)"),
    "Счёт": re.compile(
        r"(?i)\b(?:р/с|к/с|расч[её]тный\s+сч[её]т|"
        r"корреспондентский\s+сч[её]т)\s*[:№]?\s*(\d(?:[ \u00a0-]?\d){19})(?![ \u00a0-]?\d)"
    ),
    "Карта": re.compile(r"(?i)\b(?:номер\s+)?карт(?:а|ы|у|е)\s*[:№]?\s*(\d(?:[ \u00a0-]?\d){12,18})(?![ \u00a0-]?\d)"),
    "ИНН": re.compile(r"(?i)\bИНН\s*[:№]?\s*(\d{10}|\d{12})(?!\d)"),
}


def passport_context_found(text: str, start: int, end: int) -> bool:
    """Return whether passport-related words occur within 60 characters of a candidate."""
    nearby = text[max(0, start - 60) : min(len(text), end + 60)]
    return _PASSPORT_CONTEXT_RE.search(nearby) is not None


def snils_checksum_is_valid(value: str) -> bool:
    """Check the FNS control number; validity does not prove issuance."""
    digits = re.sub(r"[^0-9]", "", value)
    if len(digits) != 11:
        return False
    total = sum(int(digit) * weight for digit, weight in zip(digits[:9], range(9, 0, -1), strict=True))
    if total < 100:
        expected = total
    elif total in (100, 101):
        expected = 0
    else:
        expected = total % 101
        if expected == 100:
            expected = 0
    return int(digits[9:]) == expected


@lru_cache(maxsize=1)
def _address_candidate_re() -> re.Pattern[str]:
    """
    Cheap structural markers worth sending to the expensive `AddrExtractor`.

    Anchored abbreviations (from `lexicons/addresses.yaml`), a postcode and
    the `адрес:` marker. Short tokens are never loose substrings, so «ш»
    inside «Строймонтаж» cannot make a whole sentence a candidate. Built
    lazily so importing this module never requires the config snapshot.
    """
    abbreviations = "|".join(re.escape(word) for word in sorted(_cfg().address_abbreviations, key=len, reverse=True))
    return re.compile(rf"(?i)(?:\b(?:{abbreviations})\s*\.|{_ADDRESS_MARKER}|\b\d{{6}}\b)")


def _address_candidate_ranges(text: str) -> Iterator[tuple[int, int]]:
    """
    Sentence-sized ranges that may contain an AddrExtractor match.

    `AddrExtractor` costs ~0.2 ms per character; on a 500 KB document that is
    ~100 s and ~10 GB peak RSS. Only sentences carrying an address marker are
    fed to it (the `адрес:` line path is handled separately and in full).
    Touching ranges are merged, so an address split across two markers stays
    one contiguous input. Text with NO marker causes no AddrExtractor call —
    the intended fast path for PII-free paragraphs (§9.2).
    """
    candidate_re = _address_candidate_re()
    abbreviations = {f"{word}." for word in _cfg().address_abbreviations}
    ranges: list[tuple[int, int]] = []
    start = 0
    for match in _ADDRESS_SENTENCE_END_RE.finditer(text):
        # Include the dot itself so «кв.» is recognised as an abbreviation,
        # not as a sentence end that would truncate the address.
        prefix = text[max(0, match.start() - 6) : match.start() + 1].lower().strip()
        # «г.», «ул.», «д.», «кв.» … are NOT sentence ends; splitting there
        # would feed AddrExtractor a collection of unrecognisable fragments.
        if any(prefix.endswith(abbr) for abbr in abbreviations):
            continue
        end = match.end()
        if candidate_re.search(text[start:end]):
            if ranges and start <= ranges[-1][1]:
                ranges[-1] = (ranges[-1][0], max(ranges[-1][1], end))
            else:
                ranges.append((start, end))
        start = end
    if start < len(text) and candidate_re.search(text[start:]):
        if ranges and start <= ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], len(text))
        else:
            ranges.append((start, len(text)))
    yield from ranges


def _cfg() -> MaskingConfig:
    return get_config()


def _normalize(value: str) -> str:
    """NFC + trim + collapse whitespace. `ё`/`е` are NOT equivalent."""
    return " ".join(unicodedata.normalize("NFC", value).split())


# --- span containers ---------------------------------------------------------


@dataclass(frozen=True)
class Entity:
    """A detected span in the *original* text (offsets are absolute)."""

    label: str
    text: str
    start: int
    end: int
    score: float = 1.0
    checksum_valid: bool | None = None
    context_found: bool | None = None
    detail_kind: str | None = None
    dictionary_match: bool = False
    mask_ranges: tuple[tuple[int, int], ...] = ()
    money_reason: str | None = None
    money_role: str | None = None
    money_status: str | None = None
    money_canonical: str | None = None
    money_currency: str | None = None
    money_warning: str | None = None


class Span(Protocol):
    """Structural view of a `natasha` match."""

    start: int
    stop: int


def _merge_spans(entities: Iterable[Entity]) -> list[Entity]:
    """Non-overlapping, sorted spans: earliest/longest/highest-score wins."""
    ordered = sorted(
        enumerate(entities),
        key=lambda item: (item[1].start, -(item[1].end - item[1].start), -item[1].score, item[0]),
    )
    result: list[Entity] = []
    kept_end = -1
    for _index, entity in ordered:
        if entity.start < kept_end:
            continue
        result.append(entity)
        kept_end = max(kept_end, entity.end)
    return sorted(result, key=lambda entity: entity.start)


def _lemmatize(morph: MorphVocab, word: str) -> str:
    parses = morph(word)
    return parses[0].normal_form if parses else word.lower().replace("ё", "е")


def _lemma_close(morph: MorphVocab, token: str, lemma: str) -> bool:
    normalized = _lemmatize(morph, token)
    if normalized == lemma:
        return True
    return difflib.SequenceMatcher(None, normalized, lemma).ratio() >= _ORG_LEMMA_RATIO


def _form_lengths() -> tuple[int, ...]:
    return tuple(sorted({len(form) for form in _cfg().org_legal_phrases}))


def _legal_lexicon() -> frozenset[str]:
    return frozenset(lemma for form in _cfg().org_legal_phrases for lemma in form if len(lemma) >= 4)


@lru_cache(maxsize=256)
def _suspicious_positions(text: str) -> tuple[int, ...]:
    """Cheap trigram pre-filter before the costly lemmatiser (bounded cache)."""
    lexicon = _legal_lexicon()
    prefixes = {word[:3] for word in lexicon}
    return tuple(
        match.start()
        for match in re.finditer(r"[А-Яа-яЁёA-Za-z][А-Яа-яЁёA-Za-z\-]*", text)
        if match.group(0).lower()[:3] in prefixes
    )


def _match_full_form(morph: MorphVocab, text: str, start: int) -> tuple[int, int] | None:
    phrases = _cfg().org_legal_phrases
    for length in _form_lengths():
        cursor = start
        position = -1
        for index in range(length):
            word = _WORD_RE.match(text, cursor)
            if word is None:
                break
            if index == 0:
                position = word.start()
            cursor = word.end()
            if index < length - 1:
                gap = _ORG_GAP_RE.match(text, cursor)
                if gap is None:
                    break
                cursor = gap.end()
        else:
            tokens = _WORD_RE.findall(text, position, cursor)
            for form in (form for form in phrases if len(form) == length):
                if all(_lemma_close(morph, token, lemma) for token, lemma in zip(tokens, form, strict=False)):
                    return position, cursor
    return None


def _org_name_span(text: str, end: int) -> int:
    cfg = _cfg()
    cursor = end
    while cursor < len(text) and text[cursor] in cfg.org_separators:
        cursor += 1
    tail = text[cursor:]
    quoted = _ORG_QUOTED_RE.match(tail)
    if quoted is not None:
        return cursor + quoted.end()
    name = _ORG_NAME_RE.match(tail)
    if name is not None:
        return cursor + name.end()
    return end


def _address_value_end(
    text: str,
    start: int,
    end: int,
    *,
    organization_pattern: re.Pattern[str] | None = None,
) -> int:
    result = end
    abbreviations = _cfg().address_abbreviations
    trim = _cfg().address_trim_chars + _ADDITIONAL_TRIM
    for match in re.finditer(r"([^\s.]*)\.\s+(?=[А-ЯЁA-Z])", text[start:end]):
        word = match.group(1).lower()
        if word not in abbreviations:
            result = start + match.start() + len(match.group(1))
            break
    if organization_pattern is not None:
        organization_match = organization_pattern.search(text, start, result)
        if organization_match is not None:
            result = organization_match.start()
    stop_match = _ADDRESS_STOP_RE.search(text, start, result)
    if stop_match is not None:
        result = stop_match.start()
    while result > start and text[result - 1] in trim:
        result -= 1
    return result


def _trim_url(text: str, start: int, end: int) -> tuple[int, int]:
    trim = _cfg().url_trim_chars
    while end > start and text[end - 1] in trim:
        end -= 1
    return start, end


def _is_name_token(morph: MorphVocab, token: str) -> bool:
    if not token or not token[0].isupper():
        return False
    return any(marker in str(parse.tag) for parse in morph(token) for marker in ("Name", "Surn", "Patr"))


def _surname_accepted(morph: MorphVocab, token: str) -> bool:
    if _is_name_token(morph, token):
        return True
    if not re.fullmatch(r"[А-ЯЁ][а-яё]+", token):
        return False
    if _lemmatize(morph, token).lower() in _cfg().person_roles:
        return False
    tags = [str(parse.tag) for parse in morph(token)]
    if any("Geox" in tag for tag in tags):
        return False
    if all(tag.startswith(("INTJ", "VERB", "PREP", "ADJF,Qual")) for tag in tags):
        return False
    return not all("inan" in tag and "anim" not in tag for tag in tags)


# --- exceptions (always_mask / never_mask) -----------------------------------


def _exception_regex(values: tuple[ExceptionValue, ...]) -> re.Pattern[str] | None:
    """Word-boundary-safe literal matcher; never a substring match by default."""
    if not values:
        return None
    parts: list[str] = []
    for value in values:
        literals = (value.value, *value.variants)
        for literal in literals:
            parts.append(re.escape(_normalize(literal)))
    pattern = "|".join(sorted(set(parts), key=len, reverse=True))
    return re.compile(rf"(?<![\wА-Яа-яЁё])(?:{pattern})(?![\wА-Яа-яЁё])", re.IGNORECASE)


def _suppressed(entity: Entity, patterns: dict[str, re.Pattern[str] | None]) -> bool:
    """
    Suppress only when the configured value covers the whole detected span.

    `never_mask` entries never suppress a larger unrelated span merely because
    they overlap one token.
    """
    pattern = patterns.get(entity.label)
    if pattern is None:
        return False
    normalized = _normalize(entity.text)
    return any(match.group(0).casefold() == normalized.casefold() for match in pattern.finditer(normalized))


#: Conservative cheap preconditions (Phase 7 §9.2). A detector is skipped only
#: when its input cannot possibly contain a matching pattern. `always_mask`
#: values bypass this entirely (they run over the full text afterwards), and
#: `never_mask` suppression is unaffected. Keep these WEAK: a false "skip"
#: would silently lose PII, a false "run" only costs time.
_DETECTOR_PRECONDITIONS: dict[str, Callable[[str], bool]] = {
    "email": lambda text: "@" in text,
    "link": lambda text: "://" in text,
    "bank_details": lambda text: (
        any(char.isdigit() for char in text) and _BANK_DETAILS_CONTEXT_RE.search(text) is not None
    ),
    "phone": lambda text: any(char.isdigit() for char in text),
    "snils": lambda text: _SNILS_RE.search(text) is not None,
    "passport_ru": lambda text: _PASSPORT_RE.search(text) is not None,
    "person": lambda text: any(char.isupper() for char in text),
    "address": lambda text: any(char.isdigit() for char in text) or "адрес" in text.lower(),
    "organization": lambda text: any(char.isupper() for char in text),
}


def _cheap_prefilter(text: str) -> frozenset[str]:
    """Detector ids whose cheap precondition passes for this short text."""
    return frozenset(detector_id for detector_id, allows in _DETECTOR_PRECONDITIONS.items() if allows(text))


class RuleBasedMasker:
    """
    Deterministic Russian PII masker built from one immutable config snapshot.

    Construct once per process (natasha's MorphVocab is expensive). `labels`
    selects a label subset for tests; production uses the full catalogue.
    """

    def __init__(self, labels: Iterable[str] | None = None) -> None:
        cfg = _cfg()
        self.config = cfg
        all_labels = cfg.label_ids()
        if labels is None:
            self.labels = all_labels
        else:
            wanted = tuple(label.strip() for label in labels if label.strip())
            unknown = [label for label in wanted if label not in all_labels]
            if unknown:
                msg = f"Неизвестный тип сущности: «{unknown[0]}». Допустимые значения: {', '.join(all_labels)}."
                raise ValueError(msg)
            if len(set(wanted)) != len(wanted):
                msg = f"Тип сущности указан больше одного раза: {', '.join(wanted)}."
                raise ValueError(msg)
            self.labels = wanted or all_labels
        self._morph = MorphVocab()
        self._names = NamesExtractor(self._morph)
        self._addresses = AddrExtractor(self._morph)
        # Compiled from validated literal data at startup.
        abbrev = "|".join(re.escape(item) for item in cfg.org_abbreviations)
        self._org_abbrev_re = re.compile(rf"(?i:\b(?:{abbrev})\b)\.?[\s,;\-–—]*(?:{_ORG_NAME_PART})")
        lead = "|".join(re.escape(item) for item in cfg.org_lead_words)
        self._org_lead_re = re.compile(rf"\b(?:{lead})\s+(?:{_ORG_QUOTED}|{_ORG_NAME})")
        self._always_patterns = {label: _exception_regex(values) for label, values in cfg.always_mask.items()}
        self._never_patterns = {label: _exception_regex(values) for label, values in cfg.never_mask.items()}

    @classmethod
    def for_labels(cls, labels: Iterable[str]) -> RuleBasedMasker:
        """Build a masker narrowed to a label subset (for tests)."""
        return cls(labels)

    # -- span providers -------------------------------------------------------

    def _find_emails(self, text: str) -> Iterator[Entity]:
        if EMAIL not in self.labels:
            return
        for match in _EMAIL_RE.finditer(text):
            yield Entity(EMAIL, match.group(0), match.start(), match.end())

    def _find_links(self, text: str) -> Iterator[Entity]:
        if LINK not in self.labels:
            return
        for match in _URL_RE.finditer(text):
            start, end = _trim_url(text, match.start(), match.end())
            if end > start:
                yield Entity(LINK, text[start:end], start, end)

    def _find_phones(self, text: str) -> Iterator[Entity]:
        if PHONE not in self.labels:
            return
        for match in phonenumbers.PhoneNumberMatcher(text, "RU"):
            yield Entity(PHONE, match.raw_string, match.start, match.end)

    def _find_bank_details(self, text: str) -> Iterator[Entity]:
        if BANK_DETAILS not in self.labels:
            return
        for detail_kind, pattern in _BANK_DETAILS_PATTERNS.items():
            for match in pattern.finditer(text):
                start, end = match.span(1)
                yield Entity(
                    BANK_DETAILS,
                    match.group(1),
                    start,
                    end,
                    detail_kind=detail_kind,
                )

    def _find_snils(self, text: str) -> Iterator[Entity]:
        if SNILS not in self.labels:
            return
        for match in _SNILS_RE.finditer(text):
            value = match.group(0)
            yield Entity(SNILS, value, match.start(), match.end(), checksum_valid=snils_checksum_is_valid(value))

    def _find_passports_ru(self, text: str) -> Iterator[Entity]:
        if PASSPORT_RU not in self.labels:
            return
        for match in _PASSPORT_RE.finditer(text):
            value = match.group(0)
            yield Entity(
                PASSPORT_RU,
                value,
                match.start(),
                match.end(),
                context_found=passport_context_found(text, match.start(), match.end()),
            )

    def _find_persons(self, text: str) -> Iterator[Entity]:
        if PERSON not in self.labels:
            return
        morph = self._morph
        for match in self._names(text):
            fact = match.fact
            if not fact.first or not _is_name_token(morph, fact.first):
                continue
            if fact.middle and fact.last:
                if not _is_name_token(morph, fact.middle):
                    continue
                if not _surname_accepted(morph, fact.last):
                    continue
                yield Entity(PERSON, text[match.start : match.stop], match.start, match.stop)
                continue
            if not (fact.last or fact.middle):
                continue
            other = fact.last or fact.middle
            if not _surname_accepted(morph, other):
                continue
            yield Entity(PERSON, text[match.start : match.stop], match.start, match.stop)
        for pattern in (_INITIALS_SURNAME_RE, _SURNAME_INITIALS_RE):
            for match in pattern.finditer(text):
                span = text[match.start() : match.end()].rstrip()
                end = match.start() + len(span)
                if not _surname_accepted(morph, match.group("surname")):
                    continue
                yield Entity(PERSON, text[match.start() : end], match.start(), end)
        for match in _NAME_PAIR_RE.finditer(text):
            first, last = match.group("first"), match.group("last")
            if not _is_name_token(morph, first) or not _is_name_token(morph, last):
                continue
            end = match.start("last") + len(last)
            yield Entity(PERSON, text[match.start() : end], match.start(), end)

    def _find_addresses(self, text: str) -> Iterator[Entity]:
        if ADDRESS not in self.labels:
            return
        for start, end in _address_candidate_ranges(text):
            fragment = text[start:end]
            for entity in _merge_address_parts(self._addresses(fragment), fragment):
                absolute_start, absolute_end = entity.start + start, entity.end + start
                address_end = _address_value_end(
                    text,
                    absolute_start,
                    absolute_end,
                    organization_pattern=self._org_abbrev_re,
                )
                if address_end < absolute_end:
                    address_text = text[absolute_start:address_end]
                    if _looks_like_address(address_text):
                        yield Entity(ADDRESS, address_text, absolute_start, address_end)
                    continue
                yield replace(entity, start=absolute_start, end=absolute_end)
        for match in _ADDRESS_LINE_RE.finditer(text):
            start, end = match.start("value"), match.end("value")
            end = _address_value_end(text, start, end, organization_pattern=self._org_abbrev_re)
            if end > start and _looks_like_address(text[start:end]):
                yield Entity(ADDRESS, text[start:end], start, end)

    def _find_organizations(self, text: str) -> Iterator[Entity]:
        if ORGANIZATION not in self.labels:
            return
        for regex in (self._org_abbrev_re, self._org_lead_re):
            for match in regex.finditer(text):
                yield Entity(ORGANIZATION, match.group(0), match.start(), match.end())
        yield from self._find_full_forms(text)

    def _find_amounts(self, text: str, *, table_header: str = "", table_context: str = "") -> Iterator[Entity]:
        """Find conservative review-only money candidates with precise replacement slices."""
        if AMOUNT not in self.labels:
            return
        for candidate in detect_money(text, table_header=table_header, table_context=table_context):
            value = text[candidate.start : candidate.end]
            yield Entity(
                AMOUNT,
                value,
                candidate.start,
                candidate.end,
                mask_ranges=candidate.mask_ranges,
                money_reason=candidate.reason,
                money_role=candidate.role,
                money_status=candidate.status,
                money_canonical=candidate.canonical,
                money_currency=candidate.currency,
                money_warning=candidate.warning,
            )

    def _find_full_forms(self, text: str) -> Iterator[Entity]:
        morph = self._morph
        for start in _suspicious_positions(text):
            matched = _match_full_form(morph, text, start)
            if matched is None:
                continue
            span_start, span_end = matched
            span_end = _org_name_span(text, span_end)
            yield Entity(ORGANIZATION, text[span_start:span_end], span_start, span_end)

    def _find_always_masked(self, text: str) -> Iterator[Entity]:
        """Force-mask configured literal values that no detector matched."""
        for label, pattern in self._always_patterns.items():
            if label not in self.labels or pattern is None:
                continue
            for match in pattern.finditer(text):
                yield Entity(label, match.group(0), match.start(), match.end())

    def _mark_dictionary_matches(self, entities: list[Entity]) -> list[Entity]:
        """Tag spans containing a configured always-mask literal of the same type."""
        marked: list[Entity] = []
        for entity in entities:
            pattern = self._always_patterns.get(entity.label)
            has_dictionary_match = pattern is not None and pattern.search(entity.text) is not None
            marked.append(
                replace(entity, dictionary_match=True)
                if has_dictionary_match and not entity.dictionary_match
                else entity
            )
        return marked

    # -- public API -----------------------------------------------------------

    def _detect_window(self, text: str, allowed: frozenset[str] | None = None) -> list[Entity]:
        """Run the detector registry once over one window (local offsets)."""
        raw: list[Entity] = []
        for detector_id in DETECTOR_ORDER:
            if allowed is not None and detector_id not in allowed:
                continue
            raw.extend(DETECTORS[detector_id].run(self, text))
        return raw

    def _detect_long(
        self,
        text: str,
        checkpoint: Callable[[], None] | None,
    ) -> list[Entity]:
        """
        Windowed detection for large text (Phase 7 §9.1).

        `AddrExtractor` is superlinear on a whole document, so each window is
        bounded; spans are re-based to absolute offsets and exact boundary
        duplicates are dropped before the shared overlap merge. Cancellation
        is checked between windows (worker cooperative checkpoints).
        """
        settings = get_settings()
        raw: list[Entity] = []
        for offset, window in iter_windows(
            text,
            min_chars=settings.detection_min_chars,
            chunk_chars=settings.detection_chunk_chars,
            overlap_chars=settings.detection_overlap_chars,
        ):
            if checkpoint is not None:
                checkpoint()
            for entity in self._detect_window(window):
                raw.append(replace(entity, start=entity.start + offset, end=entity.end + offset))
        unique = dedupe_boundary_spans(raw, lambda e: (e.label, e.start, e.end, e.text))
        return _merge_spans(unique)

    def detect(
        self,
        text: str,
        *,
        checkpoint: Callable[[], None] | None = None,
        prefilter: bool = False,
        include_amounts: bool = False,
        amount_context: str = "",
        amount_table_context: str = "",
    ) -> list[Entity]:
        """
        Non-overlapping entities, with never_mask suppression and force-mask.

        For text at/below `DETECTION_MIN_CHARS` this is the original single-pass
        path; `prefilter=True` (OOXML per-paragraph calls) additionally skips
        detectors whose input cannot possibly match. Larger text uses bounded
        overlapping windows. `checkpoint` is invoked between windows (§9.1).
        """
        if len(text) > get_settings().detection_min_chars:
            merged = self._detect_long(text, checkpoint)
        else:
            allowed = _cheap_prefilter(text) if prefilter else None
            merged = _merge_spans(self._detect_window(text, allowed))
        kept = [entity for entity in merged if not _suppressed(entity, self._never_patterns)]
        # always_mask runs over the FULL text, never a window / prefiltered
        # subset: a configured value must never be suppressed by this shortcut.
        optional = (
            [
                entity
                for entity in self._find_amounts(text, table_header=amount_context, table_context=amount_table_context)
                if not _suppressed(entity, self._never_patterns)
            ]
            if include_amounts
            else []
        )
        return self._mark_dictionary_matches(_merge_spans([*kept, *self._find_always_masked(text), *optional]))

    def detect_field(self, text: str, label: str, *, value_start: int = 0) -> list[Entity] | None:
        """Use the declared type for a full name or a whole identifier field."""
        raw_value = text[value_start:]
        value = raw_value.strip()
        if not value or label not in self.labels:
            return None
        if label == PERSON:
            if not any(character.isalpha() for character in value):
                return None
            match = Entity(PERSON, value, 0, len(value))
        else:
            if len(value) > 64:
                return None
            # The INN provider expects a signature. Use it only for matching.
            prefix = "ИНН: " if label == BANK_DETAILS else ""
            match = next(
                (
                    candidate
                    for candidate in DETECTORS[label].run(self, prefix + value)
                    if candidate.start == len(prefix) and candidate.end == len(prefix) + len(value)
                ),
                None,
            )
            if match is None:
                return None
        start = value_start + len(raw_value) - len(raw_value.lstrip())
        entity = replace(match, start=start, end=start + len(value))
        kept = [] if _suppressed(entity, self._never_patterns) else [entity]
        return self._mark_dictionary_matches(_merge_spans([*kept, *self._find_always_masked(text)]))

    def mask(self, text: str, entities: list[Entity] | None = None) -> str:
        if entities is None:
            entities = self.detect(text)
        masked = text
        for entity in sorted(entities, key=lambda item: item.start, reverse=True):
            masked = masked[: entity.start] + f"[{entity.label.upper()}]" + masked[entity.end :]
        return masked


def _merge_address_parts(parts: Iterable[Span], text: str) -> Iterator[Entity]:
    matches = sorted(parts, key=lambda part: part.start)
    for start, stop in _group_address_ranges(matches):
        trimmed_start, trimmed_stop = _trim_span(text, start, stop)
        if trimmed_stop - trimmed_start < _MIN_ADDRESS_PART:
            continue
        raw = text[trimmed_start:trimmed_stop]
        if not _looks_like_address(raw):
            continue
        yield Entity(ADDRESS, raw, trimmed_start, trimmed_stop)


def _group_address_ranges(matches: list[Span]) -> Iterator[tuple[int, int]]:
    current_start: int | None = None
    current_stop = -1
    for match in matches:
        start, stop = int(match.start), int(match.stop)
        if current_start is None:
            current_start, current_stop = start, stop
            continue
        if 0 <= start - current_stop <= 3:
            current_stop = stop
        else:
            yield current_start, current_stop
            current_start, current_stop = start, stop
    if current_start is not None:
        yield current_start, current_stop


def _trim_span(text: str, start: int, end: int) -> tuple[int, int]:
    trim = _cfg().address_trim_chars
    while start < end and text[start] in trim:
        start += 1
    while end > start and text[end - 1] in trim:
        end -= 1
    return start, end


def _looks_like_address(raw: str) -> bool:
    if not _WORD_CHAR.search(raw):
        return False
    if any(marker in raw.lower() for marker in _cfg().address_keywords):
        return True
    has_letters = any(char.isalpha() for char in raw)
    has_digits = any(char.isdigit() for char in raw)
    return has_letters and has_digits


_THREAD_LOCAL = threading.local()


def _new_masker() -> RuleBasedMasker:
    masker = RuleBasedMasker()
    _THREAD_LOCAL.masker = masker
    return masker


def get_masker() -> RuleBasedMasker:
    """
    One masker **per thread** (Phase 7 §9.2).

    `natasha`'s `NamesExtractor`/`AddrExtractor` (yargy) keep mutable parser
    state and are not proven thread-safe, while the sync CPU pool and the
    worker run detection concurrently. A process-wide `@cache` instance was a
    latent race. `threading.local()` gives each worker thread its own
    `MorphVocab` — the memory tradeoff is explicit: ~110 MB per instance, so
    keep `JOBS_CONCURRENCY` conservative (default 2 → 3 instances).
    """
    masker = getattr(_THREAD_LOCAL, "masker", None)
    return masker if masker is not None else _new_masker()


def reset_masker() -> None:
    """Drop this thread's cached masker (tests / config reload)."""
    if hasattr(_THREAD_LOCAL, "masker"):
        del _THREAD_LOCAL.masker
