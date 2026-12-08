"""Synthetic scan for independent numeric table rows and a real format match."""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def generate(root: Path, font: str) -> None:
    root.mkdir(exist_ok=True, parents=True)
    image = Image.new("RGB", (1654, 2339), "white")
    draw = ImageDraw.Draw(image)
    face = ImageFont.truetype(font, 32)
    draw.text((100, 130), "СИНТЕТИЧЕСКАЯ ПРОВЕРКА ГРАНИЦ СТРОК", font=face, fill="black")
    draw.text((100, 215), "Числа ниже не являются паспортом.", font=face, fill="black")
    for top, ruled in ((360, True), (700, False)):
        draw.text((110, top - 60), "Показатель", font=face, fill="black")
        draw.text((690, top - 60), "Значение", font=face, fill="black")
        if ruled:
            for x in (100, 650, 1150):
                draw.line((x, top - 75, x, top + 110), fill="black", width=2)
            for y in (top - 75, top - 15, top + 37, top + 81, top + 110):
                draw.line((100, y, 1150, y), fill="black", width=2)
        for offset, label, value in ((0, "Позиция А", "8520"), (44, "Позиция Б", "766200,5")):
            draw.text((110, top + offset), label, font=face, fill="black")
            draw.text((1100, top + offset), value, anchor="ra", font=face, fill="black")
    draw.text((100, 1100), "Контрольный паспорт РФ: 00 01 000001", font=face, fill="black")
    image.save(root / "row-boundaries.png")
    image.save(root / "row-boundaries.pdf", resolution=200)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--font", required=True)
    args = parser.parse_args()
    generate(args.root, args.font)
