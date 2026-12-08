"""Generate fully labelled synthetic scanner pages outside the repository."""

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader  # ty: ignore[import-not-found]
from reportlab.pdfgen import canvas  # ty: ignore[import-not-found]

from src.pdf_ocr.raster import rotate


def generate(root: Path, font_path: str) -> None:
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    pages = []
    font = ImageFont.truetype(font_path, 30)
    small = ImageFont.truetype(font_path, 25)
    for index in range(24):
        image = Image.new("RGB", (1654, 2339), "white")
        draw = ImageDraw.Draw(image)
        truth = []
        is_table = index < 16
        color = (155, 155, 155) if index % 6 == 4 else (25, 25, 25)

        def text(
            x, y, value, *, value_number=None, role="money", size=font, draw=draw, color=color, truth=truth
        ) -> None:
            draw.text((x, y), value, font=size, fill=color)
            if value_number is not None:
                truth.append(
                    {
                        "value": value_number,
                        "role": role,
                        "box": list(draw.textbbox((x, y), value, font=size)),
                        "required": True,
                    }
                )

        text(100, 110, "СИНТЕТИЧЕСКАЯ СМЕТА" if is_table else "СИНТЕТИЧЕСКИЙ ДОГОВОР")
        text(100, 175, "Договор № 1250 от 12.05.2026. Ставка НДС 20%.")
        text(100, 235, "Контроль: количество 20, артикул 1250. Данные вымышлены.", size=small)
        if is_table:
            xs = [80, 265, 470, 800, 1020, 1270, 1570]
            top = 390
            if index % 4 == 1:
                draw.rectangle((xs[2], top - 70, xs[-1], top), outline=color, width=2)
                text(xs[2] + 10, top - 60, "Денежный расчёт: объединённый заголовок", size=small)
            labels = ["Артикул", "Количество", "Цена без НДС,\nруб.", "НДС, %", "НДС, руб.", "Итого, руб."]
            for x in xs:
                draw.line((x, top, x, top + 520), fill=color, width=2)
            for y in [top, top + 120, top + 220, top + 320, top + 420, top + 520]:
                draw.line((xs[0], y, xs[-1], y), fill=color, width=2)
            for x, label in zip(xs, labels, strict=False):
                text(x + 10, top + 20, label, size=small)
            amounts = [
                ("1 250,00", "1250", "250,00", "250", "1 500,00", "1500"),
                ("426,00", "426", "85,20", "85.20", "511,20", "511.20"),
                ("-1 250,75", "-1250.75", "-250,15", "-250.15", "-1 500,90", "-1500.90"),
                ("0,00", "0", "0,00", "0", "0,00", "0"),
            ]
            for row, values in enumerate(amounts):
                y = top + 145 + row * 100
                text(xs[0] + 10, y, "1250", size=small)
                text(xs[1] + 10, y, "20", size=small)
                text(xs[2] + 10, y, values[0], value_number=values[1], role="unit_price", size=small)
                text(xs[3] + 10, y, "20%", size=small)
                text(xs[4] + 10, y, values[2], value_number=values[3], role="vat_amount", size=small)
                text(xs[5] + 10, y, values[4], value_number=values[5], role="total", size=small)
            text(100, 1070, "Цена:")
            text(230, 1070, "1 250 руб.", value_number="1250", role="unit_price")
            text(100, 1150, "Цена:")
            text(230, 1150, "1 250 ₽", value_number="1250", role="unit_price")
        else:
            entries = [
                ("Цена:", "1 250 руб.", "1250", "unit_price"),
                ("Цена:", "1 250 ₽", "1250", "unit_price"),
                ("Сумма:", "−1 250 руб. 75 коп.", "-1250.75", "money"),
                ("В том числе НДС 20%:", "250 руб.", "250", "vat_amount"),
                ("Итого:", "1 500 руб.", "1500", "total"),
                ("Сумма:", "одна тысяча двести пятьдесят рублей", "1250", "money"),
            ]
            for row, (label, value, number, role) in enumerate(entries):
                y = 390 + row * 140
                text(100, y, label, size=small)
                text(570, y, value, value_number=number, role=role, size=small)
            text(100, 1450, "Количество 20. Номер счёта 1250. Дата 2026-05-12.")
        text(100, 1840, "Подпись: ___________________   Место синтетической печати", size=small)
        angle = 90 if index in [3, 11, 19] else (-2 if index % 6 == 2 else (1.5 if index % 6 == 5 else 0))
        image, boxes = rotate(image, angle, [t["box"] for t in truth])
        for t, b in zip(truth, boxes, strict=False):
            t["box"] = b
        page_id = f"synthetic-{index + 1:02}"
        image.save(root / (page_id + ".png"))
        pdf = canvas.Canvas(str(root / (page_id + ".pdf")), pagesize=(image.width * 72 / 200, image.height * 72 / 200))
        pdf.drawImage(ImageReader(image), 0, 0, width=image.width * 72 / 200, height=image.height * 72 / 200)
        pdf.save()
        pages.append(
            {
                "id": page_id,
                "kind": "estimate" if is_table else "contract",
                "truth": truth,
                "angle": angle,
                "width": image.width,
                "height": image.height,
                "fully_labelled": True,
            }
        )
    (root / "truth.json").write_text(json.dumps(pages, ensure_ascii=False, indent=2))
    print("Generated 24 synthetic pages, 16 estimates; exact values and regions recorded.")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("output", type=Path)
    p.add_argument("--font", required=True)
    a = p.parse_args()
    generate(a.output, a.font)
