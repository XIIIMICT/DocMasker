"""Office opt-ins fail closed without their isolated, backed-up foundation."""

import pytest
from pydantic import ValidationError

from src.config import Settings
from src.errors import ApiError
from src.office.recovery import initialize_keys
from src.office.router import requested_types


def test_stages_disabled_by_default():
    settings = Settings.model_validate({})
    assert not settings.office_confirmation_enabled
    assert not settings.original_recovery_enabled
    assert not settings.office_batch_enabled
    assert not settings.rtf_import_enabled
    assert not settings.xlsm_import_enabled


@pytest.mark.parametrize(
    "flag", ["OFFICE_BATCH", "RTF_IMPORT", "XLSM_IMPORT", "ORIGINAL_RECOVERY", "OFFICE_CONFIRMATION"]
)
def test_partial_flag_configuration_refuses_startup(flag):
    with pytest.raises(ValidationError):
        Settings.model_validate({flag: True})


def test_enabled_flags_need_two_private_key_files_outside_spool(tmp_path):
    primary, backup = tmp_path / "primary.json", tmp_path / "backup.json"
    initialize_keys(primary, backup)
    payload = {
        "OFFICE_CONFIRMATION": True,
        "ORIGINAL_RECOVERY": True,
        "OFFICE_RUNNER_SOCKET": str(tmp_path / "runner.sock"),
        "ORIGINAL_RECOVERY_KEY_FILE": str(primary),
        "ORIGINAL_RECOVERY_BACKUP_FILE": str(backup),
        "JOBS_DIR": str(tmp_path / "spool"),
    }
    assert Settings.model_validate(payload).original_recovery_enabled
    with pytest.raises(ValidationError, match="каталоге временных"):
        Settings.model_validate(payload | {"JOBS_DIR": str(tmp_path)})
    with pytest.raises(ValidationError):
        Settings.model_validate(payload | {"ORIGINAL_RECOVERY_BACKUP_FILE": None})


@pytest.mark.parametrize("value", ["[]", '["PRIVATE_UNKNOWN"]', '["person","person"]', '{"invalid":true}', "not json"])
def test_invalid_type_selection_is_a_safe_client_error(value):
    with pytest.raises(ApiError) as caught:
        requested_types(value)
    assert caught.value.status_code == 422
    assert caught.value.code == "invalid_selected_types"
    assert "PRIVATE_UNKNOWN" not in str(caught.value.detail)


def test_portable_rtf_without_any_server_key(tmp_path):
    settings = Settings.model_validate(
        {
            "RTF_IMPORT": True,
            "ORIGINAL_RECOVERY": True,
            "OFFICE_CONFIRMATION": True,
            "OFFICE_RUNNER_SOCKET": str(tmp_path / "runner.sock"),
        }
    )
    assert settings.rtf_import_enabled
    assert settings.original_recovery_key_file is None


@pytest.mark.parametrize("path", ["/shared/once.sock", "/other/runner.sock", "relative/once.sock"])
def test_strict_requires_separate_socket(path):
    with pytest.raises(ValidationError):
        Settings.model_validate({"OFFICE_RUNNER_SOCKET": "/shared/runner.sock", "STRICT_RUNNER_SOCKET": path})
