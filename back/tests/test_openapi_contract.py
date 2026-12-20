"""OpenAPI contract checks against `app.openapi()` only (no HTTP server, no DB)."""

import json
from collections.abc import Iterator
from copy import deepcopy
from pathlib import Path
from typing import Any, get_args

import pytest

from src.jobs.api import ALLOWED_JOB_KINDS
from src.jobs.models import JobPhase, JobStatus
from src.main import app
from src.openapi_export import export_schema


@pytest.fixture(scope="module")
def schema() -> dict[str, Any]:
    return deepcopy(app.openapi())


def _response(doc: dict[str, Any], path: str, method: str, code: str) -> dict[str, Any]:
    return doc["paths"][path][method]["responses"][code]


def _json_ref(response: dict[str, Any], media: str = "application/json") -> str:
    return response["content"][media]["schema"]["$ref"]


def _walk(node: object) -> Iterator[str]:
    if isinstance(node, dict):
        for key, value in node.items():
            if isinstance(key, str):
                yield key
            yield from _walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from _walk(value)


def test_paths_and_methods(schema: dict[str, Any]) -> None:
    assert {path: sorted(methods) for path, methods in schema["paths"].items()} == {
        "/api/auth/session": ["post"],
        "/api/auth/profile": ["patch"],
        "/api/labels": ["get"],
        "/api/office/features": ["get"],
        "/api/office/documents": ["post"],
        "/api/office/batches": ["post"],
        "/api/office/documents/{identifier}": ["delete", "get", "patch"],
        "/api/office/documents/{identifier}/confirm": ["post"],
        "/api/office/documents/{identifier}/retry": ["post"],
        "/api/office/documents/{identifier}/artifacts/{kind}": ["get"],
        "/api/office/recover": ["post"],
        "/api/office/recover/{identifier}": ["get"],
        "/api/pdf/features": ["get"],
        "/api/pdf/reviews": ["post"],
        "/api/pdf/jobs/{identifier}": ["get"],
        "/api/pdf/jobs/{identifier}/actions": ["post"],
        "/api/pdf/jobs/{identifier}/retry": ["post"],
        "/api/pdf/jobs/{identifier}/draft": ["get", "put"],
        "/api/pdf/jobs/{identifier}/files/{name}": ["get"],
        "/api/pdf/recover": ["post"],
        "/api/masking-profiles": ["get"],
        "/api/masking-profiles/snapshot": ["post"],
        "/api/mask": ["post"],
        "/api/mask-file": ["post"],
        "/api/unmask": ["post"],
        "/api/unmask-file": ["post"],
        "/api/jobs": ["post"],
        "/api/jobs/{job_id}": ["delete", "get"],
        "/api/jobs/{job_id}/result": ["get"],
        "/api/queue": ["delete", "get"],
        "/api/queue/jobs/{identifier}": ["delete"],
        "/api/queue/jobs/{identifier}/retry": ["post"],
        "/health": ["get"],
        "/ready": ["get"],
    }

    session_response = _response(schema, "/api/auth/session", "post", "200")
    assert _json_ref(session_response).endswith("/UserProfileResponse")
    profile_patch = schema["paths"]["/api/auth/profile"]["patch"]
    assert _json_ref(_response(schema, "/api/auth/profile", "patch", "200")).endswith("/UserProfileResponse")
    assert profile_patch["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith("/ThemeUpdateRequest")


def test_json_success_and_accepted_job_responses(schema: dict[str, Any]) -> None:
    for path, model in (("/api/mask", "MaskResponse"), ("/api/unmask", "UnmaskResponse")):
        post = schema["paths"][path]["post"]
        assert _json_ref(_response(schema, path, "post", "200")) == f"#/components/schemas/{model}"
        assert _json_ref(_response(schema, path, "post", "202")) == "#/components/schemas/JobAccepted"
        assert set(post["responses"]) == {"200", "202", "401", "403", "413", "422", "429"}

    assert _json_ref(_response(schema, "/api/labels", "get", "200")).endswith("/LabelsResponse")
    selection_get = schema["paths"]["/api/masking-profiles"]["get"]
    assert {parameter["name"] for parameter in selection_get["parameters"]} == {"format"}
    assert set(selection_get["responses"]) == {"200", "401", "403", "422"}
    snapshot_post = schema["paths"]["/api/masking-profiles/snapshot"]["post"]
    assert set(snapshot_post["responses"]) == {"200", "401", "403", "422"}
    snapshot_body = snapshot_post["requestBody"]["content"]["application/json"]["schema"]
    assert snapshot_body["$ref"].endswith("/SnapshotRequest")
    assert set(schema["components"]["schemas"]["SnapshotRequest"]["properties"]) == {
        "format",
        "profile_id",
        "profile_version",
        "registry_version",
        "attribute_ids",
    }
    assert _json_ref(_response(schema, "/health", "get", "200")).endswith("/HealthResponse")
    assert _json_ref(_response(schema, "/ready", "get", "200")).endswith("/ReadyResponse")
    assert _json_ref(_response(schema, "/ready", "get", "503")).endswith("/NotReadyResponse")


def test_file_success_is_binary_zip_and_cancel_is_no_content(schema: dict[str, Any]) -> None:
    for path in ("/api/mask-file", "/api/unmask-file", "/api/jobs/{job_id}/result"):
        method = "get" if path.endswith("/result") else "post"
        response = _response(schema, path, method, "200")
        assert list(response["content"]) == ["application/zip"]
        assert response["content"]["application/zip"]["schema"] == {
            "type": "string",
            "format": "binary",
        }
        assert response["headers"]["Cache-Control"]["schema"] == {"type": "string"}
        assert response["headers"]["Content-Disposition"]["schema"] == {"type": "string"}

    for path in ("/api/mask-file", "/api/unmask-file"):
        assert _json_ref(_response(schema, path, "post", "202")).endswith("/JobAccepted")
    result = schema["paths"]["/api/jobs/{job_id}/result"]["get"]["responses"]
    assert _json_ref(result["404"]).endswith("/ApiErrorResponse")
    assert _json_ref(result["409"]).endswith("/ApiErrorResponse")

    delete = _response(schema, "/api/jobs/{job_id}", "delete", "204")
    assert delete == {"description": "Cancellation accepted; no response body."}


def test_job_submit_multipart_and_kind_enum_without_runtime_literal(schema: dict[str, Any]) -> None:
    post = schema["paths"]["/api/jobs"]["post"]
    request = post["requestBody"]["content"]
    assert list(request) == ["multipart/form-data"]
    body_name = request["multipart/form-data"]["schema"]["$ref"].rsplit("/", 1)[-1]
    body = schema["components"]["schemas"][body_name]
    kind = body["properties"]["kind"]
    assert set(body["properties"]) == {"file", "text", "keys", "kind", "filename", "profile_snapshot"}
    assert kind["type"] == "string"
    assert kind["default"] == "mask_text"
    # Documented literal; the endpoint still validates `str` itself so the
    # stable `unknown_kind` 422 code/detail are unchanged.
    assert kind["enum"] == list(ALLOWED_JOB_KINDS)
    assert _json_ref(_response(schema, "/api/jobs", "post", "202")).endswith("/JobAccepted")
    assert set(post["responses"]) == {"202", "401", "403", "413", "415", "422", "429"}


def test_job_status_and_phase_are_closed_unions(schema: dict[str, Any]) -> None:
    status = schema["components"]["schemas"]["JobStatusResponse"]["properties"]
    assert status["status"]["enum"] == list(get_args(JobStatus))
    assert status["phase"]["enum"] == list(get_args(JobPhase))
    assert status["result_url"]["anyOf"] == [{"type": "string"}, {"type": "null"}]
    accepted = schema["components"]["schemas"]["JobAccepted"]["properties"]
    assert accepted["status"]["enum"] == list(get_args(JobStatus))


def test_sanitized_error_envelope_is_the_only_error_schema(schema: dict[str, Any]) -> None:
    components = schema["components"]["schemas"]
    envelope = components["ApiErrorResponse"]
    assert set(envelope["properties"]) == {"code", "detail", "request_id"}
    assert set(envelope["required"]) == {"code", "detail", "request_id"}
    assert "HTTPValidationError" not in components
    assert "ValidationError" not in components
    for opaque in ("input", "loc", "msg", "ctx"):
        assert opaque not in envelope["properties"]

    for path, methods in schema["paths"].items():
        if not path.startswith("/api/"):
            continue
        for operation in methods.values():
            for code, response in operation["responses"].items():
                if not code.startswith("2"):
                    assert _json_ref(response).endswith("/ApiErrorResponse"), (path, code)
                    assert "X-Request-ID" in response["headers"]


def test_internal_pii_bearing_models_are_not_exposed(schema: dict[str, Any]) -> None:
    components = schema["components"]["schemas"]
    assert "MaskedEntity" not in components
    assert "JobSubmitText" not in components
    assert "JobKindInfo" not in components
    assert set(components["MaskRequest"]["properties"]) == {"text", "profile_snapshot", "processing_profile"}
    assert set(components["MaskResponse"]["properties"]) == {
        "text",
        "stats",
        "keys",
        "profile_snapshot",
        "processing_profile",
    }
    assert set(components["MaskStats"]["properties"]) == {
        "total",
        "occurrences_by_label",
        "unique_by_label",
    }
    dumped = json.dumps(schema, ensure_ascii=False)
    assert "entities" not in components["MaskResponse"]["properties"]
    for private in ("Иван Петров", "ivan@mail.ru", "Профиль: russian-default", "/var/secrets"):
        assert private not in dumped
    assert "example" not in set(_walk(schema))
    assert "examples" not in set(_walk(schema))


def test_openapi_export_is_deterministic(tmp_path: Path) -> None:
    first, second = tmp_path / "first.json", tmp_path / "second.json"
    export_schema(first)
    export_schema(second)
    assert first.read_bytes() == second.read_bytes()
    assert first.read_bytes().endswith(b"\n")
