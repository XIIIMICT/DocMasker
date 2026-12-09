"""Synthetic storage, parser and credential-boundary regressions."""

import io
import os
import time
import zipfile
from pathlib import Path

import pytest
from fastapi import UploadFile

from src.jobs.cache import CacheArtifactStore
from src.masking.docx_validation import DocxLimits, DocxValidationError, validate_docx_package
from src.native_environment import native_environment
from src.uploads import cleanup, cleanup_expired_uploads, stage_upload


def test_native_helpers_do_not_inherit_service_credentials() -> None:
    source = dict.fromkeys(
        [
            "AUTH_SESSION_SECRET",
            "AUTH_BRIDGE_SECRET",
            "DATABASE_URL",
            "POSTGRES_PASSWORD",
            "TELEGRAM_BOT_TOKEN",
            "SMTP_PASSWORD",
            "PYTHONPATH",
            "LD_PRELOAD",
            "HOME",
        ],
        "synthetic-private-value",
    )
    source.update(PATH="/usr/bin", TESSDATA_PREFIX="/opt/tessdata", MASKING_CONFIG_DIR="/opt/masking")
    filtered = native_environment(source)
    assert "synthetic-private-value" not in filtered.values()
    assert filtered["PATH"] == "/usr/bin"
    assert filtered["TESSDATA_PREFIX"] == "/opt/tessdata"
    assert filtered["MASKING_CONFIG_DIR"] == "/opt/masking"
    assert filtered["OMP_THREAD_LIMIT"] == "1"


async def test_abandoned_upload_gc_preserves_live_lease(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from src import uploads

    settings_type = type("Settings", (), {"jobs_dir": str(tmp_path)})
    monkeypatch.setattr(uploads, "get_settings", settings_type)
    staged = await stage_upload(UploadFile(file=io.BytesIO(b"synthetic-only")))
    old = time.time() - 3600
    os.utime(staged.path, (old, old))
    abandoned = tmp_path / ".upload-abandoned"
    abandoned.write_bytes(b"synthetic-only")
    os.utime(abandoned, (old, old))
    try:
        assert cleanup_expired_uploads(tmp_path, 60) == 1
        assert staged.path.exists()
        assert not abandoned.exists()
    finally:
        cleanup(staged)
    assert not staged.path.exists()


def test_expired_cache_payload_is_deleted_without_its_index(tmp_path: Path) -> None:
    store = CacheArtifactStore(tmp_path)
    old = store.publish(b"synthetic-expired-keys")
    current = store.publish(b"synthetic-current-keys")
    path = tmp_path / "cache" / old.artifact_id
    previous = time.time() - 3600
    os.utime(path, (previous, previous))
    assert store.cleanup_expired(60) == 1
    assert store.read(old) is None
    assert store.read(current) == b"synthetic-current-keys"


@pytest.mark.parametrize("html_type", [True, False])
def test_docx_html_parts_are_rejected_without_rendering(html_type: bool) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(
            "[Content_Types].xml", '<Types><Override ContentType="text/html"/></Types>' if html_type else "<Types/>"
        )
        archive.writestr("word/document.xml", "<document/>")
        archive.writestr(
            "word/_rels/document.xml.rels",
            '<Relationships><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="fragment.html"/></Relationships>',
        )
        archive.writestr("word/fragment.html", "<p>Synthetic harmless HTML</p>")
    with pytest.raises(DocxValidationError) as error:
        validate_docx_package(buffer.getvalue(), DocxLimits(10000, 100000))
    assert error.value.http_status == 422


def test_workspace_gc_preserves_active_processing_and_removes_crash_leftovers(tmp_path: Path) -> None:
    from src.private_workspace import cleanup_workspaces, private_workspace

    previous = time.time() - 3600
    orphan = tmp_path / ".pdf-review-synthetic-orphan"
    orphan.mkdir()
    (orphan / "source.bin").write_bytes(b"synthetic-only")
    os.utime(orphan, (previous, previous))
    with private_workspace(tmp_path, ".pdf-review-") as active:
        os.utime(active, (previous, previous))
        assert cleanup_workspaces(tmp_path, 60) == 1
        assert Path(active).exists()
        assert not orphan.exists()
    assert not Path(active).exists()


def test_native_settings_do_not_autoload_application_dotenv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from src.config import get_settings

    (tmp_path / ".env").write_text(
        "AUTH_BRIDGE_SECRET=synthetic-dotenv-canary\nPOSTGRES_PASSWORD=synthetic-dotenv-canary\n"
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("DOCMASKER_NATIVE_CHILD", "1")
    monkeypatch.delenv("AUTH_BRIDGE_SECRET", raising=False)
    monkeypatch.delenv("POSTGRES_PASSWORD", raising=False)
    get_settings.cache_clear()
    try:
        settings = get_settings()
        assert settings.auth_bridge_secret == ""
        assert settings.postgres_password != "synthetic-dotenv-canary"  # noqa: S105 - synthetic negative assertion
        assert settings.database_url == "postgresql+psycopg://localhost/native_unused"
    finally:
        get_settings.cache_clear()


def test_configuration_error_logs_only_error_type(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from src.masking import validate_config
    from src.masking.config import MaskingConfigError

    def invalid(_root: object) -> None:
        msg = "synthetic-private-rule-canary"
        raise MaskingConfigError(msg)

    monkeypatch.setattr(validate_config, "load_config", invalid)
    assert validate_config.main([]) == 1
    assert "MaskingConfigError" in caplog.text
    assert "synthetic-private-rule-canary" not in caplog.text


def test_configuration_validation_does_not_render_secrets() -> None:
    from pydantic import ValidationError

    from src.config import Settings

    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None, JOBS_TTL_SECONDS=0, AUTH_BRIDGE_SECRET="synthetic-config-canary")  # noqa: S106 - synthetic negative assertion
    assert "synthetic-config-canary" not in str(error.value)


def test_review_metadata_cache_is_owner_scoped() -> None:
    from src.auth.context import Principal, principal
    from src.masking.review_cache import ReviewCache

    cache = ReviewCache()
    first = principal.set(Principal("a" * 64, "synthetic-a", "operator"))
    try:
        cache.put(b"same-input", b"synthetic-private-review")
        assert cache.get(b"same-input") == b"synthetic-private-review"
        second = principal.set(Principal("b" * 64, "synthetic-b", "admin"))
        try:
            assert cache.get(b"same-input") is None
        finally:
            principal.reset(second)
    finally:
        principal.reset(first)


async def test_unexpected_error_is_not_reraised_to_server_logging(caplog: pytest.LogCaptureFixture) -> None:
    from fastapi import FastAPI
    from httpx2 import ASGITransport, AsyncClient

    from src.errors import install_error_handlers

    application = FastAPI()
    install_error_handlers(application)

    @application.get("/synthetic-failure")
    async def failure() -> None:
        msg = "synthetic-exception-body-canary"
        raise RuntimeError(msg)

    # Default raise_app_exceptions=True proves the ASGI boundary consumes it.
    async with AsyncClient(transport=ASGITransport(app=application), base_url="http://test") as client:
        response = await client.get("/synthetic-failure")
    assert response.status_code == 500
    assert response.headers["cache-control"] == "no-store"
    assert "synthetic-exception-body-canary" not in response.text
    assert "synthetic-exception-body-canary" not in caplog.text
    assert "RuntimeError" in caplog.text


def test_artifact_names_require_uuid4_and_known_server_suffix(tmp_path: Path) -> None:
    from src.jobs.storage import ArtifactError, ArtifactStore

    store = ArtifactStore(tmp_path)
    with pytest.raises(ArtifactError):
        store.path_for("12345678-1234-4234-8234-123456789abc", "unsupported")
    with pytest.raises(ArtifactError):
        store.path_for("------------------------------------", "input")


async def test_startup_configuration_failure_hides_private_exception_chain(monkeypatch: pytest.MonkeyPatch) -> None:
    import traceback

    from src import main
    from src.masking.config import MaskingConfigError

    def invalid() -> None:
        msg = "synthetic-startup-private-canary"
        raise MaskingConfigError(msg)

    monkeypatch.setattr(main, "get_config", invalid)
    with pytest.raises(RuntimeError) as error:
        async with main.lifespan(main.app):
            pass
    assert "synthetic-startup-private-canary" not in "".join(traceback.format_exception(error.value))
