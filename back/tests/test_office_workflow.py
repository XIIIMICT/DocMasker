"""One owner-scoped Office workflow through the queue and artifact endpoints."""

from __future__ import annotations

import json
import uuid
from typing import TYPE_CHECKING, Literal

import pytest
from httpx2 import ASGITransport, AsyncClient
from sqlalchemy import text
from test_docx import _build_docx
from test_jobs_worker import _run, env, worker  # noqa: F401 - pytest fixtures

from src.auth.identity import UserIdentity, require_authenticated_user
from src.jobs.dependencies import artifact_store, job_repository
from src.main import app
from src.masking.profiles import SnapshotRequest, snapshot
from src.office.dependencies import office_repository, office_store
lazy from src.config import Settings

if TYPE_CHECKING:
    from src.jobs.worker import Worker


@pytest.fixture
def office_settings(env: Settings, monkeypatch: pytest.MonkeyPatch) -> Settings:  # noqa: F811
    import src.office.dependencies as office_deps
    import src.office.service as office_service

    monkeypatch.setattr(office_deps, "get_settings", lambda: env)
    monkeypatch.setattr(office_service, "get_settings", lambda: env)
    return env


def selection(kind: Literal["docx", "xlsx"] = "docx") -> str:
    value = snapshot(
        SnapshotRequest(
            format=kind,
            profile_id="ai",
            profile_version=2,
            registry_version=1,
            attribute_ids=["person", "phone"],
        )
    )
    return json.dumps(value, ensure_ascii=False)


async def test_docx_review_confirmation_and_exact_recovery(
    office_settings: Settings,
    worker: Worker,  # noqa: F811
) -> None:
    source = _build_docx()
    origin = {"Origin": office_settings.auth_app_origin}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/office/documents",
            headers=origin,
            data={"profile_snapshot": selection()},
            files={"file": ("sample.docx", source)},
        )
        assert response.status_code == 202
        document = response.json()
        identifier = document["id"]
        row = office_repository().get(identifier, "test-subject")
        job_id = str(row["review_job_id"])
        assert (await client.get(f"/api/jobs/{job_id}/result")).status_code == 404
        assert _run(worker, office_settings, job_id).status == "succeeded"

        response = await client.get(f"/api/office/documents/{identifier}")
        assert response.status_code == 200
        document = response.json()
        assert document["state"] == "ready"
        assert document["review"]["analysis"]["format"] == "docx"
        proposals = document["review"]["proposals"]
        assert proposals
        decisions = [{"id": item["id"], "accepted": True} for item in proposals]
        response = await client.patch(
            f"/api/office/documents/{identifier}",
            headers=origin,
            json={"revision": document["revision"], "decisions": decisions},
        )
        assert response.status_code == 200
        edited = response.json()
        assert edited["revision"] == 2

        response = await client.post(
            f"/api/office/documents/{identifier}/confirm",
            headers=origin,
            json={"revision": 2},
        )
        assert response.status_code == 202
        row = office_repository().get(identifier, "test-subject")
        job_id = str(row["confirm_job_id"])
        assert _run(worker, office_settings, job_id).status == "succeeded"
        response = await client.get(f"/api/office/documents/{identifier}")
        assert response.json()["state"] == "confirmed"

        result = await client.get(f"/api/office/documents/{identifier}/artifacts/result")
        keys = await client.get(f"/api/office/documents/{identifier}/artifacts/keys")
        assert result.status_code == keys.status_code == 200
        assert source != result.content
        recovered = await client.post(
            "/api/office/recover",
            headers=origin,
            files={"file": ("result.docx", result.content), "keys": ("keys.yaml", keys.content)},
        )
        assert recovered.status_code == 200
        assert recovered.content == source
        substituted = await client.post(
            "/api/office/recover",
            headers=origin,
            files={"file": ("result.docx", result.content + b"x"), "keys": ("keys.yaml", keys.content)},
        )
        assert substituted.status_code == 422
        stale = await client.patch(
            f"/api/office/documents/{identifier}",
            headers=origin,
            json={"revision": 1, "decisions": decisions},
        )
        assert stale.status_code == 409
        edited = await client.patch(
            f"/api/office/documents/{identifier}",
            headers=origin,
            json={"revision": 2, "decisions": decisions},
        )
        assert edited.status_code == 200
        assert (await client.get(f"/api/office/documents/{identifier}/artifacts/result")).status_code == 409


async def test_office_access_is_owner_scoped(office_settings: Settings, worker: Worker) -> None:  # noqa: F811
    origin = {"Origin": office_settings.auth_app_origin}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/office/documents",
            headers=origin,
            data={"profile_snapshot": selection()},
            files={"file": ("sample.docx", _build_docx())},
        )
        assert response.status_code == 202
        identifier = response.json()["id"]
        original_override = app.dependency_overrides[require_authenticated_user]

        async def other_user() -> UserIdentity:
            return UserIdentity(
                email="other@example.test",
                name="Other User",
                sub="other-subject",
                issuer="http://keycloak.test/realms/docmasker",
                preferred_username="other",
                given_name=None,
                family_name=None,
                email_verified=True,
            )

        app.dependency_overrides[require_authenticated_user] = other_user
        try:
            assert (await client.get(f"/api/office/documents/{identifier}")).status_code == 404
            assert (await client.delete(f"/api/office/documents/{identifier}", headers=origin)).status_code == 404
            assert (await client.get(f"/api/office/documents/{identifier}/artifacts/result")).status_code == 404
        finally:
            app.dependency_overrides[require_authenticated_user] = original_override


async def test_expiry_revokes_running_review_then_removes_its_artifacts(
    office_settings: Settings,
    worker: Worker,  # noqa: F811
) -> None:
    origin = {"Origin": office_settings.auth_app_origin}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/office/documents",
            headers=origin,
            data={"profile_snapshot": selection()},
            files={"file": ("sample.docx", _build_docx())},
        )
        assert response.status_code == 202
        identifier = response.json()["id"]
        row = office_repository().get(identifier, "test-subject")
        job_id = str(row["review_job_id"])
        claim = job_repository().claim_with_owner(lease_seconds=30, concurrency=1)
        assert claim is not None
        assert claim[0].id == job_id
        with job_repository().engine.begin() as connection:
            connection.execute(
                text("UPDATE office_reviews SET expires_at=now() - interval '1 second' WHERE id=:id"),
                {"id": uuid.UUID(identifier)},
            )

        worker.sweep()
        assert (await client.get(f"/api/office/documents/{identifier}")).status_code == 404
        assert job_repository().get(job_id).status == "cancelling"
        assert office_store().directory(identifier).exists()
        worker.run_one(job_id, claim[1])
        worker.sweep()
        assert not office_store().directory(identifier).exists()
        assert not artifact_store().exists(job_id, "input")
        with job_repository().engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT count(*) FROM office_reviews WHERE id=:id"), {"id": uuid.UUID(identifier)}
                ).scalar_one()
                == 0
            )
