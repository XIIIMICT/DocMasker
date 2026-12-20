"""Read-only schema contract shared by seed and migration readiness checks."""

import sys
from collections.abc import Iterable
from typing import TextIO

from sqlalchemy import Connection, inspect

REQUIRED_COLUMNS = {
    "users": {"email", "oidc_sub", "theme", "role"},
    "jobs": {"id", "owner_sub", "staging_until", "processing_lane", "processing_policy", "result_artifact"},
    "office_reviews": {
        "id",
        "owner_sub",
        "revision",
        "processing_profile",
        "source_sha256",
        "decisions_sha256",
        "operation_token",
        "operation_started_at",
        "expires_at",
    },
    "office_batches": {"id", "owner_sub", "expires_at", "deleted_at"},
    "pdf_drafts": {"job_id", "owner_sub", "revision", "draft_digest", "updated_at"},
}
REQUIRED_INDEXES = {
    "jobs": {"ix_jobs_owner_queue", "ix_jobs_owner_expiry", "ix_jobs_staging_until", "ix_jobs_processing_lane"},
    "office_reviews": {"ix_office_reviews_owner_expiry", "ix_office_reviews_cleanup"},
    "office_batches": {"ix_office_batches_owner_expiry", "ix_office_batches_cleanup"},
    "pdf_drafts": {"ix_pdf_drafts_owner"},
}


def missing_schema_contract(connection: Connection) -> list[str]:
    """Return missing required columns and indexes without reading row data."""
    inspector = inspect(connection)
    tables = set(inspector.get_table_names())
    missing: list[str] = []
    for table, columns in REQUIRED_COLUMNS.items():
        if table not in tables:
            missing.append(f"table:{table}")
            missing.extend(f"column:{table}.{column}" for column in sorted(columns))
            continue
        present_columns = {column["name"] for column in inspector.get_columns(table)}
        missing.extend(f"column:{table}.{column}" for column in sorted(columns - present_columns))
    for table, indexes in REQUIRED_INDEXES.items():
        if table not in tables:
            missing.extend(f"index:{table}.{index}" for index in sorted(indexes))
            continue
        present_indexes = {index["name"] for index in inspector.get_indexes(table)}
        missing.extend(f"index:{table}.{index}" for index in sorted(indexes - present_indexes))
    return missing


def report_schema_contract(missing: Iterable[str], stream: TextIO | None = None) -> bool:
    """Print a safe schema-only report and return whether the contract is met."""
    output = stream or sys.stdout
    missing_items = set(missing)
    expected = [
        *(f"table:{table}" for table in REQUIRED_COLUMNS),
        *(f"column:{table}.{column}" for table, columns in REQUIRED_COLUMNS.items() for column in columns),
        *(f"index:{table}.{index}" for table, indexes in REQUIRED_INDEXES.items() for index in indexes),
    ]
    for item in sorted(expected):
        output.write(f"{item}: {'MISSING' if item in missing_items else 'PRESENT'}\n")
    if missing_items:
        output.write("Schema contract failed.\n")
        return False
    output.write("Schema contract passed.\n")
    return True
