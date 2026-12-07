"""Bounded arithmetic for monetary dependencies, never an Excel execution engine."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import TYPE_CHECKING

from openpyxl.formula.tokenizer import Tokenizer
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable


type CellKey = tuple[str, str]
type Scalar = Decimal | str | None


class UnsupportedFormulaError(ValueError):
    """The expression cannot be interpreted safely within the supported subset."""


@dataclass(frozen=True)
class Reference:
    sheet: str
    address: str

    def contains(self, key: CellKey) -> bool:
        if key[0] != self.sheet:
            return False
        row, column = coordinate_to_tuple(key[1])
        left, top, right, bottom = range_boundaries(self.address)
        return (left or 1) <= column <= (right or 16384) and (top or 1) <= row <= (bottom or 1048576)

    def render(self) -> str:
        sheet = self.sheet.replace("'", "''")
        return f"'{sheet}'!{self.address}"


@dataclass(frozen=True)
class Expression:
    operator: str
    arguments: tuple[Node, ...]


type Node = Decimal | Reference | Expression


def reference(value: str, sheet: str) -> Reference:
    if "!" in value:
        sheet, value = value.rsplit("!", 1)
        if sheet.startswith("'") and sheet.endswith("'"):
            sheet = sheet[1:-1].replace("''", "'")
    if any(char in sheet + value for char in "[]#") or ":" in sheet:
        raise UnsupportedFormulaError("External, three-dimensional or structured reference")
    address = value.replace("$", "")
    try:
        bounds = range_boundaries(address)
    except ValueError as error:
        raise UnsupportedFormulaError("Unknown or named reference") from error
    if not any(bounds) or not any(char.isdigit() for char in address):
        raise UnsupportedFormulaError("Unbounded or named reference")
    return Reference(sheet, address)


def references(formula: str, sheet: str) -> tuple[Reference, ...]:
    """Collect explicit dependencies even if the arithmetic is unsupported."""
    tokens = Tokenizer(formula).items
    external_functions = {"WEBSERVICE", "RTD", "CUBEVALUE", "CUBEMEMBER", "IMAGE", "STOCKHISTORY"}
    if any(
        token.type == "FUNC" and token.value[:-1].upper().rsplit(".", 1)[-1] in external_functions for token in tokens
    ):
        raise UnsupportedFormulaError("External-data function")
    if any(token.type == "FUNC" and token.value.upper() in {"INDIRECT(", "OFFSET("} for token in tokens):
        raise UnsupportedFormulaError("Indirect reference")
    return tuple(reference(token.value, sheet) for token in tokens if token.subtype == "RANGE")


class _Parser:
    def __init__(self, formula: str, sheet: str) -> None:
        self.tokens = [token for token in Tokenizer(formula).items if token.type != "WHITE-SPACE"]
        self.position = 0
        self.sheet = sheet

    def parse(self, precedence: int = 0) -> Node:
        if self.position >= len(self.tokens):
            raise UnsupportedFormulaError("Incomplete expression")
        token = self.tokens[self.position]
        self.position += 1
        if token.subtype == "NUMBER":
            left: Node = Decimal(token.value)
        elif token.subtype == "RANGE":
            left = reference(token.value, self.sheet)
        elif token.type == "OPERATOR-PREFIX" and token.value in {"+", "-"}:
            left = Expression("unary" + token.value, (self.parse(3),))
        elif token.type == "PAREN" and token.subtype == "OPEN":
            left = self.parse()
            self.consume("PAREN", "CLOSE")
        elif token.type == "FUNC" and token.subtype == "OPEN":
            name = token.value[:-1].upper()
            if name not in {"SUM", "ROUND", "COUNTA", "COUNT"}:
                raise UnsupportedFormulaError("Unsupported function")
            arguments = [self.parse()]
            while self.position < len(self.tokens) and self.tokens[self.position].type == "SEP":
                self.consume("SEP", "ARG")
                arguments.append(self.parse())
            self.consume("FUNC", "CLOSE")
            left = Expression(name, tuple(arguments))
        else:
            raise UnsupportedFormulaError("Unsupported expression")
        operators = {"+": 1, "-": 1, "*": 2, "/": 2}
        while self.position < len(self.tokens):
            current = self.tokens[self.position]
            rank = operators.get(current.value, 0) if current.type == "OPERATOR-INFIX" else 0
            if rank <= precedence:
                break
            self.position += 1
            left = Expression(current.value, (left, self.parse(rank)))
        return left

    def consume(self, kind: str, subtype: str) -> None:
        if self.position >= len(self.tokens):
            raise UnsupportedFormulaError("Incomplete expression")
        token = self.tokens[self.position]
        if token.type != kind or token.subtype != subtype:
            raise UnsupportedFormulaError("Unsupported syntax")
        self.position += 1


def parse(formula: str, sheet: str) -> Node:
    parser = _Parser(formula, sheet)
    if len(parser.tokens) > 512:
        raise UnsupportedFormulaError("Expression too large")
    result = parser.parse()
    if parser.position != len(parser.tokens):
        raise UnsupportedFormulaError("Unsupported trailing syntax")
    return result


def render(node: Node) -> str:
    if isinstance(node, Decimal):
        return str(node)
    if isinstance(node, Reference):
        return node.render()
    args = [render(item) for item in node.arguments]
    if node.operator.startswith("unary"):
        return f"({node.operator[-1]}{args[0]})"
    if node.operator in {"+", "-", "*", "/"}:
        return f"({args[0]}{node.operator}{args[1]})"
    return f"{node.operator}({','.join(args)})"


def aggregate_arguments(node: Node) -> list[Node]:
    """Only a SUM, optionally wrapped in ROUND, can retain an open-only formula."""
    if isinstance(node, Expression) and node.operator == "ROUND" and len(node.arguments) == 2:
        return aggregate_arguments(node.arguments[0])
    return list(node.arguments) if isinstance(node, Expression) and node.operator == "SUM" else []


def amount_literals(node: Node) -> set[Decimal]:
    """Exclude ROUND precision and dimensionless unit factors from money constants."""
    if isinstance(node, Decimal):
        return {node}
    if isinstance(node, Reference):
        return set()
    args = node.arguments[:1] if node.operator == "ROUND" else node.arguments
    found = set()
    for arg in args:
        if node.operator in {"*", "/"} and isinstance(arg, Decimal) and abs(arg) <= 1:
            continue
        found.update(amount_literals(arg))
    return found


def evaluate(node: Node, values: Callable[[Reference], Iterable[Scalar]]) -> Scalar:
    def scalar(item: Node) -> Scalar:
        if isinstance(item, Decimal):
            return item
        if isinstance(item, Reference):
            found = list(values(item))
            if len(found) > 1:
                raise UnsupportedFormulaError("Range in scalar arithmetic")
            return found[0] if found else Decimal(0)
        args = item.arguments
        op = item.operator
        if op in {"SUM", "COUNT", "COUNTA"}:
            entries = [
                value for arg in args for value in (values(arg) if isinstance(arg, Reference) else [scalar(arg)])
            ]
            numbers = [value for value in entries if isinstance(value, Decimal)]
            if op == "COUNTA":
                return Decimal(sum(value is not None and value != "" for value in entries))
            if op == "COUNT":
                return Decimal(len(numbers))
            return sum(numbers, Decimal(0)) if numbers else None
        first = scalar(args[0])
        if not isinstance(first, Decimal):
            return None
        if op.startswith("unary"):
            return first if op == "unary+" else -first
        second = scalar(args[1])
        if not isinstance(second, Decimal):
            return None
        if op == "ROUND":
            if second != second.to_integral_value() or not -15 <= second <= 15:
                raise UnsupportedFormulaError("Unsupported rounding")
            return first.quantize(Decimal(1).scaleb(-int(second)), rounding=ROUND_HALF_UP)
        if op == "+":
            return first + second
        if op == "-":
            return first - second
        if op == "*":
            return first * second
        if op == "/" and second:
            return first / second
        raise UnsupportedFormulaError("Unsupported arithmetic or division by zero")

    with localcontext() as context:
        context.prec = 40
        return scalar(node)
