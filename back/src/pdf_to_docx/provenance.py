"""Immutable page-local OCR word provenance; never infer coordinates from text length."""

from src.pdf_ocr.geometry import Word, bounds, intersect
from src.pdf_ocr.money import rows


def paragraph(line: list[Word], indices: dict[int, int], *, uncertain: bool = False) -> dict:
    return {
        "kind": "paragraph",
        "text": " ".join(word.text for word in line),
        "source_box": bounds(line, padding=0),
        "word_ids": [indices[id(word)] for word in line],
        "placement_status": "unresolved" if uncertain else "mapped",
    }


def word_snapshot(words: list[Word], original: list[Word]) -> list[dict]:
    """Keep the pre-cell-retry words separately and expose refinement ancestry."""
    original_indices = {id(word): index for index, word in enumerate(original)}
    return [
        {
            "id": index,
            "text": word.text,
            "box": [word.x, word.y, word.x + word.width, word.y + word.height],
            "confidence": word.confidence,
            "original_ids": [original_indices[id(word)]]
            if id(word) in original_indices
            else [i for i, source in enumerate(original) if intersect(bounds([word], 0), bounds([source], 0)) > 0],
        }
        for index, word in enumerate(words)
    ]


def attach_paragraphs(blocks: list[dict], words: list[Word]) -> list[dict]:
    """Attach an exact spatial line, resolving equal lines independently in reading order."""
    indices = {id(word): index for index, word in enumerate(words)}
    owned = {
        identifier
        for block in blocks
        if block["kind"] == "table"
        for cell in block.get("source_cells", [])
        for identifier in cell["word_ids"]
    }
    available = rows([word for index, word in enumerate(words) if index not in owned])
    for block in blocks:
        if block["kind"] != "paragraph":
            continue
        line = next((line for line in available if " ".join(w.text for w in line) == block["text"]), None)
        if line is not None:
            available.remove(line)
            block.update(paragraph(line, indices))
        else:
            block["placement_status"] = "unresolved"
    return blocks
