ARG PYTHON_VERSION=3.15
FROM ghcr.io/astral-sh/uv:python${PYTHON_VERSION}-alpine AS base
WORKDIR /app
ENV UV_COMPILE_BYTECODE=0 \
    UV_PYTHON_DOWNLOADS=0 \
    UV_LINK_MODE=copy

FROM base AS deps
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project

FROM python:${PYTHON_VERSION}-alpine AS pre-prod
WORKDIR /app
# Runtime uses the frozen application venv; global pip/ensurepip are unnecessary.
RUN apk add --no-cache tesseract-ocr hunspell font-liberation && \
    rm -rf /usr/local/lib/python*/site-packages/pip* /usr/local/lib/python*/ensurepip /usr/local/bin/pip*
# The benchmark and runtime use the same verified tessdata_fast weights.
ADD --chmod=0644 --checksum=sha256:e16e5e036cce1d9ec2b00063cf8b54472625b9e14d893a169e2b0dedeb4df225 https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/rus.traineddata /usr/share/tessdata/rus.traineddata
ADD --chmod=0644 --checksum=sha256:7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2 https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata /usr/share/tessdata/eng.traineddata
ADD --chmod=0644 --checksum=sha256:9cf5d576fcc47564f11265841e5ca839001e7e6f38ff7f7aacf46d15a96b00ff https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/osd.traineddata /usr/share/tessdata/osd.traineddata
ENV PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

ARG BACKEND_PORT=8000
ENV BACKEND_PORT=${BACKEND_PORT}

RUN addgroup -S appgroup && adduser -S -G appgroup -h /app appuser && \
    mkdir -p /app/logs /app/jobs && \
    chown -R appuser:appgroup /app

COPY --chown=appuser:appgroup src/ src/
COPY --chown=appuser:appgroup config/ config/
COPY --chown=appuser:appgroup migrations/ migrations/
COPY --chown=appuser:appgroup alembic.ini ./
COPY --chown=appuser:appgroup --from=deps /app/.venv/ ./.venv/
USER appuser

FROM pre-prod AS dev
CMD ["sh", "-c", "exec granian --interface asgi --reload --reload-ignore-dirs logs --reload-ignore-dirs jobs src.main:app --host 0.0.0.0 --port \"$BACKEND_PORT\""]

FROM pre-prod AS pdf-once
USER root
RUN apk add --no-cache libseccomp && mkdir -p /office-work && chown 100:101 /office-work
USER 100:101
ENV OFFICE_WORK_ROOT=/office-work OFFICE_SINGLE_USE=1 OFFICE_PDF_ONLY=1
ENTRYPOINT ["/app/.venv/bin/python","-m","src.office.runner_daemon"]

FROM pre-prod AS prod
CMD ["sh", "-c", "exec granian --interface asgi src.main:app --host 0.0.0.0 --port \"$BACKEND_PORT\""]
