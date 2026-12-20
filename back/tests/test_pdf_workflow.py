"""Owner-scoped PDF jobs, revisioned edits and pixel recovery over the real API."""

import hashlib
import json
import tempfile
import zipfile
from pathlib import Path

import pytest
from httpx2 import ASGITransport, AsyncClient
from PIL import Image, ImageDraw
from test_jobs_worker import _run, env, worker  # noqa: F401 - shared isolated DB/spool fixtures

from src.auth.identity import UserIdentity, require_authenticated_user
from src.main import app
from src.masking.profiles import SnapshotRequest, snapshot
from src.pdf_ocr import jobs as pdf_jobs
from src.pdf_ocr import recovery, requests, router
from src.pdf_ocr.limits import PdfReviewError

RUNTIME = "a" * 64


@pytest.fixture
def pdf_transport(env, monkeypatch):  # noqa: F811 - pytest fixture
    monkeypatch.setattr(router, "_runtime", lambda _profile="basic": RUNTIME)
    monkeypatch.setattr(requests, "get_settings", lambda: env)

    def run(source: Path, destination: Path, *, checkpoint, path=None) -> None:
        # This test exercises the real worker, API and exporters with a
        # synthetic handler. Linux sandbox conformance is checked separately.
        checkpoint()
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            with zipfile.ZipFile(source) as incoming:
                for entry in (
                    "options.json",
                    "source.pdf",
                    "review.json",
                    "page-0001.png",
                    "request.json",
                    "masked.pdf",
                    "keys.yaml",
                ):
                    if entry in incoming.namelist():
                        (folder / entry).write_bytes(incoming.read(entry))
            options = json.loads((folder / "options.json").read_bytes())
            action = options["action"]
            if action == "mask_analyze":
                with Image.new("RGB", (200, 200), "white") as image:
                    ImageDraw.Draw(image).rectangle((30, 30, 49, 49), fill="blue")
                    image.save(folder / "page-0001.png")
                raster = hashlib.sha256((folder / "page-0001.png").read_bytes()).hexdigest()
                candidate = {
                    "id": "p1-c1",
                    "page": 1,
                    "label": "person",
                    "raster_sha256": raster,
                    "regions": [[25, 25, 55, 55]],
                }
                review = {
                    "analysis_id": "bound",
                    "source_sha256": hashlib.sha256((folder / "source.pdf").read_bytes()).hexdigest(),
                    "runtime_digest": RUNTIME,
                    "selected_types": options["profile_snapshot"]["attribute_ids"],
                    "pages": [
                        {
                            "page": 1,
                            "width": 200,
                            "height": 200,
                            "raster_sha256": raster,
                            "ocr_status": "ready",
                            "candidates": [candidate],
                        }
                    ],
                }
                (folder / "review.json").write_text(json.dumps(review), encoding="utf-8")
                names = ["review.json", "page-0001.png"]
            elif action == "mask_export":
                request = json.loads((folder / "request.json").read_bytes())
                recovery.create(folder, request, folder / "masked.pdf", folder / "keys.yaml")
                names = ["masked.pdf", "keys.yaml"]
            elif action == "restore":
                recovery.restore(folder / "masked.pdf", folder / "keys.yaml", folder / "restored.pdf")
                names = ["restored.pdf"]
            else:
                msg = "Unexpected synthetic action"
                raise AssertionError(msg)
            with zipfile.ZipFile(destination, "w") as outgoing:
                for entry in names:
                    outgoing.write(folder / entry, entry)

    monkeypatch.setattr(pdf_jobs, "run", run)


@pytest.mark.usefixtures("pdf_transport")
async def test_review_draft_export_and_owner_scoped_recovery(env, worker) -> None:  # noqa: F811 - pytest fixtures
    profile = snapshot(
        SnapshotRequest(format="pdf", profile_id="ai", profile_version=2, registry_version=1, attribute_ids=["person"])
    )
    origin = {"Origin": env.auth_app_origin}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        submitted = await client.post(
            "/api/pdf/reviews",
            headers=origin,
            data={"mode": "mask", "profile_snapshot": json.dumps(profile)},
            files={"file": ("scan.pdf", b"%PDF-synthetic")},
        )
        assert submitted.status_code == 202
        identifier = submitted.json()["job_id"]
        assert _run(worker, env, identifier).status == "succeeded"
        state = (await client.get(f"/api/pdf/jobs/{identifier}")).json()
        review, page = state["review"], state["review"]["pages"][0]
        decision = {**page["candidates"][0], "decision": "accepted"}
        draft = {
            "analysis_id": review["analysis_id"],
            "source_sha256": review["source_sha256"],
            "checked": {"1": True},
            "decisions": [decision],
            "reversible": True,
            "pages": [{"page": 1, "raster_sha256": page["raster_sha256"], "blocks": []}],
        }
        saved = await client.put(
            f"/api/pdf/jobs/{identifier}/draft", headers=origin, json={"revision": 0, "draft": draft}
        )
        assert saved.status_code == 200
        assert saved.json()["revision"] == 1
        request = {
            "analysis_id": review["analysis_id"],
            "source_sha256": review["source_sha256"],
            "selected_types": review["selected_types"],
            "manual_reviewed": [1],
            "decisions": [decision],
        }
        output = await client.post(
            f"/api/pdf/jobs/{identifier}/actions",
            headers=origin,
            json={"action": "mask_export", "request": request, "draft_revision": 1, "reversible": True},
        )
        assert output.status_code == 202
        output_id = output.json()["job_id"]
        assert _run(worker, env, output_id).status == "succeeded"
        masked = await client.get(f"/api/pdf/jobs/{output_id}/files/masked.pdf")
        keys = await client.get(f"/api/pdf/jobs/{output_id}/files/keys.yaml")
        assert masked.status_code == keys.status_code == 200
        restore = await client.post(
            "/api/pdf/recover",
            headers=origin,
            files={"file": ("masked.pdf", masked.content), "keys": ("keys.yaml", keys.content)},
        )
        assert restore.status_code == 202
        restore_id = restore.json()["job_id"]
        assert _run(worker, env, restore_id).status == "succeeded"
        assert (await client.get(f"/api/pdf/jobs/{restore_id}/files/restored.pdf")).status_code == 200
        previous = app.dependency_overrides[require_authenticated_user]

        async def other_user() -> UserIdentity:
            return UserIdentity(
                email="other@example.test",
                name="Other",
                sub="other-subject",
                issuer="http://keycloak.test/realms/docmasker",
                preferred_username="other",
                given_name=None,
                family_name=None,
                email_verified=True,
            )

        app.dependency_overrides[require_authenticated_user] = other_user
        try:
            assert (await client.get(f"/api/pdf/jobs/{identifier}")).status_code == 404
            assert (await client.get(f"/api/pdf/jobs/{output_id}/files/keys.yaml")).status_code == 404
        finally:
            app.dependency_overrides[require_authenticated_user] = previous


@pytest.mark.usefixtures("pdf_transport")
async def test_failed_pdf_can_be_retried_only_with_the_same_runtime(env, worker, monkeypatch) -> None:  # noqa: F811
    good_transport = pdf_jobs.run
    worker._settings = env.model_copy(update={"jobs_max_attempts": 1})

    def unavailable(*_args: object, **_kwargs: object) -> None:
        message = "pdf_runner_unavailable"
        raise PdfReviewError(message)

    monkeypatch.setattr(pdf_jobs, "run", unavailable)
    profile = snapshot(
        SnapshotRequest(format="pdf", profile_id="ai", profile_version=2, registry_version=1, attribute_ids=["person"])
    )
    origin = {"Origin": env.auth_app_origin}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/api/pdf/reviews",
            headers=origin,
            data={"mode": "mask", "profile_snapshot": json.dumps(profile)},
            files={"file": ("scan.pdf", b"%PDF-synthetic")},
        )
        identifier = response.json()["job_id"]
        assert _run(worker, env, identifier).status == "failed"
        queue = (await client.get("/api/queue?category=error")).json()
        assert queue["items"][0]["retryable"] is True
        monkeypatch.setattr(router, "_runtime", lambda _profile="basic": "b" * 64)
        assert (await client.post(f"/api/pdf/jobs/{identifier}/retry", headers=origin)).status_code == 409
        monkeypatch.setattr(router, "_runtime", lambda _profile="basic": RUNTIME)
        monkeypatch.setattr(pdf_jobs, "run", good_transport)
        retry = await client.post(f"/api/pdf/jobs/{identifier}/retry", headers=origin)
        assert retry.status_code == 202
        assert retry.json()["job_id"] != identifier
        assert _run(worker, env, retry.json()["job_id"]).status == "succeeded"
