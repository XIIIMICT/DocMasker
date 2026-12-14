"""Synthetic raster privacy, refusal before conversion, and capsule recovery."""

import io
import os
import zipfile
import zlib

import pytest
from PIL import Image, ImageDraw
from test_office_docx import decisions, supported_docx

from src.masking.rtf_extensions import TextLayer
from src.masking.rtf_input import RtfInputError
from src.office import rtf, rtf_raster
from src.office.docx import OfficeContentError, confirm, review
from src.office.recovery import ServerKeys, restore_original, seal_original, seal_pair


def image_bytes(codec="PNG", width=420, **kwargs: object):
    out = io.BytesIO()
    image = Image.new("RGB", (width, 60), "white")
    ImageDraw.Draw(image).text((5, 10), "Ivan Petrov 150 000 RUB", fill="black")
    image.save(out, codec, **kwargs)
    return out.getvalue()


def group(data, codec="PNG"):
    return rb"{\pict" + b"\\" + codec.lower().encode() + rb"blip\picw420\pich60 " + data.hex().encode() + b"}"


def wrap(body):
    return rb"{\rtf1\ansi probe@example.org " + body + b"}"


@pytest.mark.parametrize("codec", ["PNG", "JPEG"])
def test_raster_projection_and_capsule(codec, monkeypatch, tmp_path):
    payload = image_bytes(codec)
    picture = group(payload, codec)
    source = wrap(rb"{\*\shppict" + picture + b"}" if codec == "JPEG" else picture)
    seen = []

    def recognize(self, *, rgb, width, height) -> tuple[TextLayer, ...]:
        assert (width, height, len(rgb)) == (420, 60, 420 * 60 * 3)
        seen.append(True)
        return (TextLayer("body", None, "Ivan Petrov 150 000 RUB"),)

    def convert(source_path, target, _profile) -> None:
        assert seen == [True]
        assert source_path.read_bytes() == wrap(b"{[RTF_IMAGE_1]}")
        target.write_bytes(supported_docx("probe@example.org [RTF_IMAGE_1]"))

    monkeypatch.setattr(rtf_raster.LocalOCR, "recognize", recognize)
    monkeypatch.setattr(rtf, "CONVERTER", rtf.Path(__file__))
    monkeypatch.setattr(rtf, "convert_with_kit", convert)
    doc = rtf.convert(source, tmp_path)
    result, mapping, binding = confirm(
        doc, decisions(review(doc, ["email"])), ["email"], allow_no_matches=False, converter=rtf.VERSION
    )
    for blob in (doc, result):
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            xml = b"".join(archive.read(k) for k in archive.namelist())
            assert b"[RTF_IMAGE_1]" in xml
            assert payload not in xml
            assert b"Petrov" not in xml
    keys = ServerKeys("synthetic", {"synthetic": os.urandom(32)})
    capsule = seal_original(
        source, result, mapping, "rtf", keys, engine=binding["engine"], converter=binding["converter"]
    )
    assert restore_original(result, capsule, keys) == (source, "rtf")
    assert restore_original(result, seal_pair(source, result, "rtf")) == (source, "rtf")


@pytest.mark.parametrize(
    "body",
    [
        rb"{\object{\objdata " + group(image_bytes()) + b"}}",
        group(image_bytes()) + rb"{\object bad}",
        rb"{\pict\pngblip 0}",
        rb"{\pict\pngblip \bin1 X}",
        rb"{\*\shppict" + group(image_bytes()) + b"x}",
        group(image_bytes()) * 5,
    ],
)
def test_preflight_refuses_before_raster(body, tmp_path, monkeypatch):
    monkeypatch.setattr(rtf_raster, "inspect_pictures", lambda *_: pytest.fail("decoder invoked"))
    with pytest.raises(RtfInputError):
        rtf.convert(wrap(body), tmp_path)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    ("payload", "codec"),
    [
        (image_bytes(width=4097), "PNG"),
        (image_bytes("JPEG", 4097), "JPEG"),
        (image_bytes(), "JPEG"),
        (image_bytes("JPEG"), "PNG"),
        (image_bytes() + b"tail", "PNG"),
        (image_bytes()[:-2], "PNG"),
        (image_bytes("JPEG", progressive=True), "JPEG"),
        (image_bytes("JPEG", exif=b"Exif\0\0bad"), "JPEG"),
    ],
)
def test_invalid_bitmap(payload, codec, tmp_path, monkeypatch):
    monkeypatch.setattr(rtf, "CONVERTER", rtf.Path(__file__))
    monkeypatch.setattr(rtf_raster.LocalOCR, "recognize", lambda *_a, **_k: pytest.fail("OCR invoked"))
    with pytest.raises(OfficeContentError):
        rtf.convert(wrap(group(payload, codec)), tmp_path)
    assert not list(tmp_path.iterdir())


def test_ocr_failure_is_terminal(tmp_path, monkeypatch):
    def offline(*_args: object) -> None:
        raise TimeoutError

    monkeypatch.setattr(rtf, "CONVERTER", rtf.Path(__file__))
    monkeypatch.setattr(rtf_raster, "_ocr", offline)
    with pytest.raises(OfficeContentError):
        rtf.convert(wrap(group(image_bytes())), tmp_path)
    assert not list(tmp_path.iterdir())


def test_png_expanding_beyond_declared_scanlines():
    original = image_bytes()
    compressed = zlib.compress(bytes(2_000_000))
    chunk = b"IDAT" + compressed
    payload = original[:33] + len(compressed).to_bytes(4) + chunk + zlib.crc32(chunk).to_bytes(4) + original[-12:]
    with pytest.raises(ValueError, match=r"^$"):
        rtf_raster._check_png(payload)
