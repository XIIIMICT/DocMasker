"""Synthetic all-attribute scan; only generated files live outside Git."""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader  # ty: ignore[import-not-found]
from reportlab.pdfgen import canvas  # ty: ignore[import-not-found]


def generate(root: Path, font: str) -> None:
    root.mkdir(exist_ok=True, parents=True)
    image = Image.new("RGB", (1654, 2339), "white")
    draw = ImageDraw.Draw(image)
    face = ImageFont.truetype(font, 36)
    lines = [
        "СИНТЕТИЧЕСКИЙ ТЕСТ ТИПОВ ДАННЫХ",
        "ФИО: Иванов Иван Иванович",
        "Организация: ООО «Тестовая Компания»",
        "СНИЛС: 112-233-445 95",
        "Паспорт РФ: 00 01 000001",
        "Телефон: +7 900 123-45-67",
        "Email: test@example.org",
        "Сайт: https://example.org",
        "Адрес: г. Тестоград, ул. Примерная, д. 10",
        "ИНН: 7707083893",
        "Сумма: 1 250 руб. Ставка НДС 20%.",
        "Повтор ФИО: Иванов Иван Иванович",
    ]
    for row, text in enumerate(lines):
        draw.text((100, 150 + row * 100), text, font=face, fill="black")
    pdf = canvas.Canvas(str(root / "attributes-before.pdf"), pagesize=(1654 * 72 / 200, 2339 * 72 / 200))
    pdf.drawImage(ImageReader(image), 0, 0, width=1654 * 72 / 200, height=2339 * 72 / 200)
    pdf.showPage()
    pdf.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--font", required=True)
    args = parser.parse_args()
    generate(args.root, args.font)
