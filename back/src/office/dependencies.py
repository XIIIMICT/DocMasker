"""Office services reuse the existing pooled PostgreSQL substrate."""

from functools import lru_cache

from src.config import get_settings
from src.jobs.dependencies import job_repository
from src.office.repository import OfficeRepository
from src.office.storage import OfficeStore


@lru_cache(maxsize=1)
def office_repository() -> OfficeRepository:
    return OfficeRepository(job_repository().engine)


@lru_cache(maxsize=1)
def office_store() -> OfficeStore:
    return OfficeStore(get_settings().jobs_dir)
