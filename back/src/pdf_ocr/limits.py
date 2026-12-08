"""Conservative, explicit limits for the local scanned-PDF MVP."""

DPI = 200
MAX_UPLOAD_BYTES = 25 * 1024**2
MAX_PAGES = 40
MAX_PAGE_PIXELS = 10_000_000
MAX_JOB_SECONDS = 600
OCR_PAGE_SECONDS = 45
MAX_RSS_BYTES = 768 * 1024**2
MAX_ARTIFACT_BYTES = 128 * 1024**2
MAX_CANDIDATES = 5000
PIPELINE_VERSION = "pdf-raster-entities-v3"


class PdfReviewError(ValueError):
    """Value-free classified failure; raw native errors never leave this area."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code
