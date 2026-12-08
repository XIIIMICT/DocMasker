"""Optional local ASGI harness using the same real job routes and worker."""

from fastapi import FastAPI

from src.errors import install_error_handlers
from src.jobs.api import router as jobs_router

from .router import router

app = FastAPI()
install_error_handlers(app)
app.include_router(router, prefix="/api")
app.include_router(jobs_router, prefix="/api")
