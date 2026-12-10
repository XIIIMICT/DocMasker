"""Real monitored parser path with existing fenced queue and synthetic pages."""

import io
import json
import zipfile

import numpy as np
import pytest
import test_jobs_worker
from test_jobs_worker import _run
from test_pdf_recovery import build

from src.jobs.routing import enqueue
from src.jobs.storage import ArtifactStore
from src.pdf_ocr.recovery import read_rasters

env = test_jobs_worker.env
worker = test_jobs_worker.worker


def archive(entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as out:
        for name, value in entries.items():
            out.writestr(name, value)
    return data.getvalue()


def test_native_reversible_job_and_exact_restore(env, worker, tmp_path):
    fixture = tmp_path / "fixture"
    fixture.mkdir()
    canonical, _review, request = build(fixture)
    bundle = archive({p.name: p.read_bytes() for p in canonical.iterdir()})
    apply = enqueue("apply_pdf", input_bytes=bundle, keys_bytes=json.dumps(request).encode())
    applied = _run(worker, env, apply.job_id)
    assert applied.status == "succeeded"
    store = ArtifactStore(env.jobs_dir)
    packed = store.read(apply.job_id, "result")
    with zipfile.ZipFile(io.BytesIO(packed)) as z:
        assert set(z.namelist()) == {"masked.pdf", "keys.yaml"}
        masked = z.read("masked.pdf")
        keys = z.read("keys.yaml")
    restore = enqueue("restore_pdf", input_bytes=masked, keys_bytes=keys)
    assert _run(worker, env, restore.job_id).status == "succeeded"
    with zipfile.ZipFile(io.BytesIO(store.read(restore.job_id, "result"))) as z:
        restored = read_rasters(z.read("restored.pdf"), json.loads(keys)["pages"])
    from PIL import Image

    for n, image in enumerate(restored, 1):
        with Image.open(canonical / f"page-{n:04d}.png") as original:
            assert np.array_equal(np.asarray(image), np.asarray(original))
    zipped = enqueue("restore_pdf", input_bytes=packed, keys_bytes=b"archive")
    assert _run(worker, env, zipped.job_id).status == "succeeded"
    foreign = enqueue("restore_pdf", input_bytes=masked + b"changed", keys_bytes=keys)
    refused = _run(worker, env, foreign.job_id)
    assert refused.status == "failed"
    assert refused.error_code == "pdf_keys_mismatch"
    assert not store.path_for(foreign.job_id, "result").exists()
    assert not list(tmp_path.glob(".pdf-export-*"))


@pytest.mark.parametrize(
    "entries",
    [
        {"../masked.pdf": b"bad", "keys.yaml": b"{}"},
        {"masked.pdf": b"bad"},
        {"masked.pdf": b"bad", "keys.yaml": b"!!python/object:bad"},
    ],
)
def test_bad_archive_is_terminal_without_publication(env, worker, entries):
    job = enqueue("restore_pdf", input_bytes=archive(entries), keys_bytes=b"archive")
    result = _run(worker, env, job.job_id)
    assert result.status == "failed"
    assert result.error_code == "pdf_invalid_keys"
    assert not ArtifactStore(env.jobs_dir).path_for(job.job_id, "result").exists()


def test_cancelled_recovery_never_publishes(env, worker):
    job = enqueue("restore_pdf", input_bytes=b"synthetic", keys_bytes=b"{}")
    repo = worker._repo
    claimed = repo.claim_with_owner(lease_seconds=30, concurrency=1)
    assert claimed is not None
    _, claim = claimed
    repo.request_cancel(job.job_id)
    worker.run_one(job.job_id, claim)
    assert repo.get(job.job_id).status == "cancelled"
    assert not ArtifactStore(env.jobs_dir).path_for(job.job_id, "result").exists()
