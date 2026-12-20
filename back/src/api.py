"""Top-level API router."""

from fastapi import APIRouter, Depends

from src.auth.api import router as auth_router
from src.auth.identity import require_authenticated_user
from src.errors import error_responses
from src.jobs.api import router as jobs_router
from src.jobs.personal_queue import router as queue_router
from src.office.router import router as office_router
from src.pdf_ocr.router import router as pdf_router

from .masking.router import router as masking_router

api_router = APIRouter(
    prefix="/api",
    dependencies=[Depends(require_authenticated_user)],
    responses=error_responses(401, 403),
)
api_router.include_router(auth_router)
api_router.include_router(masking_router)
api_router.include_router(jobs_router)
api_router.include_router(queue_router)
api_router.include_router(office_router)
api_router.include_router(pdf_router)
