"""Pydantic schemas for the masking API (Phase 4)."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


class MaskRequest(BaseModel):
    """Incoming text to mask."""

    text: str = Field(min_length=1, description="Source text to mask sensitive information in.")


class MaskedEntity(BaseModel):
    """A single detected sensitive span in the *original* text (internal)."""

    label: str
    text: str
    start: int
    end: int
    score: float


class LabelInfo(BaseModel):
    """One canonical label (id + Russian keys-section title)."""

    id: str
    title: str


class LabelsResponse(BaseModel):
    """The single canonical label catalogue, in output order."""

    schema_version: int
    labels: list[LabelInfo]


class MaskStats(BaseModel):
    """Aggregate counts per label — the client never receives raw entity values."""

    total: int = Field(description="Total masked occurrences across all labels.")
    occurrences_by_label: dict[str, int] = Field(description="Masked occurrence count per label.")
    unique_by_label: dict[str, int] = Field(description="Distinct masked values per label.")


class MaskResponse(BaseModel):
    """
    The masked text, aggregate statistics and the demasking keys (YAML).

    Raw entity spans (original values + offsets) are deliberately not part of
    the response: the UI only needs aggregates, so original PII values are not
    duplicated over the wire (the keys file already carries the originals).
    """

    text: str
    stats: MaskStats
    keys: str = Field(description="Demasking keys as YAML (empty when nothing was masked).")


class ReviewNodeRange(BaseModel):
    node_index: int
    start: int
    end: int


class ReviewSpan(BaseModel):
    start: int = Field(ge=0)
    end: int = Field(gt=0)


class ReviewProposal(BaseModel):
    id: str
    part: str
    category: str
    container_index: int
    paragraph_index: int | None
    container_text: str
    node_ranges: list[ReviewNodeRange]
    label: str
    text: str
    start: int
    end: int
    checksum_valid: bool | None = Field(default=None, description="СНИЛС control-number check; null for other labels.")
    context_found: bool | None = Field(
        default=None, description="Passport context words found within 60 characters; null for other labels."
    )
    detail_kind: str | None = Field(default=None, description="Bank detail subtype, such as БИК or ИНН.")
    dictionary_match: bool = Field(
        default=False, description="The span matches a configured always-mask dictionary rule."
    )
    mask_ranges: list[ReviewSpan] = Field(
        default_factory=list, description="Exact source ranges replaced on acceptance."
    )
    money_reason: str | None = None
    money_role: str | None = None
    money_status: str | None = None
    money_canonical: str | None = None
    money_currency: str | None = None
    money_warning: str | None = None


class ReviewDecision(BaseModel):
    id: str
    part: str
    container_index: int
    label: str
    text: str
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    accepted: bool
    mask_ranges: list[ReviewSpan] = Field(default_factory=list)
    review_kind: Literal["automatic", "manual"] | None = None


class XlsxAssignment(BaseModel):
    """An operator-selected data type for one worksheet row or column."""

    model_config = ConfigDict(extra="forbid")

    sheet: str = Field(min_length=1)
    axis: Literal["row", "column"]
    index: int = Field(strict=True, ge=1)
    label: str = Field(min_length=1)


class XlsxRangeAssignment(BaseModel):
    """An explicit rectangular selection in one worksheet."""

    model_config = ConfigDict(extra="forbid")
    sheet: str = Field(min_length=1)
    axis: Literal["range"]
    top: int = Field(strict=True, ge=1)
    left: int = Field(strict=True, ge=1)
    bottom: int = Field(strict=True, ge=1)
    right: int = Field(strict=True, ge=1)
    label: str = Field(min_length=1)


class XlsxTextAssignment(BaseModel):
    """An exact code-point span in a server-provided cell value."""

    model_config = ConfigDict(extra="forbid")
    sheet: str = Field(min_length=1)
    axis: Literal["text"]
    row: int = Field(strict=True, ge=1)
    column: int = Field(strict=True, ge=1)
    start: int = Field(strict=True, ge=0)
    end: int = Field(strict=True, ge=1)
    value: str = Field(min_length=1, max_length=32767)
    label: str = Field(min_length=1)


class XlsxReviewSearchHit(BaseModel):
    """A case-insensitive text match tied to its source workbook cell."""

    sheet: str = Field(min_length=1)
    cell: str = Field(min_length=1)
    row: int = Field(strict=True, ge=1)
    column: int = Field(strict=True, ge=1)
    value: str = Field(min_length=1, max_length=32767)
    start: int = Field(strict=True, ge=0)
    end: int = Field(strict=True, ge=1)


XlsxReviewAssignment = Annotated[XlsxAssignment | XlsxRangeAssignment | XlsxTextAssignment, Field(discriminator="axis")]


class UnmaskRequest(BaseModel):
    """A masked text plus the keys that restore it."""

    text: str = Field(min_length=1, description="Masked text to restore.")
    keys: str = Field(min_length=1, description="Demasking keys as YAML.")


class UnmaskResponse(BaseModel):
    """The restored text."""

    text: str
