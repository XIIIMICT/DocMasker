"""Construct Office metadata repositories over the shared job database pool."""

from src.config import get_settings
from src.jobs.dependencies import job_repository

from .repository import OfficeRepository
from .storage import OfficeStore


def office_repository() -> OfficeRepository:
    """Return a lightweight repository using the process-wide PostgreSQL pool."""
    return OfficeRepository(job_repository().engine)


def office_store() -> OfficeStore:
    """Return a private artifact-store handle rooted in the jobs volume."""
    return OfficeStore(get_settings().jobs_dir)
