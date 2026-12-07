"""Tests for the deterministic rule-based masker.

Covers the cases the old GLiNER pipeline handled poorly: CAPSLOCK, inflected
names, several phone formats, email subdomains and organisation prefixes. The
pipeline is deterministic, so these are exact expectations rather than
tolerance-based assertions.
"""

from itertools import pairwise

import pytest

from src.masking.config import get_config
from src.masking.rule_based import (
    DETECTOR_ORDER,
    Entity,
    RuleBasedMasker,
    _merge_spans,
    snils_checksum_is_valid,
)


def _masker() -> RuleBasedMasker:
    return RuleBasedMasker()


def _labels(text: str) -> list[str]:
    return [entity.label for entity in _masker().detect(text)]


def test_masks_full_name_in_caps() -> None:
    masked = _masker().mask("ПЕТР СИДОРОВ позвонил вчера.")
    assert masked == "[PERSON] позвонил вчера."


def test_masks_names_in_inflected_cases() -> None:
    masked = _masker().mask("Письмо от Ивана Петрова для Петра Сидоровича.")
    assert masked == "Письмо от [PERSON] для [PERSON]."


def test_does_not_mask_lone_words_or_prepositions() -> None:
    # `NamesExtractor` alone fires on bare surnames/prepositions; the masker
    # requires a given name plus a surname/patronymic.
    text = "Текст без персональных данных вообще."
    assert _masker().detect(text) == []


def test_masks_full_fio_with_out_of_vocabulary_surname() -> None:
    # natasha has no `Surn` grammeme for these surnames (they parse as ordinary
    # nouns / possessive adjectives), but a verified given name is enough
    # evidence alongside a surname-shaped word — with or without a patronymic.
    for text in (
        "Поповцев Алексей Владимирович",
        "Старухин Всеволод Анатольевич",
        "Алексей Владимирович Поповцев",
        "Старухин Александр",
        "Александр Старухин",
        "Поповцев Алексей",
    ):
        assert _masker().mask(text) == "[PERSON]", text


def test_masks_initials_with_surname_including_after_a_role() -> None:
    # natasha glues a role word onto the initials and drops the real surname,
    # so the FIO core is recovered from the original text.
    cases = {
        "Т.Ф. Гилязов": "[PERSON]",
        "Гилязов Т. Ф.": "[PERSON]",
        "Секретарь Т.Ф. Гилязов": "Секретарь [PERSON]",
        "Секретарь Т. Ф. Гилязов": "Секретарь [PERSON]",
        "Секретарь Иван Петров": "Секретарь [PERSON]",
    }
    for text, expected in cases.items():
        assert _masker().mask(text) == expected, text


def test_fio_recovery_does_not_create_false_positives() -> None:
    # The initials/pair fallback must not swallow role words, common nouns,
    # address abbreviations or a bare city name.
    for text in (
        "из Сторон",
        "Оператор ЭДО",
        "Г. Москва",
        "Директор ООО Ромашка",
        "Привет Иван",
        "Здравствуйте Иван",
        "Уважаемый Иван",
        "Дорогой Иван",
        "Новый Иван",
        "Письмо Ивану",
        "Отчёт Иванов",
        "Приказ Иван",
        "Договор Иван",
        "Работа Алексей",
        "Россия Иван",
        "Город Москва",
    ):
        assert all(entity.label != "person" for entity in _masker().detect(text)), text
    # A trailing role word must not be swallowed into the person span.
    assert _masker().mask("Секретарь Т.Ф. Гилязов: секретарь") == "Секретарь [PERSON]: секретарь"


def test_masks_phone_with_country_code() -> None:
    masked = _masker().mask("Тел +7 900 123-45-67, звоните.")
    assert masked == "Тел [PHONE], звоните."


def test_masks_phone_with_eight_and_parentheses() -> None:
    masked = _masker().mask("Тел 8 (495) 123-45-67, звоните.")
    assert masked == "Тел [PHONE], звоните."


def test_masks_email_including_subdomains() -> None:
    masked = _masker().mask("Пишите на a.b+c@sub.mail.corp.ru или test@example.org.")
    assert masked == "Пишите на [EMAIL] или [EMAIL]."


def test_currency_amount_detection_is_opt_in() -> None:
    masker = _masker()
    text = "Итого 150 000 руб. и предоплата $2,500."
    assert all(entity.label != "amount" for entity in masker.detect(text))
    amounts = [entity.text for entity in masker.detect(text, include_amounts=True) if entity.label == "amount"]
    assert amounts == ["150 000 руб.", "$2,500"]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Итого: 150 000 руб.", "150 000 руб."),
        ("К оплате USD 1,234.50", "USD 1,234.50"),
        ("Сумма: 1.250,00 ₽", "1.250,00 ₽"),
        ("Сумма: один миллион двести тысяч рублей", "один миллион двести тысяч рублей"),
        ("Сумма: две тысячи рублей пятьдесят копеек", "две тысячи рублей пятьдесят копеек"),
    ],
)
def test_money_detector_supports_numeric_and_spelled_russian_sums(text: str, expected: str) -> None:
    entities = [entity for entity in _masker().detect(text, include_amounts=True) if entity.label == "amount"]
    assert [entity.text for entity in entities] == [expected]


@pytest.mark.parametrize(
    "text",
    [
        "НДС 20%",
        "Площадь 304,5 м²",
        "Количество: 1 200 шт.",
        "ИНН 7707083893",
        "Номер договора 2026",
    ],
)
def test_money_detector_skips_rates_units_and_identifiers(text: str) -> None:
    assert not [entity for entity in _masker().detect(text, include_amounts=True) if entity.label == "amount"]


def test_money_detector_pairs_matching_number_and_words_and_warns_on_mismatch() -> None:
    masker = _masker()
    match = "1 250 руб. (одна тысяча двести пятьдесят рублей)"
    entities = [entity for entity in masker.detect(match, include_amounts=True) if entity.label == "amount"]
    assert len(entities) == 1
    assert entities[0].text == match
    assert len(entities[0].mask_ranges) == 2
    mismatch = "1 250 руб. (одна тысяча рублей)"
    candidates = [entity for entity in masker.detect(mismatch, include_amounts=True) if entity.label == "amount"]
    assert len(candidates) == 2
    assert all(entity.money_warning for entity in candidates)


def test_money_detector_identifies_vat_amounts_and_formula_reconstruction_warning() -> None:
    text = "Сумма без НДС 1 000 руб.; НДС сверху 20% — 200 руб."
    entities = [entity for entity in _masker().detect(text, include_amounts=True) if entity.label == "amount"]
    assert [entity.text for entity in entities] == ["1 000 руб.", "200 руб."]
    assert [entity.money_role for entity in entities] == ["base", "vat_amount"]
    assert all("НДС" in (entity.money_warning or "") for entity in entities)


def test_snils_detects_supported_spacing_and_reports_exact_offsets() -> None:
    text = "A 11223344595; 112-233-445 95; 112\u00a0233\u202f445\t95 Z"
    entities = [entity for entity in RuleBasedMasker.for_labels(["snils"]).detect(text, prefilter=True)]
    assert [entity.text for entity in entities] == ["11223344595", "112-233-445 95", "112\u00a0233\u202f445\t95"]
    assert [(entity.start, entity.end) for entity in entities] == [
        (2, 13),
        (15, 29),
        (31, 45),
    ]
    assert all(entity.checksum_valid is True for entity in entities)


def test_snils_invalid_checksum_is_still_masked_and_flagged() -> None:
    masker = RuleBasedMasker.for_labels(["snils"])
    value = "112-233-445 96"
    entities = masker.detect(f"СНИЛС: {value}")
    assert len(entities) == 1
    assert entities[0].checksum_valid is False
    assert masker.mask(f"СНИЛС: {value}", entities) == "СНИЛС: [SNILS]"
    assert snils_checksum_is_valid("11223344595") is True
    assert snils_checksum_is_valid("11223344596") is False
    assert snils_checksum_is_valid("112233445") is False


def test_snils_digit_boundaries_and_near_matches() -> None:
    text = "1122334459 112233445955"
    entities = RuleBasedMasker.for_labels(["snils"]).detect(text)
    assert entities == []


def test_passport_ru_detects_ten_digits_with_optional_separators() -> None:
    text = "Паспорт РФ: 45 12 345678; 4512345678; 45-12-345-678; 4 5 1 2 3 4 5 6 7 8"
    entities = RuleBasedMasker.for_labels(["passport_ru"]).detect(text, prefilter=True)
    assert [entity.text for entity in entities] == [
        "45 12 345678",
        "4512345678",
        "45-12-345-678",
        "4 5 1 2 3 4 5 6 7 8",
    ]
    assert all(entity.context_found is True for entity in entities)


@pytest.mark.parametrize(
    ("prefix", "value", "has_context"),
    [
        ("Паспорт РФ: ", "00-01 № 000001", True),
        ("СЕРИЯ: ", "00-01, НОМЕР: 000001", True),
        ("Паспорт РФ, серия № ", "00 01; номер №\u00a0000001", True),
        ("", "00-01№000001", False),
    ],
)
def test_passport_ru_detects_a_marker_between_series_and_number(prefix: str, value: str, has_context: bool) -> None:
    suffix = "; дата выдачи"
    text = prefix + value + suffix
    masker = _masker()
    entities = masker.detect(text, prefilter=True)
    assert [(entity.label, entity.text, entity.start, entity.end) for entity in entities] == [
        ("passport_ru", value, len(prefix), len(prefix) + len(value)),
    ]
    assert entities[0].context_found is has_context
    assert masker.mask(text, entities) == prefix + "[PASSPORT_RU]" + suffix


@pytest.mark.parametrize("value", ["00-01 № 00001", "00-01 № 0000001", "00001 номер 000001", "№ 000001"])
def test_passport_ru_requires_the_complete_marked_series_and_number(value: str) -> None:
    assert RuleBasedMasker.for_labels(["passport_ru"]).detect(value, prefilter=True) == []


@pytest.mark.parametrize("heading", ["Паспорт РФ:", "паспорт РФ, серия"])
def test_address_stops_before_a_separately_marked_passport(heading: str) -> None:
    text = f"Адрес: г. Москва, ул. Макетная, д. 1; {heading} 00-01 № 000001"
    entities = _masker().detect(text, prefilter=True)
    assert [(entity.label, entity.text) for entity in entities] == [
        ("address", "г. Москва, ул. Макетная, д. 1"),
        ("passport_ru", "00-01 № 000001"),
    ]


def test_passport_ru_masks_without_context_but_marks_possible_match() -> None:
    masker = RuleBasedMasker.for_labels(["passport_ru"])
    text = "Код: 4512-345678"
    entities = masker.detect(text)
    assert len(entities) == 1
    assert entities[0].context_found is False
    assert masker.mask(text, entities) == "Код: [PASSPORT_RU]"


def test_passport_ru_context_is_case_insensitive_and_limited_to_nearby_text() -> None:
    masker = RuleBasedMasker.for_labels(["passport_ru"])
    with_context = masker.detect("ПАСПОРТНЫЕ ДАННЫЕ: 45 12 345678")
    without_context = masker.detect(f"{'x' * 61}4512345678")
    assert with_context[0].context_found is True
    assert without_context[0].context_found is False


def test_recognized_phone_keeps_phone_label_when_it_also_matches_passport_shape() -> None:
    entities = RuleBasedMasker().detect("495 123 45 67")
    assert len(entities) == 1
    assert entities[0].label == "phone"


def test_masks_address() -> None:
    masked = _masker().mask("Адрес: г. Москва, ул. Ленина, д. 5, кв. 10.")
    assert "[ADDRESS]" in masked
    assert "Москва" not in masked


def test_masks_organisation_prefixes() -> None:
    masked = _masker().mask('ООО "Ромашка" и ПАО Сбербанк заключили договор.')
    assert masked.count("[ORGANIZATION]") == 2
    assert "Ромашка" not in masked
    assert "Сбербанк" not in masked


def test_organisation_abbreviation_does_not_consume_following_sentence() -> None:
    masker = RuleBasedMasker.for_labels(["organization"])
    text = "ПАО СБЕРБАНК после подписания Акта приема-передачи"
    entities = masker.detect(text)
    assert [(entity.text, entity.start, entity.end) for entity in entities] == [
        ("ПАО СБЕРБАНК", 0, len("ПАО СБЕРБАНК")),
    ]
    assert masker.mask(text, entities) == "[ORGANIZATION] после подписания Акта приема-передачи"


def test_organisation_full_names() -> None:
    # Spelled-out legal forms must be masked too, not only the abbreviations.
    single = [
        'Акционерное общество "Росхим"',
        "Акционерное общество «Росхим»",
        'Общество с ограниченной ответственностью "Ромашка"',
        "Публичное акционерное общество «Сбербанк»",
        "Индивидуальный предприниматель Иванов",
    ]
    for text in single:
        assert _masker().mask(text) == "[ORGANIZATION]", text


def test_organisation_full_names_in_any_case() -> None:
    # The form is declinable ("Акционерным обществом"), so matching is done on
    # lemmas rather than a hand-written case table. The brand must never leak.
    cases = [
        ('Я восхищаюсь акционерным обществом "Росхим"', "Росхим"),
        ('Письмо от акционерного общества "Росхим"', "Росхим"),
        ('Акционерному обществу "Росхим"', "Росхим"),
        ('Обществом с ограниченной ответственностью "Ромашка"', "Ромашка"),
        ('Общества с ограниченной ответственностью "Ромашка"', "Ромашка"),
        ('Публичным акционерным обществом "Сбербанк"', "Сбербанк"),
    ]
    for text, brand in cases:
        masked = _masker().mask(text)
        assert "[ORGANIZATION]" in masked, text
        assert brand not in masked, text


def test_organisation_full_names_with_typo() -> None:
    # A misspelt form still matches via lemma similarity, but an unrelated
    # adjective in the same position does not.
    assert _masker().mask('Я восхищаюсь акциноерным обществом "Росхим"') == "Я восхищаюсь [ORGANIZATION]"
    assert "Росхим" not in _masker().mask('Восхищаюсь красивым обществом "Росхим"')


def test_organisation_quoting_and_separator_variants() -> None:
    # Every common quote style plus punctuation between prefix and name must be
    # a single organisation span.
    single = [
        "АО «Росхим»",
        'АО "Росхим"',
        "АО “Росхим”",
        "АО „Росхим“",
        "АО 'Росхим'",
        "АО, «Росхим»",
        "АО - «Росхим»",
        "АО Росхим",
        "АОЗТ «Нудольское»",
    ]
    for text in single:
        masked = _masker().mask(text)
        assert masked == "[ORGANIZATION]", text
    # Adjacent organisations stay distinct (no accidental gluing).
    assert _masker().mask("АО «Росхим» и ООО «Ромашка»") == "[ORGANIZATION] и [ORGANIZATION]"


def test_ten_digit_passport_candidates_are_masked_with_or_without_context() -> None:
    # Natasha may also recognize these as address parts; passport detection
    # must preserve the passport type when its exact candidate wins.
    assert _masker().mask("Паспорт РФ №6402 270023") == "Паспорт РФ №[PASSPORT_RU]"
    assert _masker().mask("Паспорт РФ № 6402 270023") == "Паспорт РФ № [PASSPORT_RU]"
    assert _masker().mask("код 6402 270023") == "код [PASSPORT_RU]"


def test_address_still_masks_letters_with_digits() -> None:
    masked = _masker().mask("Адрес: г. Москва, ул. Ленина, д. 5, кв. 10.")
    assert "[ADDRESS]" in masked
    assert "Москва" not in masked


def test_full_address_line_is_masked_whole() -> None:
    # natasha drops parts of a long, comma-separated address; a line introduced
    # by "адрес:" must be masked in full.
    address = (
        "121151, г. Москва, вн. тер. г. муниципальный округ Дрогомилово, "
        "наб. Тараса Шевченко, д. 23А, этаж 12, помещ. I, ком. 77"
    )
    masked = _masker().mask(f"Юр. адрес: {address}.")
    assert masked == "Юр. адрес: [ADDRESS]."
    assert "Дрогомилово" not in masked
    assert "23А" not in masked


def test_address_line_stops_at_the_sentence_end() -> None:
    # Trailing prose after the address must not be swallowed by the mask.
    masked = _masker().mask("Адрес: г. Москва, ул. Ленина, д. 5. Пишите Ивану Петрову.")
    assert "[ADDRESS]" in masked
    assert "Пишите" in masked
    assert "Москва" not in masked


def test_address_line_keeps_the_whole_value_before_the_boundary() -> None:
    # A trailing room number must stay inside the mask (no stray digit leaks).
    masked = _masker().mask("Адрес: г. Москва, ул. Ленина, д. 5, ком. 77. Пишите нам.")
    assert masked == "Адрес: [ADDRESS]. Пишите нам."


def test_registration_address_with_house_and_flat_is_one_complete_entity() -> None:
    value = "г. Москва, ул. Саратовская 12/2, д. 12/2, кв. 105"
    text = f"адрес регистрации: {value}"
    addresses = [entity for entity in _masker().detect(text, prefilter=True) if entity.label == "address"]
    assert len(addresses) == 1
    assert addresses[0].text == value
    assert text[addresses[0].start : addresses[0].end] == value
    assert _masker().mask(text) == "адрес регистрации: [ADDRESS]"


def test_address_line_stops_before_snils_and_legal_prose() -> None:
    # An `адрес регистрации:` line runs to the end of the DOCX paragraph; the
    # following SNILS and contract wording must stay outside the address span.
    value = "г. Москва, ул. Саратовская 122/2, д. 12/2, кв. 105"
    snils = "186-483-031 97"
    text = (
        f"адрес регистрации: {value}, СНИЛС: {snils} (далее - Покупатель), "
        "с другой стороны, вместе именуемые Стороны, заключили настоящий договор"
    )
    entities = _masker().detect(text, prefilter=True)
    addresses = [entity for entity in entities if entity.label == "address"]
    assert len(addresses) == 1
    assert addresses[0].text == value
    assert snils in [entity.text for entity in entities if entity.label == "snils"]
    masked = _masker().mask(text, entities)
    assert masked == (
        "адрес регистрации: [ADDRESS], СНИЛС: [SNILS] (далее - Покупатель), "
        "с другой стороны, вместе именуемые Стороны, заключили настоящий договор"
    )


def test_address_stops_before_a_following_organization_and_cadastral_details() -> None:
    text = (
        "расположенный по адресу: Московская обл, р-н Клинский, АОЗТ «Нудольское», "
        "кадастровый номер: 50:03:0000000:343, категория: земли сельскохозяйственного назначения"
    )
    entities = _masker().detect(text)
    spans = [(entity.label, text[entity.start : entity.end]) for entity in entities]
    assert spans == [
        ("address", "Московская обл, р-н Клинский"),
        ("organization", "АОЗТ «Нудольское»"),
    ]
    masked = _masker().mask(text, entities)
    assert masked == (
        "расположенный по адресу: [ADDRESS], [ORGANIZATION], "
        "кадастровый номер: 50:03:0000000:343, категория: земли сельскохозяйственного назначения"
    )


def test_masks_links() -> None:
    masked = _masker().mask("Сайт: https://example.com/path?q=1 и http://test.ru.")
    assert masked == "Сайт: [LINK] и [LINK]."


def test_does_not_mask_common_phrases_as_persons() -> None:
    # `NamesExtractor` labels any two adjacent words; these are not names.
    for text in ["у каждой из Сторон", "Оператор ЭДО", "Сторон света"]:
        assert _masker().mask(text) == text


def test_masks_combined_pii_in_one_pass() -> None:
    text = "Иван Петров, тел +7 900 123-45-67, почта ivan.petrov@mail.ru"
    masked = _masker().mask(text)
    assert masked == "[PERSON], тел [PHONE], почта [EMAIL]"


def test_entities_are_non_overlapping_and_sorted() -> None:
    entities = _masker().detect("Иван Петров, ivan.petrov@mail.ru, +7 900 123-45-67")
    spans = sorted((entity.start, entity.end) for entity in entities)
    for (_, first_end), (second_start, _) in pairwise(spans):
        assert first_end <= second_start


def test_marker_is_upper_cased_label() -> None:
    entities = _masker().detect("Иван Петров")
    assert entities
    assert entities[0].label == "person"
    assert _masker().mask("Иван Петров") == "[PERSON]"


def test_labels_override_limits_detection() -> None:
    only_email = RuleBasedMasker.for_labels(["email"])
    text = "Иван Петров, ivan@mail.ru"
    labels = [entity.label for entity in only_email.detect(text)]
    assert labels == ["email"]


def test_unknown_label_is_rejected() -> None:
    with pytest.raises(ValueError, match="banana"):
        RuleBasedMasker.for_labels(["person", "banana"])


def test_duplicate_labels_are_rejected() -> None:
    with pytest.raises(ValueError, match="больше одного раза"):
        RuleBasedMasker.for_labels(["person", "phone", "person"])


def test_default_labels_come_from_the_canonical_catalogue() -> None:
    assert RuleBasedMasker().labels == get_config().label_ids()
    assert DETECTOR_ORDER == (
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


def test_bank_details_require_signature_and_report_subtype() -> None:
    text = "БИК 123456789; КПП: 987654321; р/с 12345678901234567890; номер карты: 1234 5678 9012 3456; ИНН 1234567890"
    entities = RuleBasedMasker.for_labels(["bank_details"]).detect(text, prefilter=True)

    assert [(entity.detail_kind, entity.text) for entity in entities] == [
        ("БИК", "123456789"),
        ("КПП", "987654321"),
        ("Счёт", "12345678901234567890"),
        ("Карта", "1234 5678 9012 3456"),
        ("ИНН", "1234567890"),
    ]
    assert all(text[entity.start : entity.end] == entity.text for entity in entities)


def test_bank_details_ignore_unlabelled_numbers_and_bad_lengths() -> None:
    text = "123456789 12345678901234567890 1234567890123456 1234567890 БИК 12345678 ИНН 123456789"
    assert RuleBasedMasker.for_labels(["bank_details"]).detect(text, prefilter=True) == []


def test_bank_details_allow_separators_in_account_and_card_numbers() -> None:
    text = "р/с 12 345 678 9012 3456 7890; карта: 4111-1111-1111-1111"
    entities = RuleBasedMasker.for_labels(["bank_details"]).detect(text, prefilter=True)
    assert [(entity.detail_kind, entity.text) for entity in entities] == [
        ("Счёт", "12 345 678 9012 3456 7890"),
        ("Карта", "4111-1111-1111-1111"),
    ]


def _entity(label: str, start: int, end: int, score: float = 1.0) -> Entity:
    return Entity(label=label, text="x" * (end - start), start=start, end=end, score=score)


def test_merge_keeps_identical_spans_once() -> None:
    merged = _merge_spans([_entity("person", 0, 5), _entity("person", 0, 5)])
    assert [(entity.start, entity.end) for entity in merged] == [(0, 5)]


def test_merge_same_start_prefers_the_longest_span() -> None:
    merged = _merge_spans([_entity("phone", 0, 5), _entity("address", 0, 12)])
    assert [(entity.start, entity.end) for entity in merged] == [(0, 12)]


def test_merge_drops_spans_contained_in_a_kept_span() -> None:
    merged = _merge_spans([_entity("person", 0, 10), _entity("phone", 2, 5)])
    assert [(entity.start, entity.end) for entity in merged] == [(0, 10)]


def test_merge_partial_overlap_keeps_the_earliest_start() -> None:
    merged = _merge_spans([_entity("person", 0, 8), _entity("organization", 4, 12)])
    assert [(entity.start, entity.end) for entity in merged] == [(0, 8)]


def test_merge_touching_spans_are_both_kept() -> None:
    merged = _merge_spans([_entity("person", 0, 5), _entity("phone", 5, 10)])
    assert [(entity.start, entity.end) for entity in merged] == [(0, 5), (5, 10)]


def test_merge_full_overlap_tie_keeps_the_earliest_detector() -> None:
    # Equal (start, length, score): the stable sort keeps the first detector's span.
    merged = _merge_spans([_entity("person", 0, 5), _entity("organization", 0, 5)])
    assert [entity.label for entity in merged] == ["person"]


def test_merge_long_overlapping_span_loses_to_earlier_starts() -> None:
    # A long span starting later must not swallow earlier, smaller spans.
    entities = [_entity("person", index, index + 3) for index in range(0, 2000, 2)]
    entities.append(_entity("organization", 1, 1999))
    merged = _merge_spans(entities)
    assert [entity.start for entity in merged] == sorted(entity.start for entity in merged)
    assert merged[0].label == "person"
    assert all(entity.label == "person" for entity in merged[1:])


def test_empty_text_produces_no_entities() -> None:
    assert _masker().detect("") == []
