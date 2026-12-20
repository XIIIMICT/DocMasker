"""
Pinned stable LibreOfficeKit C ABI, used only inside the parser sandbox.

The kit disables the desktop IPC thread internally. No socket permission or
shared /tmp directory is needed, unlike the desktop command-line launcher.
Only the stable prefix of the versioned C function tables is consumed.
"""

from __future__ import annotations

import ctypes
from pathlib import Path


class ConverterError(ValueError):
    """Fixed safe converter failure; no converter diagnostics leave the child."""


class _OfficeClass(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_size_t),
        ("destroy", ctypes.c_void_p),
        ("load", ctypes.c_void_p),
        ("error", ctypes.c_void_p),
        ("load_options", ctypes.c_void_p),
    ]


class _Office(ctypes.Structure):
    _fields_ = [("table", ctypes.POINTER(_OfficeClass))]


class _DocumentClass(ctypes.Structure):
    _fields_ = [("size", ctypes.c_size_t), ("destroy", ctypes.c_void_p), ("save", ctypes.c_void_p)]


class _Document(ctypes.Structure):
    _fields_ = [("table", ctypes.POINTER(_DocumentClass))]


def convert(input_path: Path, output_path: Path, profile: Path) -> None:
    program = Path("/opt/libreoffice26.8/program")
    # Both publisher-verified archives use this exact 26.8.2.2 source build.
    if "buildid=9dea406ab7695df6325b11b0e19fdca8db4b7276\n" not in (program / "versionrc").read_text():
        raise ConverterError
    library = ctypes.CDLL(str(program / "libmergedlo.so"), mode=ctypes.RTLD_GLOBAL)
    hook = library.libreofficekit_hook_2
    hook.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
    hook.restype = ctypes.POINTER(_Office)
    office = hook(str(program).encode(), profile.as_uri().encode())
    if not office or office.contents.table.contents.size < ctypes.sizeof(_OfficeClass):
        raise ConverterError
    api = office.contents.table.contents
    load = ctypes.CFUNCTYPE(ctypes.POINTER(_Document), ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p)(
        api.load_options
    )
    # The pinned kit defaults to NEVER_EXECUTE unless its explicit EnableMacros
    # filter option is requested. Never pass that option.
    document = load(office, input_path.as_uri().encode(), b"")
    if not document or document.contents.table.contents.size < ctypes.sizeof(_DocumentClass):
        raise ConverterError
    save = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p)(
        document.contents.table.contents.save
    )
    if save(document, output_path.as_uri().encode(), b"docx", None) != 1:
        raise ConverterError
    # Native threads belong to this one-shot child. It closes all outputs then
    # exits via os._exit; the supervisor also kills the process group. Never
    # unload the live C++ runtime during Python interpreter teardown.
