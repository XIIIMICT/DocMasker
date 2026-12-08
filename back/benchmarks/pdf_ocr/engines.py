"""Local OCR adapters for the comparison; Paddle is benchmark-only."""

import os
import re
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

from src.pdf_ocr.geometry import Word


class Tesseract:
    def __init__(self) -> None:
        pass

    def recognize(self, image: Image.Image, *, table: bool):  # noqa: ARG002 - common engine protocol
        from src.pdf_ocr.tesseract import recognize  # noqa: PLC0415 - share the runtime pipeline

        with tempfile.TemporaryDirectory(prefix="ocr-page-") as tmp:
            return recognize(image, Path(tmp) / "raster.png"), []


class Paddle:
    def __init__(self) -> None:
        os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
        os.environ["HF_HUB_OFFLINE"] = "1"
        from paddleocr import PaddleOCR, TableRecognitionPipelineV2  # ty: ignore[import-not-found]  # noqa: PLC0415 - optional benchmark environment only

        common = {
            "text_detection_model_name": "PP-OCRv5_mobile_det",
            "text_recognition_model_name": "cyrillic_PP-OCRv5_mobile_rec",
            "use_doc_orientation_classify": False,
            "use_doc_unwarping": False,
            "device": "cpu",
            "enable_mkldnn": False,
            "cpu_threads": 2,
        }
        self.ocr = PaddleOCR(**common, use_textline_orientation=False, return_word_box=True)
        self.table = TableRecognitionPipelineV2(
            **common,
            layout_detection_model_name="PicoDet_layout_1x_table",
            wired_table_structure_recognition_model_name="SLANet_plus",
        )

    def recognize(self, image: Image.Image, *, table: bool):
        array = np.asarray(image)[:, :, ::-1].copy()
        result = next(iter(self.ocr.predict(array)))
        words = []
        if result.get("text_word_boxes") is not None:
            for native, texts, boxes, score, line_box in zip(
                result["rec_texts"],
                result["text_word"],
                result["text_word_boxes"],
                result["rec_scores"],
                result["rec_boxes"],
                strict=False,
            ):
                # Paddle splits commas/signs into separate CTC groups. Preserve
                # the exact recognized line, rather than inserting new spaces.
                if "".join(texts) != native:
                    x1, y1, x2, y2 = line_box
                    words.append(Word(native, float(x1), float(y1), float(x2 - x1), float(y2 - y1), float(score) * 100))
                    continue
                spans = []
                offset = 0
                for text, box in zip(texts, boxes, strict=False):
                    spans.append((offset, offset + len(text), box))
                    offset += len(text)
                for token in re.finditer(r"\S+", native):
                    hits = [b for start, end, b in spans if start < token.end() and token.start() < end]
                    if not hits:
                        continue
                    x1 = min(b[0] for b in hits)
                    y1 = min(b[1] for b in hits)
                    x2 = max(b[2] for b in hits)
                    y2 = max(b[3] for b in hits)
                    words.append(
                        Word(token.group(), float(x1), float(y1), float(x2 - x1), float(y2 - y1), float(score) * 100)
                    )
        else:
            for text, box, score in zip(result["rec_texts"], result["rec_boxes"], result["rec_scores"], strict=False):
                x1, y1, x2, y2 = box
                words.append(Word(str(text), float(x1), float(y1), float(x2 - x1), float(y2 - y1), float(score) * 100))
        cells = []
        if table:
            structured = next(iter(self.table.predict(array, overall_ocr_res=result, use_ocr_model=False)))
            for item in structured.get("table_res_list", []):
                local_cells = []
                for cell in item.get("cell_box_list", []):
                    pairs = np.asarray(cell).reshape(-1, 2)
                    local_cells.append(
                        [
                            float(pairs[:, 0].min()),
                            float(pairs[:, 1].min()),
                            float(pairs[:, 0].max()),
                            float(pairs[:, 1].max()),
                        ]
                    )
                cells.extend(local_cells)
                # Use the table pipeline's OCR-to-cell mapping, rather than
                # throwing away its structured output after recognition.
                mapped = item.get("table_ocr_pred", {})
                if local_cells and mapped.get("rec_texts"):
                    left = min(b[0] for b in local_cells)
                    top = min(b[1] for b in local_cells)
                    right = max(b[2] for b in local_cells)
                    bottom = max(b[3] for b in local_cells)
                    words = [w for w in words if not (left <= w.center[0] <= right and top <= w.center[1] <= bottom)]
                    for text, box, score in zip(
                        mapped["rec_texts"], mapped["rec_boxes"], mapped["rec_scores"], strict=False
                    ):
                        x1, y1, x2, y2 = box
                        words.append(
                            Word(str(text), float(x1), float(y1), float(x2 - x1), float(y2 - y1), float(score) * 100)
                        )
        return words, cells
