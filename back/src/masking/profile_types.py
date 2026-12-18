"""Transport types shared by the profile catalogue and masking requests."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Format = Literal["text", "docx", "xlsx", "pdf"]


class SnapshotRequest(BaseModel):
    """No document values, profile names or free-text descriptions enter session snapshots."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    format: Format
    profile_id: str = Field(pattern=r"^(ai|external|public|custom-[0-9a-f-]{36})$")
    profile_version: int = Field(ge=1)
    registry_version: int
    attribute_ids: list[str] = Field(min_length=1, max_length=32)


class ProfileSnapshot(SnapshotRequest):
    schema_version: int
    engine_version: str = Field(max_length=128)
    snapshot_id: str = Field(pattern=r"^[a-f0-9]{64}$")
