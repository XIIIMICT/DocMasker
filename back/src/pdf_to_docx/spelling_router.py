"""No-store spelling helper for the authenticated OCR correction workspace."""

import json
import subprocess
from typing import Literal, Self

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from src.errors import ApiError
from src.masking.executor import run_cpu

from .spelling import MAX_TEXT, check_obvious_cells, check_spelling

router = APIRouter()


class SpellingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    text: str = Field(max_length=MAX_TEXT)


class ObviousBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    texts: list[str] = Field(min_length=1, max_length=64)
    obvious_only: Literal[True]

    @model_validator(mode="after")
    def bounded_text(self) -> Self:
        if sum(map(len, self.texts)) > MAX_TEXT:
            raise ValueError
        return self


@router.post("/spelling")
async def spelling(request: Request) -> Response:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 64 * 1024:
            msg = "spelling_limit"
            raise ApiError(msg, "Для проверки выберите текст до 8000 символов.", 413)
    try:
        data = json.loads(body)
        payload = (
            ObviousBatchRequest.model_validate(data)
            if isinstance(data, dict) and "texts" in data
            else SpellingRequest.model_validate(data)
        )
    except (ValueError, ValidationError, TypeError) as error:
        msg = "spelling_invalid"
        raise ApiError(msg, "Ожидается текст ячейки длиной до 8000 символов.", 422) from error
    try:
        result = (
            await run_cpu(check_obvious_cells, payload.texts)
            if isinstance(payload, ObviousBatchRequest)
            else await run_cpu(check_spelling, payload.text)
        )
    except (OSError, UnicodeError, subprocess.SubprocessError) as error:
        msg = "spelling_unavailable"
        raise ApiError(msg, "Проверка орфографии недоступна. Сверьте текст со сканом.", 503) from error
    return Response(
        json.dumps(result, ensure_ascii=False), media_type="application/json", headers={"Cache-Control": "no-store"}
    )
