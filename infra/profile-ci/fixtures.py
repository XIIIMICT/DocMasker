"""Generate disposable synthetic documents in the native CI image."""

import io
import sys
import zipfile

from docx import Document
from lxml import etree
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont


def docx_fixture() -> bytes:
    document = Document()
    document.add_paragraph("Учебный договор. Иван Петров. Почта qa@example.invalid.")
    source = io.BytesIO()
    document.save(source)
    result = io.BytesIO()
    # python-docx includes unused bibliography customXml in its default template.
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED) as clean:
        for name in original.namelist():
            if name.startswith("customXml/"):
                continue
            data = original.read(name)
            if name.endswith(".rels") or name == "[Content_Types].xml":
                root = etree.fromstring(data)
                for child in list(root):
                    if "customXml" in child.get("Target", "") + child.get("PartName", ""):
                        root.remove(child)
                data = etree.tostring(root)
            clean.writestr(name, data)
    return result.getvalue()


def workbook_fixtures() -> tuple[bytes, bytes]:
    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.append(["Учебная запись", "Иван Петров", "qa@example.invalid"])
    second = book.create_sheet("Учебный лист")
    second.append(["Вторая запись", "qa@example.invalid"])
    source = io.BytesIO()
    book.save(source)
    macro = io.BytesIO()
    types = "[Content_Types].xml"
    rels = "xl/_rels/workbook.xml.rels"
    with zipfile.ZipFile(source) as regular, zipfile.ZipFile(macro, "w", zipfile.ZIP_DEFLATED) as package:
        for name in regular.namelist():
            data = regular.read(name)
            if name == types:
                data = data.replace(
                    b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                    b"application/vnd.ms-excel.sheet.macroEnabled.main+xml",
                ).replace(
                    b"</Types>",
                    b'<Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>',
                )
            elif name == rels:
                data = data.replace(
                    b"</Relationships>",
                    b'<Relationship Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject"'
                    b' Target="vbaProject.bin" Id="rId9000"/></Relationships>',
                )
            package.writestr(name, data)
        # Import treats VBA as opaque. An inert marker verifies both the stripping and the exact recovery.
        package.writestr("xl/vbaProject.bin", b"SYNTHETIC_NONEXECUTABLE_MACRO_CANARY")
    return source.getvalue(), macro.getvalue()


font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 52)
picture = Image.new("RGB", (850, 150), "white")
ImageDraw.Draw(picture).text((40, 35), "Иван Петров", font=font, fill="black")
png = io.BytesIO()
picture.save(png, "PNG")
rtf = (
    rb"{\rtf1\ansi Test document. Email: qa@example.invalid.\par"
    rb"{\pict\pngblip\picw850\pich150\picwgoal6375\pichgoal1125 "
    + png.getvalue().hex().encode()
    + b"}}"
)
page = Image.new("RGB", (850, 400), "white")
draw = ImageDraw.Draw(page)
draw.text((44, 60), "Сумма: 12 345,67 руб.", font=font, fill="black")
draw.text((44, 215), "Сумма: 98 765,43 руб.", font=font, fill="black")
pdf = io.BytesIO()
page.save(pdf, "PDF", resolution=100)
xlsx, xlsm = workbook_fixtures()
output = io.BytesIO()
with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as bundle:
    for kind, source in {"docx": docx_fixture(), "xlsx": xlsx, "xlsm": xlsm, "rtf": rtf, "pdf": pdf.getvalue()}.items():
        bundle.writestr(f"synthetic.{kind}", source)
sys.stdout.buffer.write(output.getvalue())
