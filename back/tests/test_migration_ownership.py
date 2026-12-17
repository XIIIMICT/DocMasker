"""A live pre-ownership job stays ownerless through the additive migration chain."""

import uuid

from alembic import command
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from src.scripts.schema_contract import missing_schema_contract
from src.scripts.seed_database import _alembic_config


def test_upgrade_preserves_existing_ownerless_job(pg_url: str) -> None:
    schema = f"dm_migration_{uuid.uuid4().hex}"
    admin = create_engine(pg_url)
    try:
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        target_url = make_url(pg_url).update_query_dict({"options": f"-csearch_path={schema}"})
        config = _alembic_config(target_url.render_as_string(hide_password=False))
        command.upgrade(config, "0002_staging_recovery")

        target = create_engine(target_url)
        job_id = uuid.uuid4()
        try:
            with target.begin() as connection:
                connection.execute(
                    text(
                        "INSERT INTO jobs (id, kind, status, phase, created_at, updated_at) "
                        "VALUES (:id, 'mask_text', 'queued', 'queued', now(), now())"
                    ),
                    {"id": job_id},
                )
            command.upgrade(config, "head")
            with target.connect() as connection:
                row = connection.execute(
                    text("SELECT status, owner_sub FROM jobs WHERE id = :id"), {"id": job_id}
                ).one()
                assert row.status == "queued"
                assert row.owner_sub is None
                assert missing_schema_contract(connection) == []
        finally:
            target.dispose()
    finally:
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        admin.dispose()
