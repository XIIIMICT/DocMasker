"""The documented arithmetic subset has explicit numeric and refusal semantics."""

from decimal import Decimal

import pytest

from src.masking.xlsx_money_formulas import (
    Reference,
    Scalar,
    UnsupportedFormulaError,
    amount_literals,
    evaluate,
    parse,
    references,
    render,
)


@pytest.mark.parametrize(
    ("formula", "expected"),
    [
        ("=-A1+2*3", "-4"),
        ("=+(A1-3)/7", "1"),
        ("=ROUND(-1.255,2)", "-1.26"),
        ("=ROUND(1.255,2)", "1.26"),
        ("=COUNT(A1:A4)", "2"),
        ("=COUNTA(A1:A4)", "3"),
        ("=SUM(A1:A4)", "10"),
        ("=SUM(A2:A3)", "0"),
    ],
)
def test_supported_arithmetic_preserves_true_zero_and_ignores_mask_text(formula, expected):
    def values(ref: Reference) -> list[Scalar]:
        entries = [
            (("Смета", "A1"), Decimal(10)),
            (("Смета", "A2"), Decimal(0)),
            (("Смета", "A3"), "[AMOUNT_1]"),
            (("Смета", "A4"), None),
        ]
        return [value for key, value in entries if ref.contains(key)]

    node = parse(formula, "Смета")
    assert evaluate(node, values) == Decimal(expected)
    assert parse("=" + render(node), "Смета") == node


def test_sum_without_open_numbers_is_not_a_fake_zero():
    assert evaluate(parse("=SUM(A1:A2)", "Смета"), lambda _ref: ["[AMOUNT_1]", None]) is None
    assert amount_literals(parse("=ROUND(SUM(A1:A2,1250),2)", "Смета")) == {Decimal(1250)}


@pytest.mark.parametrize(
    "formula",
    [
        "=",
        "=SUM(",
        "=IF(A1,1,0)",
        "=SUM(A1;A2)",
        "=A1^2",
        "=SUM(UnknownName)",
        "=SUM(A:A)",
        "=1/0",
        "=ROUND(A1,1.5)",
        "=ROUND(A1,20)",
        "=A1:A2+1",
    ],
)
def test_unsupported_syntax_and_unsafe_arithmetic_are_not_guessed(formula):
    with pytest.raises((UnsupportedFormulaError, ValueError)):
        evaluate(parse(formula, "Смета"), lambda _ref: [Decimal(10), Decimal(20)])


@pytest.mark.parametrize(
    "formula",
    [
        '=INDIRECT("A2")',
        "=OFFSET(A1,1,0)",
        '=WEBSERVICE("https://example.invalid")',
        '=RTD("example",, "price")',
        "=SUM('[Other.xlsx]Sheet1'!A1)",
    ],
)
def test_external_and_indirect_dependencies_are_refused_without_requests(formula):
    with pytest.raises((UnsupportedFormulaError, ValueError)):
        references(formula, "Смета")
