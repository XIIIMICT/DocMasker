"""RTF opt-in, incomplete scanner and actual log boundaries on synthetic inputs."""

import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Never

import pytest
from httpx2 import ASGITransport, AsyncClient, AsyncHTTPTransport
from test_office_authority import drain, office_env  # noqa: F401 - shared isolated fixture
from test_office_docx import supported_docx
from test_security_access import security_env, session  # noqa: F401 - transitive fixture

from src.jobs import dependencies as job_deps
from src.main import app
from src.masking import router as legacy
from src.masking.rtf_input import scan_rtf_for_external_fields
from src.office import dependencies, jobs, rtf, service
from src.office.errors import OfficeContentError
from src.office.isolated import OfficeNativeError

pytestmark = pytest.mark.real_security

PRIVATE = "SYNTHETIC_RTF_LOG_CANARY"
PRIVATE_FIELD = "SYNTHETIC_PRIVATE_FIELD"
PRIVATE_PATH = "/synthetic-private/documents/never-log.rtf"
PRIVATE_FILENAME = "synthetic-private-upload.rtf"
INCOMPLETE = (
    b"{\\rtf1{\\info{\\author "
    + PRIVATE.encode()
    + b"}}{\\field{\\*\\fldinst "
    + PRIVATE_FIELD.encode()
    + b' "'
    + PRIVATE_PATH.encode()
    + b'"'
)
# This fixture is ASCII RTF syntax. Strict decoding must never hide bytes.
PRIVATE_TOKENS = (PRIVATE, PRIVATE_FIELD, PRIVATE_PATH, PRIVATE_FILENAME, INCOMPLETE.decode("ascii"))


def forbid(*_args: object, **_kwargs: object) -> Never:
    pytest.fail("A refused RTF must not reach inventory, converter or legacy processing")


@pytest.fixture(autouse=True)
def forbid_http_network_transport(monkeypatch):
    def network_forbidden(*_args: object, **_kwargs: object) -> Never:
        pytest.fail("RTF API tests must use the in-process ASGI transport, not HTTP sockets")

    monkeypatch.setattr(AsyncHTTPTransport, "handle_async_request", network_forbidden)


def assert_private_absent(value: str) -> None:
    for token in PRIVATE_TOKENS:
        assert token not in value


def test_private_fixture_decodes_strictly_without_losing_tokens():
    assert INCOMPLETE.isascii()
    assert INCOMPLETE.decode() == INCOMPLETE.decode("ascii") == PRIVATE_TOKENS[-1]
    assert all(isinstance(token, str) and token for token in PRIVATE_TOKENS)
    assert_private_absent("public fixed error")


@pytest.mark.parametrize("index", range(len(PRIVATE_TOKENS)))
def test_redaction_assertion_rejects_each_private_token_including_logger_name(index):
    token = PRIVATE_TOKENS[index]
    record = logging.LogRecord(f"logger.{token}", logging.INFO, __file__, 1, "fixed error", (), None)
    with pytest.raises(AssertionError):
        assert_private_absent(f"prefix {token} suffix")
    with pytest.raises(AssertionError):
        assert_private_absent(record.name)


@pytest.mark.parametrize(
    "scanner_input", [INCOMPLETE, INCOMPLETE + b"x" * 1025], ids=["truncated_group", "instruction_budget"]
)
async def test_incomplete_field_is_terminal_api_refusal_without_partial_artifacts(
    office_env,  # noqa: F811 - imported fixture
    monkeypatch,
    caplog,
    scanner_input,
):
    caplog.set_level(logging.INFO)
    office_env.rtf_import_enabled = True
    scanned = scan_rtf_for_external_fields(scanner_input)
    assert not scanned.complete
    # An empty partial finding list must never be treated as a successful scan.
    assert scanned.findings == ()
    assert scanned.reason
    monkeypatch.setattr(rtf, "validate_rtf_input", lambda *_args: None)
    monkeypatch.setattr(rtf, "inventory", forbid)
    monkeypatch.setattr(rtf, "convert_with_kit", forbid)
    monkeypatch.setattr(legacy, "review_docx_in_memory", forbid)
    monkeypatch.setattr(legacy, "mask_docx_in_memory", forbid)
    calls = []

    def adapter(source, request, *, checkpoint, policy=None) -> Never:
        assert policy is None
        checkpoint()
        calls.append(request["kind"])
        with TemporaryDirectory(prefix="rtf-refusal-") as name:
            try:
                rtf.convert(source, Path(name))
            except OfficeContentError as error:
                assert not list(Path(name).iterdir())
                raise OfficeNativeError(str(error)) from None
        pytest.fail("Incomplete scan unexpectedly converted")

    monkeypatch.setattr(jobs, "run", adapter)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "rtf-incomplete")
        response = await client.post(
            "/api/office/documents", files={"file": (PRIVATE_FILENAME, scanner_input)}, headers=owner
        )
        assert response.status_code == 202
        identifier = response.json()["id"]
        drain(office_env)
        path = f"/api/office/documents/{identifier}"
        state = (await client.get(path, headers=owner)).json()
        assert state["state"] == "error"
        assert state["error_code"] == "rtf_active_content"
        assert state["review"] is None
        assert state["decisions"] == []
        for kind in ("source", "result", "keys", "archive"):
            refused = await client.get(path + "/" + kind, headers=owner)
            assert refused.status_code == 409
            assert set(refused.json()) == {"code", "detail", "request_id"}
            assert refused.json()["code"] == "office_conflict"
            assert refused.json()["detail"] == "Документ изменён или ещё не подтверждён. Обновите проверку."
            assert "content-disposition" not in refused.headers
            assert_private_absent(refused.text)
        files = dependencies.office_store()
        assert not files.path(identifier, "source.docx").exists()
        assert not files.path(identifier, "review.json").exists()
        assert not list(files.directory(identifier).glob("prepared-*"))
    assert calls == ["rtf"]
    assert caplog.records
    assert_private_absent(caplog.text)
    for record in caplog.records:
        assert_private_absent(record.name)
        assert_private_absent(str(record.msg) + repr(record.args))
        assert record.exc_info is None


async def test_rtf_flag_off_refuses_before_enqueue_and_keeps_legacy_docx(
    office_env,  # noqa: F811 - imported fixture
    monkeypatch,
):
    office_env.rtf_import_enabled = False
    monkeypatch.setattr(jobs, "run", forbid)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "rtf-disabled")
        before = job_deps.job_repository().count_active()
        response = await client.post(
            "/api/office/documents", files={"file": (PRIVATE_FILENAME, b"{\\rtf1 Visible}")}, headers=owner
        )
        assert response.status_code == 415
        assert response.json()["code"] == "rtf_disabled"
        assert response.json()["detail"] == "Импорт RTF пока отключён."
        assert job_deps.job_repository().count_active() == before
        source = supported_docx()
        enabled_result = await client.post(
            "/api/review-file", files={"file": ("synthetic.docx", source)}, headers=owner
        )
        office_env.office_confirmation_enabled = False
        office_env.original_recovery_enabled = False
        disabled_result = await client.post(
            "/api/review-file", files={"file": ("synthetic.docx", source)}, headers=owner
        )
        assert enabled_result.status_code == disabled_result.status_code == 200
        assert enabled_result.json() == disabled_result.json()
        assert enabled_result.json()
        assert (
            await client.post(
                "/api/office/documents", files={"file": (PRIVATE_FILENAME, b"{\\rtf1 Visible}")}, headers=owner
            )
        ).json()["code"] == "office_disabled"


async def test_enabled_rtf_flag_accepts_upload_instead_of_rtf_disabled(
    office_env,  # noqa: F811 - imported fixture
    monkeypatch,
):
    office_env.rtf_import_enabled = True
    monkeypatch.setattr(jobs, "run", forbid)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "rtf-enabled-control")
        response = await client.post(
            "/api/office/documents", files={"file": (PRIVATE_FILENAME, b"{\\rtf1 Visible}")}, headers=owner
        )
    assert response.status_code == 202
    assert response.json().get("code") != "rtf_disabled"
    assert response.json()["kind"] == "rtf"
    assert response.json()["state"] == "queued"


async def test_disabling_rtf_after_enqueue_cannot_fall_back_to_legacy(
    office_env,  # noqa: F811 - imported fixture
    monkeypatch,
):
    office_env.rtf_import_enabled = True
    monkeypatch.setattr(jobs, "run", forbid)
    monkeypatch.setattr(legacy, "review_docx_in_memory", forbid)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "rtf-revoked")
        accepted = await client.post(
            "/api/office/documents", files={"file": (PRIVATE_FILENAME, b"{\\rtf1 Visible}")}, headers=owner
        )
        assert accepted.status_code == 202
        office_env.rtf_import_enabled = False
        drain(office_env)
        path = "/api/office/documents/" + accepted.json()["id"]
        state = (await client.get(path, headers=owner)).json()
        assert state["state"] == "error"
        assert state["error_code"] == "processing_failed"
        assert state["review"] is None
        assert (await client.get(path + "/result", headers=owner)).status_code == 409


async def test_unexpected_rtf_api_error_logs_only_type_not_parser_message(
    office_env,  # noqa: F811 - imported fixture
    monkeypatch,
    caplog,
):
    caplog.set_level(logging.INFO)
    office_env.rtf_import_enabled = True

    def broken_create(*_args: object, **_kwargs: object) -> Never:
        message = f"{PRIVATE} {PRIVATE_FIELD} {PRIVATE_PATH} {PRIVATE_FILENAME} {INCOMPLETE.decode()}"
        raise RuntimeError(message)

    monkeypatch.setattr(service, "create", broken_create)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        owner = await session(client, "rtf-log-redaction")
        response = await client.post(
            "/api/office/documents", files={"file": (PRIVATE_FILENAME, INCOMPLETE)}, headers=owner
        )
    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"
    assert response.json()["detail"] == "Внутренняя ошибка сервера."
    assert "content-disposition" not in response.headers
    assert_private_absent(response.text)
    error_records = [record for record in caplog.records if record.name == "docmasker.errors"]
    assert error_records
    assert "RuntimeError" in error_records[0].getMessage()
    assert_private_absent(caplog.text)
    for record in caplog.records:
        assert_private_absent(record.name)
        assert_private_absent(str(record.msg) + repr(record.args))
        assert record.exc_info is None
