"""Regression tests for the sensitive-data detector additions."""

from src.masking.rule_based import RuleBasedMasker


def test_snils_detects_supported_spacing_and_reports_checksum() -> None:
    text = "СНИЛС: 112-233-445 95; неверный 112-233-445 96"
    entities = RuleBasedMasker.for_labels(["snils"]).detect(text, prefilter=True)

    assert [entity.text for entity in entities] == ["112-233-445 95", "112-233-445 96"]
    assert [entity.checksum_valid for entity in entities] == [True, False]


def test_passport_ru_detects_series_and_number_with_context() -> None:
    text = "Паспорт РФ: 45 12 345678"
    entities = RuleBasedMasker.for_labels(["passport_ru"]).detect(text, prefilter=True)

    assert [(entity.text, entity.context_found) for entity in entities] == [("45 12 345678", True)]


def test_bank_details_require_labels_and_preserve_subtype() -> None:
    text = "БИК 123456789; р/с 12345678901234567890; карта 4111-1111-1111-1111"
    entities = RuleBasedMasker.for_labels(["bank_details"]).detect(text, prefilter=True)

    assert [(entity.detail_kind, entity.text) for entity in entities] == [
        ("БИК", "123456789"),
        ("Счёт", "12345678901234567890"),
        ("Карта", "4111-1111-1111-1111"),
    ]
    assert RuleBasedMasker.for_labels(["bank_details"]).detect("123456789 1234567890", prefilter=True) == []


def test_aozt_is_in_the_organization_abbreviation_catalogue() -> None:
    text = "АОЗТ «Нудольское»"
    assert RuleBasedMasker.for_labels(["organization"]).mask(text) == "[ORGANIZATION]"


def test_amounts_are_opt_in_and_keep_precise_source_ranges() -> None:
    text = "Итого 150 000 руб."
    masker = RuleBasedMasker()

    assert all(entity.label != "amount" for entity in masker.detect(text))
    amounts = [entity for entity in masker.detect(text, include_amounts=True) if entity.label == "amount"]
    assert [entity.text for entity in amounts] == ["150 000 руб."]
    assert len(amounts[0].mask_ranges) == 1
    start, end = amounts[0].mask_ranges[0]
    assert text[start:end] == "150 000"


def test_amount_detector_skips_rates_units_and_identifiers() -> None:
    text = "НДС 20%; площадь 304,5 м²; ИНН 7707083893; договор № 2026"
    assert all(entity.label != "amount" for entity in RuleBasedMasker().detect(text, include_amounts=True))
