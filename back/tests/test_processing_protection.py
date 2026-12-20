"""Protection routing never silently weakens a requested profile."""

import pytest
from test_jobs_worker import env  # noqa: F401 - disposable PostgreSQL fixture

from src.config import Settings
from src.errors import ApiError
from src.jobs.dependencies import job_repository
from src.processing_profiles import available, load, require


@pytest.mark.parametrize("profile", ["basic", "enhanced", "strict"])
def test_profiles_bind_to_distinct_sockets_and_expected_lane(profile: str) -> None:
    settings = Settings.model_validate(
        {
            "basic_office_socket": "/basic/office.sock",
            "enhanced_office_socket": "/enhanced/office.sock",
            "strict_office_socket": "/strict/office.sock",
            "basic_pdf_socket": "/basic/pdf.sock",
            "enhanced_pdf_socket": "/enhanced/pdf.sock",
            "strict_pdf_socket": "/strict/pdf.sock",
        }
    )
    policy = load(profile)
    assert policy.socket("office", settings) == f"/{profile}/office.sock"
    assert policy.socket("pdf", settings) == f"/{profile}/pdf.sock"
    assert policy.lane == ("enhanced" if profile == "enhanced" else "shared")


def test_missing_or_invalid_profile_never_falls_back(monkeypatch) -> None:
    import src.office.engine_client as office
    import src.pdf_ocr.client as pdf

    monkeypatch.setattr(office, "available", lambda _path: False)
    monkeypatch.setattr(pdf, "available", lambda _path: None)
    assert not available("strict", "office")
    assert not available("enhanced", "pdf")
    with pytest.raises(ApiError) as error:
        require("strict", "office")
    assert error.value.code == "profile_unavailable"
    with pytest.raises(ValueError, match="invalid_processing_profile"):
        load("other")


def test_shared_and_enhanced_workers_claim_only_their_own_lane(env) -> None:  # noqa: F811 - pytest fixture
    repo = job_repository()
    first, first_created = repo.create_staging(
        "mask_text", max_active=10, max_attempts=1, cache_key="same", owner_sub="test-subject", processing_lane="shared"
    )
    second, second_created = repo.create_staging(
        "mask_text",
        max_active=10,
        max_attempts=1,
        cache_key="same",
        owner_sub="test-subject",
        processing_lane="enhanced",
    )
    assert first_created
    assert second_created
    assert first.id != second.id
    for item in (first, second):
        repo.publish_staging(item.id, input_artifact="input", keys_artifact=None, ttl_seconds=300)
    enhanced = repo.claim_with_owner(lease_seconds=30, concurrency=2, lane="enhanced")
    shared = repo.claim_with_owner(lease_seconds=30, concurrency=2, lane="shared")
    assert enhanced
    assert enhanced[0].id == second.id
    assert shared
    assert shared[0].id == first.id
