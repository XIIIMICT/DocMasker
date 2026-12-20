"""Real PostgreSQL/HTTP authority with synthetic adapters; OS isolation is tested separately."""

import io
import json
import logging
import tempfile
import uuid
import zipfile
from pathlib import Path

import pytest
from httpx2 import ASGITransport, AsyncClient
from sqlalchemy import func, text, update
from test_office_docx import supported_docx
from test_security_access import security_env, session  # noqa: F401 - shared real-auth fixture

from src.jobs import dependencies as job_deps
from src.jobs.repository import IllegalTransitionError
from src.jobs.schema import jobs as job_rows
from src.jobs.schema import office_reviews
from src.jobs.worker import Worker
from src.main import app
from src.office import batches, dependencies, jobs, router, service
from src.office.batch import extract
from src.office.docx import OfficeContentError, confirm, normalize_docx, review
from src.office.isolated import OfficeNativeError
from src.office.recovery import initialize_keys

pytestmark = pytest.mark.real_security


@pytest.fixture
def office_env(security_env, monkeypatch, tmp_path):  # noqa: F811 - imported pytest fixture
    primary, backup = tmp_path / "primary.json", tmp_path / "backup.json"
    initialize_keys(primary, backup)
    settings = security_env.model_copy(
        update={
            "office_confirmation_enabled": True,
            "original_recovery_enabled": True,
            "office_batch_enabled": True,
            "office_runner_socket": str(tmp_path / "runner.sock"),
            "original_recovery_key_file": str(primary),
            "original_recovery_backup_file": str(backup),
        }
    )
    for module in (dependencies, jobs, router, service, batches):
        monkeypatch.setattr(module, "get_settings", lambda: settings)
    dependencies.office_repository.cache_clear()
    dependencies.office_store.cache_clear()
    repository = dependencies.office_repository()
    with repository.engine.begin() as conn:
        conn.execute(text("TRUNCATE office_reviews, office_batches"))

    def synthetic_adapter(source, request, *, checkpoint, policy=None) -> dict:
        assert policy is None
        checkpoint()
        if request["action"] == "batch":
            with tempfile.TemporaryDirectory() as name:
                path = Path(name)
                (path / "input").write_bytes(source)
                extract(path / "input", path, rtf_enabled=False)
                return {item.name: item.read_bytes() for item in path.iterdir() if item.name != "input"}
        normalized = normalize_docx(source)
        if request["action"] == "review":
            payload = review(normalized, request["selected_types"]) | {"kind": "docx"}
            return {"source.docx": normalized, "review.json": json.dumps(payload).encode()}
        try:
            result, keys, binding = confirm(
                normalized,
                request["decisions"],
                request["selected_types"],
                allow_no_matches=request.get("allow_no_matches") is True,
            )
        except OfficeContentError as error:
            raise OfficeNativeError(str(error)) from None
        return {
            "source.docx": normalized,
            "masked.docx": result,
            "mapping.yaml": keys.encode(),
            "binding.json": json.dumps(binding).encode(),
        }

    monkeypatch.setattr(jobs, "run", synthetic_adapter)
    yield settings
    with repository.engine.begin() as conn:
        conn.execute(text("TRUNCATE office_reviews, office_batches"))
    dependencies.office_repository.cache_clear()
    dependencies.office_store.cache_clear()


def drain(settings, lane="shared"):
    repo, store = job_deps.job_repository(), job_deps.artifact_store()
    worker = Worker(settings, repo, store)
    try:
        for _ in range(10):
            pair = repo.claim_with_owner(lease_seconds=30, concurrency=2, lane=lane)
            if pair is None:
                return
            worker.run_one(pair[0].id, pair[1])
        pytest.fail("Synthetic queue did not drain")
    finally:
        worker._pool.shutdown(wait=True)


async def upload(client, owner, settings, source=None):
    response = await client.post(
        "/api/office/documents",
        files={"file": ("synthetic-private.docx", source or supported_docx())},
        data={"selected_types": '["person"]'},
        headers=owner,
    )
    assert response.status_code == 202
    identifier = response.json()["id"]
    drain(settings)
    ready = await client.get(f"/api/office/documents/{identifier}", headers=owner)
    assert ready.json()["state"] == "ready", ready.json().get("error_code")
    return ready.json()


async def accept_and_confirm(client, owner, settings, document):
    decisions = [dict(item, accepted=True) for item in document["review"]["proposals"]]
    path = f"/api/office/documents/{document['id']}"
    edited = await client.patch(path, json={"revision": document["revision"], "decisions": decisions}, headers=owner)
    assert edited.status_code == 200
    response = await client.post(path + "/confirm", json={"revision": edited.json()["revision"]}, headers=owner)
    assert response.status_code == 202
    drain(settings)
    confirmed = await client.get(path, headers=owner)
    assert confirmed.json()["state"] == "confirmed", confirmed.json().get("error_code")
    return confirmed.json(), response.json()["job_id"]


async def test_two_owners_revocation_capsule_after_delete_and_safe_logs(office_env, caplog):
    caplog.set_level(logging.INFO)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "office-a"), await session(client, "office-b")
        source = supported_docx()
        document = await upload(client, a, office_env, source)
        path = f"/api/office/documents/{document['id']}"
        for suffix in ("", "/source", "/result", "/keys", "/archive"):
            assert (await client.get(path + suffix, headers=b)).status_code == 404
        for suffix in ("/result", "/keys", "/archive"):
            assert (await client.get(path + suffix, headers=a)).status_code == 409
        assert (await client.patch(path, json={"revision": 1, "decisions": []}, headers=b)).status_code == 404
        confirmed, job_id = await accept_and_confirm(client, a, office_env, document)
        overview = (await client.get("/api/office/documents-overview", headers=a)).json()["documents"]
        assert [item["id"] for item in overview] == [document["id"]]
        assert overview[0]["state"] == "confirmed"
        assert overview[0]["stored_bytes"] > len(source)
        assert overview[0]["review"] is None
        assert overview[0]["decisions"] == []
        assert (await client.get("/api/office/documents-overview", headers=b)).json()["documents"] == []
        assert (await client.get(f"/api/jobs/{job_id}/result", headers=a)).status_code == 409
        masked = await client.get(path + "/result", headers=a)
        keys = await client.get(path + "/keys", headers=a)
        for response in (masked, keys, await client.get(path + "/archive", headers=a)):
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
        old_revision = confirmed["revision"]
        edited = await client.patch(path, json={"revision": old_revision, "decisions": []}, headers=a)
        assert edited.status_code == 200
        assert (
            await client.patch(path, json={"revision": old_revision, "decisions": []}, headers=a)
        ).status_code == 409
        assert (await client.get(path + "/result", headers=a)).status_code == 409
        assert (await client.delete(path, headers=a)).json() == {"deleted": True, "deletion_pending": False}
        assert (await client.get(path + "/source", headers=a)).status_code == 404
        restored = await client.post(
            "/api/office/restore-original",
            files={"file": ("other.docx", masked.content), "keys": ("different.yaml", keys.content)},
            headers=a,
        )
        assert restored.status_code == 202
        drain(office_env)
        job_id = restored.json()["job_id"]
        downloaded = await client.get(f"/api/jobs/{job_id}/result", headers=a)
        with zipfile.ZipFile(io.BytesIO(downloaded.content)) as archive:
            assert archive.read("original.docx") == source
        assert (await client.get(f"/api/jobs/{job_id}/result", headers=b)).status_code == 404
    assert "Иван Петров" not in caplog.text
    assert "synthetic-private.docx" not in caplog.text
    assert keys.content.decode() not in caplog.text


async def test_no_matches_explicit_confirmation_and_ttl(office_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "no-matches")
        document = await upload(client, owner, office_env, supported_docx("Контрольный текст."))
        path = f"/api/office/documents/{document['id']}"
        assert not document["review"]["proposals"]
        assert (await client.post(path + "/confirm", json={"revision": 1}, headers=owner)).status_code == 202
        drain(office_env)
        assert (await client.get(path, headers=owner)).json()["state"] == "error"
        edited = await client.patch(path, json={"revision": 1, "decisions": []}, headers=owner)
        assert edited.status_code == 200
        response = await client.post(path + "/confirm", json={"revision": 2, "allow_no_matches": True}, headers=owner)
        assert response.status_code == 202
        drain(office_env)
        assert (await client.get(path, headers=owner)).json()["state"] == "confirmed"
        with dependencies.office_repository().engine.begin() as conn:
            conn.execute(update(office_reviews).values(expires_at=func.clock_timestamp() - text("interval '1 second'")))
        assert (await client.get(path + "/keys", headers=owner)).status_code == 404
        service.sweep()
        assert not dependencies.office_store().directory(document["id"]).exists()


async def test_batch_reload_dedup_selection_and_delete(office_env):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("one.docx", supported_docx())
        archive.writestr("two.docx", supported_docx("Договор. Пётр Сидоров."))
        archive.writestr("bad.docx", b"broken")
        archive.writestr(".DS_Store", b"metadata")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        a, b = await session(client, "batch-a"), await session(client, "batch-b")
        uploaded = await client.post(
            "/api/office/batches",
            files={"file": ("private.zip", output.getvalue())},
            data={"selected_types": '["person"]'},
            headers=a,
        )
        assert uploaded.status_code == 202
        path = f"/api/office/batches/{uploaded.json()['id']}"
        drain(office_env)
        state = (await client.get(path, headers=a)).json()
        assert len(state["entries"]) == 4
        child = state["entries"][0]["document_id"]
        assert (await client.get(path, headers=b)).status_code == 404
        assert (await client.get(path + "/result", headers=a)).status_code == 409
        assert (await client.post(path + "/start", json={"documents": [child, child]}, headers=a)).status_code == 409
        for _ in range(2):
            assert (await client.post(path + "/start", json={"documents": [child]}, headers=a)).status_code == 202
        drain(office_env)
        document = (await client.get(f"/api/office/documents/{child}", headers=a)).json()
        await accept_and_confirm(client, a, office_env, document)
        result = await client.get(path + "/result", headers=a)
        assert result.status_code == 200
        with zipfile.ZipFile(io.BytesIO(result.content)) as archive:
            assert archive.namelist() == ["document-001.docx"]
            assert not archive.comment
        selection = {"documents": [child]}
        assert (await client.post(path + "/package", json=selection, headers=b)).status_code == 404
        package = await client.post(path + "/package", json=selection, headers=a)
        assert package.status_code == 200
        restored = await client.post(
            "/api/office/restore-batch", files={"file": ("package.zip", package.content)}, headers=b
        )
        assert restored.status_code == 200
        assert restored.headers["Cache-Control"] == "no-store"
        with zipfile.ZipFile(io.BytesIO(restored.content)) as archive:
            assert archive.namelist() == ["original-001.docx"]
            with zipfile.ZipFile(io.BytesIO(archive.read("original-001.docx"))) as original:
                assert "Иван Петров" in original.read("word/document.xml").decode()
        invalid = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(package.content)) as source, zipfile.ZipFile(invalid, "w") as target:
            target.writestr("document-001.docx", source.read("document-001.docx"))
            target.writestr("document-001.yaml", b"damaged synthetic key")
        failed = await client.post(
            "/api/office/restore-batch", files={"file": ("package.zip", invalid.getvalue())}, headers=b
        )
        assert failed.status_code == 422
        assert "document-001" in failed.json()["detail"]
        assert "Content-Disposition" not in failed.headers
        assert len((await client.get("/api/office/batches", headers=a)).json()["batches"]) == 1
        assert (await client.delete(path, headers=a)).status_code == 200
        assert (await client.get(path, headers=a)).status_code == 404
        assert (await client.get(f"/api/office/documents/{child}", headers=a)).status_code == 404


async def test_batch_children_keep_the_bound_profile_through_confirmation(office_env, tmp_path, monkeypatch):
    office_env.enhanced_runner_socket = str(tmp_path / "enhanced" / "runner.sock")
    adapter = jobs.run
    visits = []

    def observe(source, request, *, checkpoint, policy=None) -> dict:
        assert policy is not None
        visits.append((request["action"], policy.profile))
        return adapter(source, request, checkpoint=checkpoint)

    monkeypatch.setattr(jobs, "run", observe)
    original = supported_docx()
    package = io.BytesIO()
    with zipfile.ZipFile(package, "w") as archive:
        archive.writestr("synthetic.docx", original)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "enhanced-batch-owner")
        uploaded = await client.post(
            "/api/office/batches",
            files={"file": ("file.zip", package.getvalue())},
            data={"processing_profile": "enhanced", "selected_types": '["person"]'},
            headers=owner,
        )
        assert uploaded.status_code == 202
        path = f"/api/office/batches/{uploaded.json()['id']}"
        drain(office_env)
        assert not visits
        drain(office_env, lane="enhanced")
        item = (await client.get(path, headers=owner)).json()
        child = item["entries"][0]["document_id"]
        forged = await client.post(path + "/start", json={"documents": [child], "profile": "basic"}, headers=owner)
        assert forged.status_code == 422
        assert (await client.post(path + "/start", json={"documents": [child]}, headers=owner)).status_code == 202
        drain(office_env, lane="enhanced")
        child_path = f"/api/office/documents/{child}"
        ready = (await client.get(child_path, headers=owner)).json()
        assert ready["processing_policy"] == {"profile": "enhanced", "policy_version": 1}
        edited = await client.patch(
            child_path,
            json={
                "revision": ready["revision"],
                "decisions": [dict(p, accepted=True) for p in ready["review"]["proposals"]],
            },
            headers=owner,
        )
        confirmed = await client.post(
            child_path + "/confirm", json={"revision": edited.json()["revision"]}, headers=owner
        )
        assert confirmed.status_code == 202
        drain(office_env, lane="enhanced")
        result = await client.post(path + "/package", json={"documents": [child]}, headers=owner)
        assert result.status_code == 200
        assert visits == [("batch", "enhanced"), ("review", "enhanced"), ("confirm", "enhanced")]


@pytest.mark.parametrize("endpoint", ["documents", "batches", "restore-original", "restore-batch"])
async def test_duplicate_and_extra_multipart_fields_refused(office_env, endpoint):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "multipart-owner")
        for fields in [
            [("file", ("a.docx", b"a")), ("file", ("b.docx", b"b"))],
            [("file", ("a.docx", b"a")), ("unexpected", (None, "PRIVATE_CANARY"))],
        ]:
            response = await client.post(f"/api/office/{endpoint}", files=fields, headers=owner)
            assert response.status_code == 422
            assert response.json()["code"] == "invalid_multipart"
            assert "PRIVATE_CANARY" not in response.text


@pytest.mark.parametrize("damaged", [b"{}", b"not a key", b'{"header":{"format":"foreign"}}'])
async def test_bad_key_publishes_no_partial_original(office_env, damaged):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "bad-key-owner")
        response = await client.post(
            "/api/office/restore-original",
            files={"file": ("masked.docx", b"synthetic"), "keys": ("key.yaml", damaged)},
            headers=owner,
        )
        assert response.status_code == 202
        drain(office_env)
        identifier = response.json()["job_id"]
        job = (await client.get(f"/api/jobs/{identifier}", headers=owner)).json()
        assert job["status"] == "failed"
        assert job["error_code"] == "invalid_keys"
        assert (await client.get(f"/api/jobs/{identifier}/result", headers=owner)).status_code != 200
        assert not job_deps.artifact_store().path_for(identifier, "result").exists()


async def test_delete_waits_for_active_claim_then_sweep_cleans(office_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "cancel-owner")
        response = await client.post(
            "/api/office/documents", files={"file": ("synthetic.docx", supported_docx())}, headers=owner
        )
        identifier = response.json()["id"]
        pair = job_deps.job_repository().claim_with_owner(lease_seconds=30, concurrency=2)
        assert pair is not None
        job, claim = pair
        deleted = await client.delete(f"/api/office/documents/{identifier}", headers=owner)
        assert deleted.json() == {"deleted": False, "deletion_pending": True}
        assert (await client.get(f"/api/office/documents/{identifier}", headers=owner)).status_code == 404
        assert job_deps.job_repository().get(job.id).status == "cancelling"
        assert dependencies.office_store().directory(identifier).exists()
        worker = Worker(office_env, job_deps.job_repository(), job_deps.artifact_store())
        try:
            worker.run_one(job.id, claim)
        finally:
            worker._pool.shutdown(wait=True)
        service.sweep()
        assert job_deps.job_repository().get(job.id).status == "cancelled"
        assert not dependencies.office_store().directory(identifier).exists()


async def test_office_claim_is_serial_but_does_not_block_ordinary_jobs(office_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "serial-owner")
        for _ in range(2):
            assert (
                await client.post(
                    "/api/office/documents", files={"file": ("synthetic.docx", supported_docx())}, headers=owner
                )
            ).status_code == 202
        repo = job_deps.job_repository()
        first = repo.claim_with_owner(lease_seconds=30, concurrency=3)
        assert first is not None
        assert repo.claim_with_owner(lease_seconds=30, concurrency=3) is None
        normal = await client.post("/api/jobs", data={"kind": "mask_text", "text": "Учебный текст"}, headers=owner)
        assert normal.status_code == 202
        second = repo.claim_with_owner(lease_seconds=30, concurrency=3)
        assert second is not None
        assert second[0].kind == "mask_text"
        repo.request_cancel(first[0].id)
        assert repo.claim_with_owner(lease_seconds=30, concurrency=3) is None
        repo.acknowledge_cancel(first[0].id, first[1])
        third = repo.claim_with_owner(lease_seconds=30, concurrency=3)
        assert third is not None
        assert third[0].kind == "office_review"


async def test_worker_lost_during_cancel_does_not_deadlock_office_lane(office_env):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "cancel-lost-worker")
        for _ in range(2):
            assert (
                await client.post(
                    "/api/office/documents", files={"file": ("synthetic.docx", supported_docx())}, headers=owner
                )
            ).status_code == 202
        repo = job_deps.job_repository()
        old = repo.claim_with_owner(lease_seconds=30, concurrency=2)
        assert old is not None
        repo.request_cancel(old[0].id)
        assert repo.claim_with_owner(lease_seconds=30, concurrency=2) is None
        with repo.engine.begin() as conn:
            conn.execute(
                update(job_rows)
                .where(job_rows.c.id == uuid.UUID(old[0].id))
                .values(lease_until=func.clock_timestamp() - text("interval '1 second'"))
            )
        current = repo.claim_with_owner(lease_seconds=30, concurrency=2)
        assert current is not None
        assert current[0].id != old[0].id
        assert repo.get(old[0].id).status == "cancelled"
        with pytest.raises(IllegalTransitionError, match="live owned lease"):
            repo.succeed(old[0].id, "result", ttl_seconds=3600, claim=old[1])


async def test_two_hour_batch_and_child_deadline_worker_cleanup(office_env):
    """Advance synthetic PostgreSQL timestamps, never the system clock."""
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr("one.docx", supported_docx())
    worker = Worker(office_env, job_deps.job_repository(), job_deps.artifact_store())
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            owner = await session(client, "ttl-synthetic")
            response = await client.post(
                "/api/office/batches",
                files={"file": ("test.zip", data.getvalue())},
                data={"selected_types": '["person"]'},
                headers=owner,
            )
            assert response.status_code == 202
            batch = response.json()["id"]
            path = f"/api/office/batches/{batch}"
            drain(office_env)
            child = (await client.get(path, headers=owner)).json()["entries"][0]["document_id"]
            paths = [dependencies.office_store().directory(i) for i in (batch, child)]
            engine = dependencies.office_repository().engine
            with engine.begin() as conn:
                assert conn.execute(
                    text("SELECT expires_at-created_at = interval '2 hours' FROM office_batches")
                ).scalar_one()
                assert conn.execute(
                    text("SELECT r.expires_at=b.expires_at FROM office_reviews r CROSS JOIN office_batches b")
                ).scalar_one()
                for table in ("office_reviews", "office_batches"):
                    conn.execute(
                        text(
                            f"UPDATE {table} SET created_at=created_at-interval '119 minutes', expires_at=expires_at-interval '119 minutes'"  # noqa: S608 - fixed table names
                        )
                    )
            worker.sweep()
            assert all(p.is_dir() for p in paths)
            assert (await client.get(path, headers=owner)).status_code == 200
            with engine.begin() as conn:
                for table in ("office_reviews", "office_batches"):
                    conn.execute(
                        text(
                            f"UPDATE {table} SET created_at=created_at-interval '61 seconds', expires_at=expires_at-interval '61 seconds'"  # noqa: S608 - fixed table names
                        )
                    )
            assert (await client.get(path, headers=owner)).status_code == 404
            assert (await client.get(f"/api/office/documents/{child}", headers=owner)).status_code == 404
            worker.sweep()
            worker.sweep()
            assert not any(p.exists() for p in paths)
    finally:
        worker._pool.shutdown(wait=True)


async def test_retry_without_locations_drops_previous_attempt_diagnostics(office_env, monkeypatch):
    def fail_with_location(*_args: object, **_kwargs: object) -> None:
        code = "formula_target"
        raise OfficeNativeError(code, [{"sheet_index": 1, "cell": "B2"}])

    def fail_without_location(*_args: object, **_kwargs: object) -> None:
        code = "invalid_document"
        raise OfficeNativeError(code)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "retry-locations")
        monkeypatch.setattr(jobs, "run", fail_with_location)
        created = await client.post(
            "/api/office/documents",
            files={"file": ("synthetic.docx", supported_docx())},
            headers=owner,
        )
        assert created.status_code == 202
        path = "/api/office/documents/" + created.json()["id"]
        drain(office_env)
        first = (await client.get(path, headers=owner)).json()
        assert first["locations"] == [{"sheet_index": 1, "cell": "B2"}]
        monkeypatch.setattr(jobs, "run", fail_without_location)
        response = await client.post(path + "/retry", json={"revision": first["revision"]}, headers=owner)
        assert response.status_code == 202
        drain(office_env)
        second = (await client.get(path, headers=owner)).json()
        assert second["error_code"] == "invalid_document"
        assert second["locations"] == []
