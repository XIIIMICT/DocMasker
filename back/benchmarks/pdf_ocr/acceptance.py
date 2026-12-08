"""Generate the synthetic three-page browser acceptance package, outside Git."""

import argparse
import io
import json
from pathlib import Path
from typing import Any, cast

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from reportlab.lib.utils import ImageReader  # ty: ignore[import-not-found]
from reportlab.pdfgen import canvas  # ty: ignore[import-not-found]

from src.pdf_ocr.raster import rotate

MARKER = "SYNTHETIC_OLD_OCR_SECRET_486230"


def generate(root: Path, font: str) -> None:
    root.mkdir(parents=True, exist_ok=True)
    pages = []
    boxes = []
    for index in range(3):
        image = Image.new("RGB", (1654, 2339), "white")
        draw = ImageDraw.Draw(image)
        regular = ImageFont.truetype(font, 36)
        draw.text((120, 150), "СИНТЕТИЧЕСКИЙ ДОГОВОР — ПРОВЕРКА PDF", font=regular, fill="black")
        draw.text((120, 250), "Договор № 1250 от 12.05.2026. Ставка НДС 20%.", font=regular, fill="black")
        values = ["Цена 1 250 руб.", "Цена 1 250 руб."] if index == 0 else ["Цена 2 350 руб."]
        targets = []
        for number, text in enumerate(values):
            x, y = 120, 400 + number * 230
            draw.text((x, y), text, font=regular, fill="black")
            b = draw.textbbox((x, y), text, font=regular)
            targets.append(list(b))
        for line in range(12):
            draw.text(
                (120, 1000 + line * 60),
                "Учебный пример. Проверьте сумму по исходному скану.",
                font=regular,
                fill="black",
            )
        if index == 0:
            image, targets = rotate(image, 90, targets)
        pages.append(image)
        boxes.append(targets)
    content = io.BytesIO()
    pdf = canvas.Canvas(content)
    for image in pages:
        width, height = image.width * 72 / 200, image.height * 72 / 200
        pdf.setPageSize((width, height))
        pdf.drawImage(ImageReader(image), 0, 0, width=width, height=height)
        pdf.showPage()
    pdf.save()
    writer = PdfWriter()
    writer.append(PdfReader(io.BytesIO(content.getvalue())))
    writer.add_metadata({"/Title": MARKER, "/Subject": MARKER})
    writer.add_attachment("synthetic.txt", MARKER.encode())
    page = writer.pages[1]
    font_object = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    cast("Any", page["/Resources"])[NameObject("/Font")] = DictionaryObject(
        {NameObject("/Hidden"): writer._add_object(font_object)}  # noqa: SLF001 - synthetic hidden-layer fixture
    )
    content_stream = DecodedStreamObject()
    original_content = page.get_contents()
    assert original_content is not None
    content_stream.set_data(
        original_content.get_data() + f"\nBT /Hidden 10 Tf 3 Tr 20 20 Td ({MARKER}) Tj ET\n".encode()
    )
    page[NameObject("/Contents")] = writer._add_object(content_stream)  # noqa: SLF001
    writer.write(root / "acceptance-before.pdf")
    writer.close()
    (root / "acceptance-regions.private.json").write_text(json.dumps(boxes))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--font", required=True)
    args = parser.parse_args()
    generate(args.root, args.font)
