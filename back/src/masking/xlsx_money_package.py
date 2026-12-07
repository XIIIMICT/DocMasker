"""Surgical, reversible XLSX money edits with bounded dependency handling."""

from __future__ import annotations

import base64
import hashlib
import json
import posixpath
import re
import zlib
from decimal import Decimal, InvalidOperation
from io import BytesIO
from typing import TYPE_CHECKING
from zipfile import ZipFile

from openpyxl.formula.tokenizer import Tokenizer
from openpyxl.formula.translate import Translator
from openpyxl.utils.cell import coordinate_to_tuple, get_column_letter, range_boundaries

etree = __import__("lxml.etree", fromlist=["etree"])

from .xlsx_money_formulas import (
    CellKey,
    Expression,
    Reference,
    Scalar,
    UnsupportedFormulaError,
    aggregate_arguments,
    amount_literals,
    evaluate,
    parse,
    reference,
    references,
    render,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

_S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_P = "http://schemas.openxmlformats.org/package/2006/relationships"
_TITLE = "Итоги по открытым суммам"
_HIDDEN = "[Скрытый расчёт]"
_EMPTY = "[Нет открытых сумм]"
_PATCH_PREFIX = "# xlsx-money-recovery-v1 "
_BINDING_NAME = "_KASHTANKA_MONEY_V1"
_PATCH_LIMIT = 4 * 1024 * 1024
_NONFINITE = re.compile(r"(?:nan|inf)", re.IGNORECASE)


class MoneySafetyError(ValueError):
    """A safe export cannot be built; public detail contains no original values."""

    def __init__(self, locations: list[dict[str, str]]) -> None:
        super().__init__("Не удалось безопасно обработать зависимости сумм. Проверьте перечень ограничений.")
        self.locations = locations


class MoneyRecoveryError(ValueError):
    """The supplied recovery data does not belong to this exact masked file."""

    def __init__(self) -> None:
        super().__init__(
            "Ключи не соответствуют этой замаскированной книге Excel или повреждены. Используйте исходный скачанный XLSX и его YAML."
        )


def _xml(data: bytes) -> etree._Element:
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False)
    return etree.fromstring(data, parser)


def _bytes(node: etree._Element) -> bytes:
    return etree.tostring(node, encoding="UTF-8", xml_declaration=False)


def _encode(data: bytes | None) -> str | None:
    return base64.b64encode(data).decode("ascii") if data is not None else None


def _string_cell(cell: etree._Element, value: str) -> None:
    for child in list(cell):
        cell.remove(child)
    cell.set("t", "inlineStr")
    text = etree.SubElement(etree.SubElement(cell, f"{{{_S}}}is"), f"{{{_S}}}t")
    text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    text.text = value


class MoneyPackage:
    """Own the original OPC graph; never guess sheet or chart part paths."""

    def __init__(self, source: bytes) -> None:
        self.source = source
        with ZipFile(BytesIO(source)) as archive:
            infos = archive.infolist()
            if len(infos) > 10000 or len({info.filename for info in infos}) != len(infos):
                raise ValueError("Invalid workbook package")
            if sum(info.file_size for info in infos) > 128 * 1024 * 1024:
                raise ValueError("Workbook package too large")
            self.infos = infos
            self.parts = {info.filename: archive.read(info) for info in infos}
        self.roots: dict[str, etree._Element] = {}
        self.relations: list[tuple[str, str, str, bool]] = []
        self.relationship_maps: dict[str, dict[str, str]] = {}
        for name, data in self.parts.items():
            if not name.endswith(".rels"):
                continue
            directory, basename = posixpath.split(name)
            origin = "" if name == "_rels/.rels" else posixpath.join(posixpath.dirname(directory), basename[:-5])
            mapping = self.relationship_maps.setdefault(origin, {})
            for relation in _xml(data):
                target = relation.get("Target", "")
                external = relation.get("TargetMode") == "External"
                part = target if external else posixpath.normpath(posixpath.join(posixpath.dirname(origin), target))
                part = part.removeprefix("/")
                if not external and (part.startswith("../") or part not in self.parts):
                    raise ValueError("Invalid workbook relationship")
                kind = relation.get("Type", "").rsplit("/", 1)[-1]
                self.relations.append((origin, kind, part, external))
                mapping[relation.get("Id", "")] = part
        self.main = self.related("", "officeDocument")[0]
        workbook = self.root(self.main)
        if workbook.tag != f"{{{_S}}}workbook":
            raise ValueError("Unsupported workbook namespace")
        self.sheets = {
            sheet.get("name", ""): self.relationship_maps[self.main][sheet.get(f"{{{_R}}}id", "")]
            for sheet in workbook.findall(f"{{{_S}}}sheets/{{{_S}}}sheet")
        }
        binding = workbook.find(f"{{{_S}}}definedNames/{{{_S}}}definedName[@name='{_BINDING_NAME}']")
        self.binding_id = binding.text if binding is not None else None
        self.sheet_states = {
            node.get("name", ""): node.get("state", "visible")
            for node in workbook.findall(f"{{{_S}}}sheets/{{{_S}}}sheet")
        }
        self.cells: dict[CellKey, etree._Element] = {}
        for sheet, part in self.sheets.items():
            for cell in self.root(part).findall(f"{{{_S}}}sheetData/{{{_S}}}row/{{{_S}}}c"):
                self.cells[(sheet, cell.get("r", ""))] = cell
        strings = self.related(self.main, "sharedStrings")
        self.strings_part = strings[0] if strings else None
        self.strings = self.root(strings[0]).findall(f"{{{_S}}}si") if strings else []
        styles = self.related(self.main, "styles")
        self.styles_part = styles[0] if styles else None
        self.style_map: dict[int, int] = {}
        self.added_styles: list[etree._Element] = []
        self.style_count_attribute: str | None = None
        self.style_count = 0
        self.cell_before: dict[CellKey, bytes] = {}
        self.part_before: dict[str, bytes | None] = {}
        self.string_before: dict[int, bytes] = {}
        self.changed_formulas: set[CellKey] = set()
        self.safe_values: dict[CellKey, Scalar] = {}
        self.affected: set[CellKey] = set()
        self.actions: list[dict[str, str]] = []
        self.chart_actions: list[dict[str, str]] = []
        self.blockers: list[dict[str, str]] = []
        self.formulas: dict[CellKey, str] = {}
        self.dependencies: dict[CellKey, tuple[Reference, ...]] = {}
        self.complex_cells: set[CellKey] = set()
        self._visiting: set[CellKey] = set()

    def root(self, part: str) -> etree._Element:
        if part not in self.roots:
            self.roots[part] = _xml(self.parts[part])
        return self.roots[part]

    def related(self, origin: str, kind: str) -> list[str]:
        return [
            target
            for source, rel_kind, target, external in self.relations
            if source == origin and kind == rel_kind and not external
        ]

    def block(self, location: str, reason: str) -> None:
        self.blockers.append(
            {
                "location": location,
                "reason": reason,
                "action": "Уберите зависимость из тестовой копии или обработайте её отдельно.",
            }
        )

    def value(self, key: CellKey) -> Scalar:
        if key in self.safe_values:
            return self.safe_values[key]
        if key in self.formulas:
            if key in self._visiting:
                raise UnsupportedFormulaError("Circular dependency")
            if key in self.complex_cells:
                raise UnsupportedFormulaError("Complex formula range")
            self._visiting.add(key)
            try:
                result = evaluate(parse(self.formulas[key], key[0]), self.values)
                self.safe_values[key] = result
                return result
            finally:
                self._visiting.remove(key)
        cell = self.cells.get(key)
        if cell is None:
            return None
        kind = cell.get("t", "n")
        if kind == "e":
            raise UnsupportedFormulaError("Error value in dependent range")
        if kind == "s":
            return "".join(
                node.text or "" for node in self.strings[int(cell.findtext(f"{{{_S}}}v", "0"))].iter(f"{{{_S}}}t")
            )
        if kind == "inlineStr":
            return "".join(node.text or "" for node in cell.iter(f"{{{_S}}}t"))
        raw = cell.findtext(f"{{{_S}}}v")
        if raw is None:
            return None
        if kind not in {"n", ""}:
            return raw
        if _NONFINITE.search(raw):
            raise UnsupportedFormulaError("Nonfinite numeric value")
        return Decimal(raw)

    def values(self, ref: Reference) -> Iterable[Scalar]:
        if ref.sheet not in self.sheets:
            raise UnsupportedFormulaError("Unknown worksheet reference")
        for key in self.cells:
            if ref.contains(key):
                yield self.value(key)

    def remember_cell(self, key: CellKey) -> etree._Element:
        cell = self.cells[key]
        self.cell_before.setdefault(key, _bytes(cell))
        return cell

    def text_style(self, cell: etree._Element) -> None:
        if not self.styles_part:
            if cell.get("s"):
                raise ValueError("Missing styles for changed cell")
            return
        formats = self.root(self.styles_part).find(f"{{{_S}}}cellXfs")
        if formats is None:
            raise ValueError("Missing cell formats")
        original = int(cell.get("s", "0"))
        if original not in self.style_map:
            if not self.added_styles:
                self.style_count = len(formats)
                self.style_count_attribute = formats.get("count")
            cloned = _xml(_bytes(formats[original]))
            cloned.set("numFmtId", "49")
            cloned.set("applyNumberFormat", "1")
            self.style_map[original] = len(formats)
            formats.append(cloned)
            formats.set("count", str(len(formats)))
            self.added_styles.append(cloned)
        cell.set("s", str(self.style_map[original]))

    def build(
        self,
        replacements: dict[CellKey, str],
        ranges: dict[CellKey, list[tuple[int, int, str]]] | None = None,
        protected_values: set[Decimal] | None = None,
    ) -> dict[str, object]:
        """Build a preflight plan and changed nodes without exposing originals."""
        unsafe_kinds = {
            "externalLink",
            "pivotTable",
            "pivotCacheDefinition",
            "pivotCacheRecords",
            "oleObject",
            "package",
            "vbaProject",
            "customXml",
            "sheetMetadata",
            "image",
            "comments",
            "threadedComment",
        }
        for origin, kind, target, _external in self.relations:
            if kind in unsafe_kinds:
                self.block(origin or target, f"Неподдерживаемая структура: {kind}.")
        for name in self.parts:
            if any(
                fragment in name.lower()
                for fragment in ("slicer", "querytable", "connections", "activex", "vba", "metadata.xml")
            ):
                self.block(name, "Объект может содержать исходные данные или непрозрачную зависимость.")
            if not name.endswith((".xml", ".rels", "/")):
                self.block(name, "Бинарный объект не проверяется на копии исходных денежных значений.")
        reachable = {""}
        while True:
            added = {
                target for origin, _kind, target, external in self.relations if origin in reachable and not external
            } - reachable
            if not added:
                break
            reachable.update(added)
        for name in self.parts:
            if name != "[Content_Types].xml" and not name.endswith((".rels", "/")) and name not in reachable:
                self.block(
                    name, "Часть книги не связана с видимым содержимым. Нельзя исключить оставшуюся копию данных."
                )
        for _origin, kind, target, external in self.relations:
            if external:
                continue
            if kind in {"custom-properties", "customProperties", "thumbnail"}:
                self.block(target, "Пользовательские метаданные или миниатюра могут хранить исходные значения.")
            if kind == "core-properties":
                for node in self.root(target):
                    if (
                        etree.QName(node).localname
                        in {"title", "subject", "description", "keywords", "category", "identifier"}
                        and (node.text or "").strip()
                    ):
                        self.block(target, "Содержательные свойства документа не входят в безопасный разбор сумм.")
            if kind == "table" and any(
                etree.QName(node).localname in {"calculatedColumnFormula", "totalsRowFormula"}
                for node in self.root(target).iter()
            ):
                self.block(target, "Расчётные формулы таблицы Excel требуют отдельного разбора зависимостей.")
            if kind == "drawing" and any(
                (etree.QName(node).localname == "t" and (node.text or "").strip()) or node.get("descr")
                for node in self.root(target).iter()
            ):
                self.block(target, "Текстовые фигуры и описания рисунков могут содержать копии сумм.")
        for name in self.root(self.main).findall(f"{{{_S}}}definedNames/{{{_S}}}definedName"):
            if not name.get("name", "").startswith("_xlnm."):
                self.block(self.main, "Именованные области или константы требуют отдельного разбора зависимостей.")
        for sheet, part in self.sheets.items():
            footer = self.root(part).find(f"{{{_S}}}headerFooter")
            if footer is not None and any(text.strip() for text in footer.itertext()):
                self.block(sheet, "Текст колонтитулов Excel не входит в безопасный разбор денежных зависимостей.")
            if self.root(part).find(f"{{{_S}}}extLst") is not None:
                self.block(sheet, "Расширения листа могут содержать неподдерживаемые копии данных.")
            if (
                self.root(part).find(f"{{{_S}}}dataValidations") is not None
                or self.root(part).find(f"{{{_S}}}conditionalFormatting") is not None
            ):
                self.block(
                    sheet,
                    "Формулы проверок ввода и условного форматирования не входят в безопасный разбор зависимостей.",
                )
        leaders = {}
        for key, cell in self.cells.items():
            formula = cell.find(f"{{{_S}}}f")
            if formula is not None and formula.get("t") == "shared" and formula.text:
                leaders[(key[0], formula.get("si"))] = (key[1], "=" + formula.text)
        for key, cell in self.cells.items():
            formula = cell.find(f"{{{_S}}}f")
            if formula is None:
                continue
            if not formula.text:
                leader = leaders.get((key[0], formula.get("si"))) if formula.get("t") == "shared" else None
                if leader:
                    try:
                        self.formulas[key] = Translator(leader[1], origin=leader[0]).translate_formula(key[1])
                        self.dependencies[key] = references(self.formulas[key], key[0])
                        self.complex_cells.add(key)
                    except ValueError, KeyError:
                        self.block("!".join(key), "Не удалось определить ссылки общей формулы.")
                else:
                    self.block("!".join(key), "Формульная зависимость без доступного выражения.")
                continue
            self.formulas[key] = "=" + formula.text
            try:
                self.dependencies[key] = references(self.formulas[key], key[0])
                if any(ref.sheet not in self.sheets for ref in self.dependencies[key]):
                    self.block("!".join(key), "Формула обращается к неизвестному или внешнему листу.")
            except ValueError, RecursionError:
                self.block("!".join(key), "Не удалось однозначно определить зависимости формулы.")
            if formula.get("t") in {"array", "dataTable", "shared"}:
                self.complex_cells.add(key)
                extent = formula.get("ref")
                if extent:
                    owned = Reference(key[0], extent)
                    for follower in self.cells:
                        if owned.contains(follower):
                            self.complex_cells.add(follower)
                            self.dependencies.setdefault(follower, self.dependencies.get(key, ()))
        for key, value in replacements.items():
            if key not in self.cells or key in self.formulas or key in self.complex_cells:
                self.block("!".join(key), "Нельзя подменить исходную ячейку или формульный диапазон.")
                continue
            cell = self.remember_cell(key)
            self._replace_text(cell, value, (ranges or {}).get(key))
            self.text_style(cell)
            self.safe_values[key] = value
            self.actions.append({"sheet": key[0], "cell": key[1], "action": "Замена принятого фрагмента"})
        self.affected.update(replacements)
        for key, formula in self.formulas.items():
            try:
                literals = amount_literals(parse(formula, key[0]))
                if protected_values and literals.intersection(protected_values):
                    self.block(
                        "!".join(key),
                        "Формула содержит денежную константу того же номинала. Нельзя подтвердить независимость от принятой суммы.",
                    )
            except ValueError, RecursionError:
                # Opaque arithmetic can embed an old total without referencing
                # the protected cell. Do not retain such caches or constants on
                # the assumption that an empty reference set proves independence.
                try:
                    constants = [
                        Decimal(token.value) for token in Tokenizer(formula).items if token.subtype == "NUMBER"
                    ]
                    if any(abs(value) > 1 for value in constants):
                        self.block(
                            "!".join(key),
                            "Неподдерживаемая формула содержит числовую константу. Нельзя исключить сохранённый итог или копию скрываемой суммы.",
                        )
                except ValueError, InvalidOperation:
                    self.block("!".join(key), "Не удалось проверить константы формулы.")
                continue
        while True:
            added = {
                key
                for key, refs in self.dependencies.items()
                if key not in self.affected and any(ref.contains(changed) for ref in refs for changed in self.affected)
            }
            if not added:
                break
            self.affected.update(added)
        for key in sorted(self.affected):
            if key in replacements:
                continue
            if key in self.complex_cells:
                self.block(
                    "!".join(key),
                    "Затронута общая, массивная или табличная формула. Безопасное перестроение не поддерживается.",
                )
                continue
            try:
                node = parse(self.formulas[key], key[0])
                value = self.value(key)
                cell = self.remember_cell(key)
                sums = aggregate_arguments(node)
                if sums:
                    original_formula = self.formulas[key][1:]
                    count = ",".join(render(arg) for arg in sums)
                    cell.find(f"{{{_S}}}f").text = f'IF(COUNT({count})=0,"{_EMPTY}",{original_formula})'
                    if isinstance(value, Decimal):
                        cell.attrib.pop("t", None)
                        cache = cell.find(f"{{{_S}}}v")
                        if cache is None:
                            cache = etree.SubElement(cell, f"{{{_S}}}v")
                        cache.text = format(value, "f")
                    else:
                        cell.set("t", "str")
                        cache = cell.find(f"{{{_S}}}v")
                        if cache is None:
                            cache = etree.SubElement(cell, f"{{{_S}}}v")
                        cache.text = _EMPTY
                        self.text_style(cell)
                    action = "Итог только по открытым суммам"
                elif isinstance(node, Expression) and node.operator in {"COUNT", "COUNTA"}:
                    action = "Счётчик сохранён; сумма не раскрывается"
                else:
                    _string_cell(cell, _HIDDEN)
                    self.text_style(cell)
                    self.safe_values[key] = _HIDDEN
                    action = "Зависимый расчёт скрыт; исходная формула сохранена только в YAML"
                self.changed_formulas.add(key)
                self.actions.append({"sheet": key[0], "cell": key[1], "action": action})
            except ValueError, InvalidOperation, RecursionError, KeyError:
                self.block("!".join(key), "Зависимый расчёт не входит в поддерживаемое подмножество формул.")
        self._charts()
        self._scrub_orphan_strings()
        self._calculation_properties()
        return {
            "status": "blocked" if self.blockers else "ready",
            "cells": self.actions,
            "charts": self.chart_actions,
            "blockers": self.blockers,
            "limitations": [
                "Формулы поддерживаются только в явно разобранном подмножестве; внешние источники не открываются.",
                "Затронутая диаграмма сохраняет вид, но содержит снимок только открытых сумм; после изменения данных её нужно построить заново.",
            ],
        }

    def _replace_text(self, cell: etree._Element, value: str, spans: list[tuple[int, int, str]] | None) -> None:
        kind = cell.get("t", "n")
        if not spans or kind not in {"inlineStr", "s"}:
            _string_cell(cell, value)
            return
        if kind == "s":
            content = _xml(_bytes(self.strings[int(cell.findtext(f"{{{_S}}}v", "0"))]))
            content.tag = f"{{{_S}}}is"
        else:
            content = _xml(_bytes(cell.find(f"{{{_S}}}is")))
        for node in list(content.iter()):
            if etree.QName(node).localname in {"rPh", "phoneticPr"}:
                node.getparent().remove(node)
        nodes = list(content.iter(f"{{{_S}}}t"))
        positions = []
        offset = 0
        for node in nodes:
            text = node.text or ""
            positions.append((offset, offset + len(text), node))
            offset += len(text)
        for start, end, placeholder in sorted(spans, reverse=True):
            covered = [(left, right, node) for left, right, node in positions if left < end and start < right]
            if not covered:
                raise ValueError("Invalid rich-text replacement range")
            for index, (left, right, node) in enumerate(covered):
                text = node.text or ""
                node.text = (
                    text[: max(0, start - left)]
                    + (placeholder if index == 0 else "")
                    + text[min(right - left, end - left) :]
                )
                node.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
        if "".join(node.text or "" for node in nodes) != value:
            raise ValueError("Rich-text replacement does not match the reviewed cell")
        for child in list(cell):
            cell.remove(child)
        cell.set("t", "inlineStr")
        cell.append(content)

    def _chart_values(self, ref: Reference) -> list[Scalar]:

        left, top, right, bottom = range_boundaries(ref.address)
        if None in (left, top, right, bottom) or (left != right and top != bottom):
            raise UnsupportedFormulaError("Chart source is not one-dimensional")
        if (right - left + 1) * (bottom - top + 1) > 10000:
            raise UnsupportedFormulaError("Chart source exceeds supported bounds")
        return [
            self.value((ref.sheet, f"{get_column_letter(column)}{row}"))
            for row in range(top, bottom + 1)
            for column in range(left, right + 1)
        ]

    def _charts(self) -> None:

        parts = {target for _origin, kind, target, external in self.relations if kind == "chart" and not external}
        for part in sorted(parts):
            root = self.root(part)
            try:
                refs = [reference(node.text or "", "") for node in root.iter(f"{{{_C}}}f")]
                if not refs:
                    self.block(
                        part,
                        "Источник числовой диаграммы непрозрачен: нельзя проверить зависимость от скрываемых сумм.",
                    )
                    continue
                if not any(ref.contains(key) for ref in refs for key in self.affected):
                    continue
                for ref in refs:
                    if self.sheet_states.get(ref.sheet) != "visible":
                        raise UnsupportedFormulaError("Affected chart uses hidden or unknown worksheet")
                    root_sheet = self.root(self.sheets[ref.sheet])
                    if any(
                        node.get("hidden") == "1"
                        for node in root_sheet.findall(f"{{{_S}}}sheetData/{{{_S}}}row")
                        + root_sheet.findall(f"{{{_S}}}cols/{{{_S}}}col")
                    ):
                        raise UnsupportedFormulaError("Affected chart visibility cannot be reconstructed safely")
                if (
                    root.find(f".//{{{_C}}}extLst") is not None
                    or root.find(f".//{{{_C}}}externalData") is not None
                    or root.find(f".//{{{_C}}}dLbl/{{{_C}}}tx") is not None
                ):
                    raise UnsupportedFormulaError("Unsupported chart extensions or labels")
                series = list(root.iter(f"{{{_C}}}ser"))
                if not series:
                    raise UnsupportedFormulaError("Missing chart series")
                self.part_before.setdefault(part, self.parts[part])
                for series_node in series:
                    parent_kind = etree.QName(series_node.getparent()).localname
                    if parent_kind not in {"barChart", "lineChart", "pieChart", "doughnutChart", "areaChart"}:
                        raise UnsupportedFormulaError("Unsupported affected chart type")
                    numeric = series_node.find(f"{{{_C}}}val")
                    category = series_node.find(f"{{{_C}}}cat")
                    if numeric is None or category is None:
                        raise UnsupportedFormulaError("Unsupported chart source")
                    numeric_formula = numeric.find(f".//{{{_C}}}f")
                    category_formula = category.find(f".//{{{_C}}}f")
                    if numeric_formula is None or category_formula is None:
                        raise UnsupportedFormulaError("Unsupported literal chart series")
                    numeric_ref = reference(numeric_formula.text or "", "")
                    category_ref = reference(category_formula.text or "", "")
                    numbers, labels = self._chart_values(numeric_ref), self._chart_values(category_ref)
                    if len(numbers) != len(labels):
                        raise UnsupportedFormulaError("Chart category/value length mismatch")
                    points = [
                        (number, label)
                        for number, label in zip(numbers, labels, strict=True)
                        if isinstance(number, Decimal)
                    ]
                    for container, tag in [(numeric, "numLit"), (category, "strLit")]:
                        for child in list(container):
                            container.remove(child)
                        literal = etree.SubElement(container, f"{{{_C}}}{tag}")
                        if tag == "numLit":
                            etree.SubElement(literal, f"{{{_C}}}formatCode").text = "0.00"
                        etree.SubElement(literal, f"{{{_C}}}ptCount", val=str(len(points)))
                        for index, (number, label) in enumerate(points):
                            point = etree.SubElement(literal, f"{{{_C}}}pt", idx=str(index))
                            etree.SubElement(point, f"{{{_C}}}v").text = (
                                format(number, "f") if tag == "numLit" else str(label or "")
                            )
                    series_title = series_node.find(f"{{{_C}}}tx")
                    if series_title is not None:
                        for child in list(series_title):
                            series_title.remove(child)
                        etree.SubElement(series_title, f"{{{_C}}}v").text = "Открытые суммы"
                    # Label the existing summary heading without adding a new
                    # sheet or shifting coordinates in the user's workbook.
                    affected_summary = [key for key in self.changed_formulas if numeric_ref.contains(key)]
                    if affected_summary:
                        row, column = min(coordinate_to_tuple(key[1]) for key in affected_summary)
                        heading = (numeric_ref.sheet, f"{get_column_letter(column)}{row - 1}")
                        if heading in self.cells and isinstance(self.value(heading), str):
                            _string_cell(self.remember_cell(heading), _TITLE)
                            self.safe_values[heading] = _TITLE
                chart = root.find(f"{{{_C}}}chart")
                if chart is None:
                    raise UnsupportedFormulaError("Missing chart node")
                title = chart.find(f"{{{_C}}}title")
                if title is None:
                    title = etree.Element(f"{{{_C}}}title")
                    chart.insert(0, title)
                old_text = title.find(f"{{{_C}}}tx")
                if old_text is not None:
                    title.remove(old_text)
                tx = etree.Element(f"{{{_C}}}tx")
                title.insert(0, tx)
                rich = etree.SubElement(tx, f"{{{_C}}}rich")
                etree.SubElement(rich, f"{{{_A}}}bodyPr")
                etree.SubElement(rich, f"{{{_A}}}lstStyle")
                paragraph = etree.SubElement(rich, f"{{{_A}}}p")
                etree.SubElement(etree.SubElement(paragraph, f"{{{_A}}}r"), f"{{{_A}}}t").text = _TITLE
                for node in list(root.iter(f"{{{_C}}}numCache")) + list(root.iter(f"{{{_C}}}strCache")):
                    node.getparent().remove(node)
                for tag in ["min", "max"]:
                    for node in root.findall(f".//{{{_C}}}valAx/{{{_C}}}scaling/{{{_C}}}{tag}"):
                        node.getparent().remove(node)
                if list(root.iter(f"{{{_C}}}f")):
                    raise UnsupportedFormulaError("Unprocessed chart reference")
                self.chart_actions.append(
                    {"part": part, "action": "Перестроить по открытым суммам; старые кэши убрать", "title": _TITLE}
                )
            except ValueError, KeyError, InvalidOperation, RecursionError:
                self.block(part, "Диаграмму нельзя безопасно и обратимо перестроить в поддерживаемом сценарии.")

    def _scrub_orphan_strings(self) -> None:
        used = {int(cell.findtext(f"{{{_S}}}v", "0")) for cell in self.cells.values() if cell.get("t") == "s"}
        for index, node in enumerate(self.strings):
            if index not in used and any(node.itertext()):
                self.string_before[index] = _bytes(node)
                for child in list(node):
                    node.remove(child)
                etree.SubElement(node, f"{{{_S}}}t").text = ""

    def _calculation_properties(self) -> None:
        self.part_before.setdefault(self.main, self.parts[self.main])
        workbook = self.root(self.main)
        properties = workbook.find(f"{{{_S}}}calcPr")
        if properties is None:
            properties = etree.SubElement(workbook, f"{{{_S}}}calcPr")
        properties.set("fullCalcOnLoad", "1")
        properties.set("forceFullCalc", "1")
        properties.set("calcMode", "auto")
        names = workbook.find(f"{{{_S}}}definedNames")
        if names is None:
            names = etree.Element(f"{{{_S}}}definedNames")
            workbook.insert(list(workbook).index(properties), names)
        binding = hashlib.sha256(self.source)
        for key in sorted(self.cell_before):
            binding.update(json.dumps(key, ensure_ascii=False).encode())
            binding.update(_bytes(self.cells[key]))
        # This is an identifier only, never restoration data or an original value.
        self.binding_id = '"' + binding.hexdigest() + '"'
        etree.SubElement(names, f"{{{_S}}}definedName", name=_BINDING_NAME, hidden="1").text = self.binding_id
        for origin, kind, target, external in self.relations:
            if kind != "calcChain" or external:
                continue
            self.part_before.setdefault(target, self.parts[target])
            self.parts.pop(target)
            relpart = posixpath.join(posixpath.dirname(origin), "_rels", posixpath.basename(origin) + ".rels")
            self.part_before.setdefault(relpart, self.parts[relpart])
            relroot = self.root(relpart)
            for node in list(relroot):
                if node.get("Type", "").endswith("/calcChain"):
                    relroot.remove(node)
            types = self.root("[Content_Types].xml")
            self.part_before.setdefault("[Content_Types].xml", self.parts["[Content_Types].xml"])
            for node in list(types):
                if node.get("PartName", "").lstrip("/") == target:
                    types.remove(node)

    def export(self) -> tuple[bytes, str]:
        if self.blockers:
            raise MoneySafetyError(self.blockers)
        changed_parts = {self.sheets[key[0]] for key in self.cell_before} | set(self.part_before)
        if self.string_before and self.strings_part:
            changed_parts.add(self.strings_part)
        if self.added_styles and self.styles_part:
            changed_parts.add(self.styles_part)
        output_parts = dict(self.parts)
        for part in changed_parts:
            if part in self.roots and part in output_parts:
                output_parts[part] = _bytes(self.roots[part])
        masked = self._archive(output_parts)
        patch = {
            "version": 1,
            "masked_sha256": hashlib.sha256(masked).hexdigest(),
            "binding_id": self.binding_id,
            "cells": [
                {
                    "sheet": key[0],
                    "cell": key[1],
                    "before": _encode(before),
                    "after_sha256": hashlib.sha256(_bytes(self.cells[key])).hexdigest(),
                }
                for key, before in self.cell_before.items()
            ],
            "strings_part": self.strings_part,
            "strings": [
                {
                    "index": index,
                    "before": _encode(before),
                    "after_sha256": hashlib.sha256(_bytes(self.strings[index])).hexdigest(),
                }
                for index, before in self.string_before.items()
            ],
            "parts": [
                {
                    "part": part,
                    "before": _encode(before),
                    "after_sha256": hashlib.sha256(output_parts[part]).hexdigest() if part in output_parts else None,
                }
                for part, before in self.part_before.items()
            ],
            "styles": {
                "part": self.styles_part,
                "before_count": self.style_count,
                "before_count_attribute": self.style_count_attribute,
                "appended": [hashlib.sha256(_bytes(node)).hexdigest() for node in self.added_styles],
            }
            if self.added_styles
            else None,
        }
        encoded = json.dumps(patch, ensure_ascii=False, separators=(",", ":")).encode()
        if len(encoded) > _PATCH_LIMIT:
            raise MoneySafetyError(
                [
                    {
                        "location": "XLSX",
                        "reason": "Изменения структуры превышают лимит обратимых ключей.",
                        "action": "Используйте меньшую тестовую книгу.",
                    }
                ]
            )
        return masked, _PATCH_PREFIX + base64.b64encode(zlib.compress(encoded)).decode("ascii")

    def _archive(self, parts: dict[str, bytes]) -> bytes:
        result = BytesIO()
        with ZipFile(result, "w") as archive:
            for info in self.infos:
                if info.filename in parts:
                    archive.writestr(info, parts[info.filename])
        return result.getvalue()


def restore_money_package(source: bytes, keys_yaml: str) -> bytes | None:
    try:
        return _restore_money_package(source, keys_yaml)
    except (ValueError, KeyError, TypeError, IndexError, zlib.error, etree.XMLSyntaxError) as error:
        raise MoneyRecoveryError from error


def _restore_money_package(source: bytes, keys_yaml: str) -> bytes | None:
    matches = [line[len(_PATCH_PREFIX) :] for line in keys_yaml.splitlines() if line.startswith(_PATCH_PREFIX)]
    if not matches:
        package = MoneyPackage(source)
        if package.binding_id is not None:
            raise MoneyRecoveryError
        return None
    if len(matches) != 1 or len(matches[0]) > _PATCH_LIMIT * 2:
        raise ValueError("Invalid workbook recovery metadata")
    decoder = zlib.decompressobj()
    decoded = decoder.decompress(base64.b64decode(matches[0], validate=True), _PATCH_LIMIT + 1)
    if len(decoded) > _PATCH_LIMIT or not decoder.eof or decoder.unused_data:
        raise ValueError("Invalid workbook recovery metadata")
    patch = json.loads(decoded)
    if patch.get("version") != 1 or patch.get("masked_sha256") != hashlib.sha256(source).hexdigest():
        raise ValueError("Ключи не соответствуют этой замаскированной книге Excel.")
    package = MoneyPackage(source)
    if package.binding_id != patch.get("binding_id"):
        raise MoneyRecoveryError
    for item in patch["cells"]:
        key = item["sheet"], item["cell"]
        cell = package.cells[key]
        if hashlib.sha256(_bytes(cell)).hexdigest() != item["after_sha256"]:
            raise ValueError("Stale workbook recovery cell")
        restored = _xml(base64.b64decode(item["before"], validate=True))
        if restored.tag != f"{{{_S}}}c" or restored.get("r") != key[1]:
            raise ValueError("Invalid workbook recovery cell")
        cell.getparent().replace(cell, restored)
    if patch["strings"] and patch["strings_part"] != package.strings_part:
        raise ValueError("Stale workbook recovery strings")
    for item in patch["strings"]:
        node = package.strings[item["index"]]
        if hashlib.sha256(_bytes(node)).hexdigest() != item["after_sha256"]:
            raise ValueError("Stale workbook recovery string")
        node.getparent().replace(node, _xml(base64.b64decode(item["before"], validate=True)))
    parts = dict(package.parts)
    modified = {package.sheets[item["sheet"]] for item in patch["cells"]}
    if patch["strings"] and package.strings_part:
        modified.add(package.strings_part)
    for part in modified:
        parts[part] = _bytes(package.root(part))
    styles = patch.get("styles")
    if styles:
        if styles["part"] != package.styles_part:
            raise ValueError("Stale workbook styles")
        formats = package.root(styles["part"]).find(f"{{{_S}}}cellXfs")
        count = styles["before_count"]
        if formats is None or len(formats) != count + len(styles["appended"]):
            raise ValueError("Stale workbook styles")
        for node, expected in zip(list(formats)[count:], styles["appended"], strict=True):
            if hashlib.sha256(_bytes(node)).hexdigest() != expected:
                raise ValueError("Stale workbook style")
            formats.remove(node)
        if styles["before_count_attribute"] is None:
            formats.attrib.pop("count", None)
        else:
            formats.set("count", styles["before_count_attribute"])
        parts[styles["part"]] = _bytes(package.root(styles["part"]))
    for item in patch["parts"]:
        part = item["part"]
        current_hash = hashlib.sha256(parts[part]).hexdigest() if part in parts else None
        if current_hash != item["after_sha256"] or part.startswith(("/", "../")) or posixpath.normpath(part) != part:
            raise ValueError("Stale workbook recovery part")
        if item["before"] is None:
            parts.pop(part, None)
        else:
            parts[part] = base64.b64decode(item["before"], validate=True)
    # Restoring a removed calculation chain can introduce an existing original
    # part absent from the masked archive; preserve all other ZIP entries.
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        written = set()
        for info in package.infos:
            if info.filename in parts:
                archive.writestr(info, parts[info.filename])
                written.add(info.filename)
        for part in parts.keys() - written:
            archive.writestr(part, parts[part])
    return output.getvalue()
