"""Top-level API router."""

from fastapi import APIRouter

from src.auth.api import router as auth_router
from src.jobs.api import router as jobs_router
from src.office.router import router as office_router
from src.pdf_ocr.router import router as pdf_router
from src.pdf_to_docx.router import router as pdf_conversion_router

from .auth.context import principal
from .masking.profiles import router as profiles_router
from .masking.router import router as masking_router

api_router = APIRouter(prefix="/api")
api_router.include_router(masking_router)
api_router.include_router(profiles_router)
api_router.include_router(jobs_router)
api_router.include_router(auth_router)

api_router.include_router(pdf_router)
api_router.include_router(pdf_conversion_router)
api_router.include_router(office_router)


@api_router.get("/session")
async def session_status() -> dict:
    actor = principal.get()
    return {"authenticated": actor is not None, "role": actor.role if actor else None}
