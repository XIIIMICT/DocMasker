"""
Durable job records and phases (ADR-0002; PostgreSQL substrate ADR-0003).

A job row is metadata only: op/files/keys are NEVER stored in the DB or
logged. Input and result artifacts live as files on a private volume keyed by
the opaque job id. Statuses and phases are safe to expose to the client.
"""

from dataclasses import dataclass, field
from time import time
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from src.jobs.physical import PhysicalGuard

JobKind = Literal[
    "mask_text",
    "mask_file",
    "unmask_text",
    "unmask_file",
    "review_docx",
    "apply_review",
    "review_xlsx",
    "review_pdf",
    "review_pdf_docx",
    "apply_pdf",
    "restore_pdf",
    "office_review",
    "office_confirm",
    "restore_original",
    "office_batch",
]
JobStatus = Literal["staging", "queued", "running", "cancelling", "succeeded", "failed", "cancelled", "expired"]
JobPhase = Literal["queued", "validation", "detection", "rewrite", "archive", "completed", "cancelled"]

#: Phases in execution order, for a coarse progress display.
PHASE_ORDER: tuple[JobPhase, ...] = ("queued", "validation", "detection", "rewrite", "archive", "completed")

_ACTIVE_STATUSES: frozenset[JobStatus] = frozenset({"staging", "queued", "running", "cancelling"})
_TERMINAL_STATUSES: frozenset[JobStatus] = frozenset({"succeeded", "failed", "cancelled", "expired"})


@dataclass(frozen=True, slots=True)
class Claim:
    """Ownership credentials returned by an atomic claim (fencing)."""

    worker_id: str
    lease_token: str
    lease_until: float
    cancel_requested: bool = False
    guard: PhysicalGuard | None = field(default=None, compare=False, repr=False)


@dataclass(frozen=True, slots=True)
class Job:
    """One durable job row (no PII, no keys, no file contents)."""

    id: str
    kind: JobKind
    status: JobStatus
    phase: JobPhase
    progress: int
    attempt: int
    error_code: str | None
    created_at: float
    updated_at: float
    lease_until: float | None
    expires_at: float
    result_key: str | None
    #: Ownership of the *current* claim; empty for non-running rows.
    worker_id: str | None = None
    lease_token: str | None = None
    cancel_requested: bool = False
    max_attempts: int = 3
    input_artifact: str | None = None
    cache_key: str | None = None
    finished_at: float | None = None
    owner_id: str | None = None
    processing_policy: dict[str, str | int] | None = None

    @property
    def is_active(self) -> bool:
        """Whether the job still occupies a queue/worker slot."""
        return self.status in _ACTIVE_STATUSES

    @property
    def is_terminal(self) -> bool:
        """Whether no further execution will happen for the job."""
        return self.status in _TERMINAL_STATUSES

    @property
    def has_result(self) -> bool:
        """Whether the job can still expose its published result."""
        return self.status == "succeeded" and self.result_key is not None and time() < self.expires_at
