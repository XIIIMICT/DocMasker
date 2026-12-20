"""Decode only inside the isolated Office child. No raster leaves this job."""

import io
import subprocess
import tempfile
import zlib
from pathlib import Path

from PIL import Image

from src.masking.rtf_extensions import RasterOCR, TextLayer
lazy from src.masking.rtf_picture import Picture


class LocalOCR:
    def recognize(self, *, rgb: bytes, width: int, height: int) -> tuple[TextLayer, ...]:
        with tempfile.TemporaryDirectory() as folder, Image.frombytes("RGB", (width, height), rgb) as image:
            target = Path(folder) / "raster.png"
            image.save(target, format="PNG")
            try:
                result = subprocess.run(  # noqa: S603 - immutable system executable, fixed flags
                    ["/usr/bin/tesseract", str(target), "stdout", "-l", "rus+eng", "--psm", "6"],
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                    timeout=8,
                )
            except subprocess.SubprocessError as error:
                raise ValueError from error
            return (TextLayer("body", None, result.stdout.decode("utf-8")),)


def _check_png(raw: bytes) -> None:
    if (
        len(raw) < 33
        or not raw.startswith(b"\x89PNG\r\n\x1a\n")
        or raw[8:16] != b"\x00\x00\x00\rIHDR"
        or raw[24] != 8
        or raw[25] not in (0, 2)
        or raw[26:29] != bytes(3)
    ):
        raise ValueError
    width, height = int.from_bytes(raw[16:20]), int.from_bytes(raw[20:24])
    _check_size(width, height)
    limit = (width * (1 if raw[25] == 0 else 3) + 1) * height
    decoder = zlib.decompressobj()
    pos = 8
    for _ in range(1024):
        size = int.from_bytes(raw[pos : pos + 4])
        end = pos + 8 + size
        kind = raw[pos + 4 : pos + 8]
        if end + 4 > len(raw) or zlib.crc32(raw[pos + 4 : end]) != int.from_bytes(raw[end : end + 4]):
            raise ValueError
        if kind == b"IEND" and not size and end + 4 == len(raw) and decoder.eof and limit == 0:
            return
        if kind == b"IDAT":
            limit -= len(decoder.decompress(raw[pos + 8 : end], limit + 1))
            if limit < 0 or decoder.unused_data:
                raise ValueError
        elif pos != 8:
            raise ValueError
        pos = end + 4
    raise ValueError


def _check_jpeg(raw: bytes) -> None:
    """Single baseline scan; reject EXIF, ICC, comments and secondary images."""
    if not raw.startswith(b"\xff\xd8") or not raw.endswith(b"\xff\xd9"):
        raise ValueError
    pos = 2
    frame = False
    for _ in range(64):
        if pos + 4 > len(raw) or raw[pos] != 255:
            raise ValueError
        tag = raw[pos + 1]
        size = int.from_bytes(raw[pos + 2 : pos + 4])
        end = pos + 2 + size
        if size < 2 or end > len(raw) - 2:
            raise ValueError
        if tag == 0xC0 and not frame and size >= 8:
            _check_size(int.from_bytes(raw[pos + 7 : pos + 9]), int.from_bytes(raw[pos + 5 : pos + 7]))
            frame = True
        elif tag == 0xDA and frame:
            if end >= len(raw) - 2 or b"\xff" in raw[end:-2].replace(b"\xff\x00", b""):
                raise ValueError
            return
        elif tag == 0xE0 and pos == 2 and size == 16 and raw[4 + pos : 9 + pos] == b"JFIF\x00":
            pass
        elif tag not in (0xDB, 0xC4):
            raise ValueError
        pos = end
    raise ValueError


def _check_size(width: int, height: int) -> None:
    if not (0 < width <= 4096 and 0 < height <= 4096 and width * height <= 4_000_000):
        raise ValueError


def inspect_pictures(pictures: tuple[Picture, ...], ocr: RasterOCR) -> None:
    remaining = 8_000_000
    for picture in pictures:
        raw = picture.payload
        if picture.codec == "PNG":
            _check_png(raw)
        else:
            _check_jpeg(raw)
        with Image.open(io.BytesIO(raw), formats=[picture.codec]) as image:
            width, height = image.size
            _check_size(width, height)
            remaining -= width * height
            if remaining < 0 or image.mode not in ("L", "RGB") or image.info.get("progressive"):
                raise ValueError
            rgb = image.convert("RGB").tobytes()
        # Even empty/low-confidence OCR never authorizes retaining pixels.
        layers = ocr.recognize(rgb=rgb, width=width, height=height)
        if sum(len(layer.text) for layer in layers) > 32768:
            raise ValueError
