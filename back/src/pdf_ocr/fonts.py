"""Map PDFium's standard sans and mono families to local Cyrillic-capable fonts."""

import atexit
import ctypes
import sys
from collections.abc import Callable
from functools import cache
from pathlib import Path

import pypdfium2.raw as pdfium

LIBERATION_FONTS = Path("/usr/share/fonts/liberation")
_SUBSTITUTES = {
    family + style: substitute
    for family, substitute in ((b"Helvetica", b"Liberation Sans"), (b"Courier", b"Liberation Mono"))
    for style in (b"", b"-Bold", b"-Oblique", b"-BoldOblique")
}


@cache
def configure_linux_fonts() -> bool:
    """Install once in the PDF child before opening a document."""
    if sys.platform != "linux" or not (LIBERATION_FONTS / "LiberationMono-Regular.ttf").is_file():
        return False
    info = pdfium.FPDF_GetDefaultSystemFontInfo()
    if not info:
        return False
    native_map = info.contents.MapFont
    # Copy the function address before replacing the native struct slot.
    original_map = type(native_map)(ctypes.cast(native_map, ctypes.c_void_p).value)

    @type(native_map)
    def map_font(
        provider: ctypes.c_void_p,
        weight: int,
        italic: int,
        charset: int,
        pitch: int,
        face: ctypes.c_char_p,
        exact: ctypes.c_void_p,
    ) -> int | None:
        family = ctypes.string_at(face) if face else b""
        substitute = _SUBSTITUTES.get(family)
        if substitute and (mapped := original_map(provider, weight, italic, charset, pitch, substitute, exact)):
            return mapped
        return original_map(provider, weight, italic, charset, pitch, face, exact)

    info.contents.MapFont = map_font
    pdfium.FPDF_SetSystemFontInfo(info)

    def release(_callback: Callable[..., int | None]) -> None:
        # Keep the Python callback alive until PDFium detaches the native provider.
        pdfium.FPDF_SetSystemFontInfo(None)
        info.contents.MapFont = original_map
        pdfium.FPDF_FreeDefaultSystemFontInfo(info)

    atexit.register(release, map_font)
    return True
