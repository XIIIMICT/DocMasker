"""DOCX fixtures generated locally, with no external converter or sample files."""

from test_office_docx import supported_docx as word_package

from src.office.docx import normalize_docx


def supported_docx(text: str = "Synthetic document") -> bytes:
    return normalize_docx(word_package(text), strip_unbound_xml=True)
