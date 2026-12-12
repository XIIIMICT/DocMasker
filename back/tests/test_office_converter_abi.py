"""Pinned native ABI guards: no native pointer is invoked in these unit tests."""

import ctypes
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.office import libreoffice
from src.office.libreoffice import ConverterError


@pytest.mark.parametrize(
    "state", ["wrong_build", "null_office", "small_office", "null_document", "small_document", "save_failed", "success"]
)
def test_native_abi_is_validated_before_function_use(tmp_path, monkeypatch, state):
    read_text = Path.read_text

    def version(path: Path, encoding: str | None = None, errors: str | None = None) -> str:
        if path.name == "versionrc":
            return "buildid=wrong\n" if state == "wrong_build" else "buildid=9dea406ab7695df6325b11b0e19fdca8db4b7276\n"
        return read_text(path, encoding=encoding, errors=errors)

    monkeypatch.setattr(Path, "read_text", version)
    office_api = SimpleNamespace(
        size=0 if state == "small_office" else ctypes.sizeof(libreoffice._OfficeClass), load_options=17
    )
    document_api = SimpleNamespace(
        size=0 if state == "small_document" else ctypes.sizeof(libreoffice._DocumentClass), save=42
    )
    office = SimpleNamespace(contents=SimpleNamespace(table=SimpleNamespace(contents=office_api)))
    document = SimpleNamespace(contents=SimpleNamespace(table=SimpleNamespace(contents=document_api)))
    calls = []

    class Hook:
        def __call__(self, *args: object) -> object:
            return None if state == "null_office" else office

    def load(_office, _url, options) -> object:
        calls.append("load")
        assert options == b""
        return None if state == "null_document" else document

    def save(_document, _url, format_name, options) -> int:
        calls.append("save")
        assert format_name == b"docx"
        assert options is None
        return 0 if state == "save_failed" else 1

    def signature(*args: object) -> object:
        return lambda address: load if address == 17 else save

    monkeypatch.setattr(
        libreoffice.ctypes, "CDLL", lambda *_args, **_kwargs: SimpleNamespace(libreofficekit_hook_2=Hook())
    )
    monkeypatch.setattr(libreoffice.ctypes, "CFUNCTYPE", signature)
    if state == "success":
        libreoffice.convert(tmp_path / "source.rtf", tmp_path / "output.docx", tmp_path)
        assert calls == ["load", "save"]
    else:
        with pytest.raises(ConverterError):
            libreoffice.convert(tmp_path / "source.rtf", tmp_path / "output.docx", tmp_path)
        if state in {"wrong_build", "null_office", "small_office"}:
            assert calls == []
