ARG PYTHON_VERSION=3.15
FROM ghcr.io/astral-sh/uv:python${PYTHON_VERSION}-alpine AS base
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_DOWNLOADS=0 \
    UV_LINK_MODE=copy

FROM base AS deps
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project \
    --allow-insecure-host pypi.org \
    --allow-insecure-host files.pythonhosted.org

FROM python:${PYTHON_VERSION}-alpine AS pre-prod
WORKDIR /app
ENV PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

ARG BACKEND_PORT=8000
ENV BACKEND_PORT=${BACKEND_PORT}

RUN addgroup -S appgroup && adduser -S -G appgroup -h /app appuser && \
    mkdir -p /app/logs /app/jobs /office-work && \
    chown appuser:appgroup /office-work && chmod 0700 /office-work && \
    chown -R appuser:appgroup /app

COPY --chown=appuser:appgroup src/ src/
COPY --chown=appuser:appgroup config/ config/
COPY --chown=appuser:appgroup migrations/ migrations/
COPY --chown=appuser:appgroup alembic.ini ./
COPY --chown=appuser:appgroup --from=deps /app/.venv/ ./.venv/
USER appuser

FROM pre-prod AS dev
CMD ["sh", "-c", "exec granian --interface asgi --reload --reload-ignore-dirs logs --reload-ignore-dirs jobs src.main:app --host 0.0.0.0 --port \"$BACKEND_PORT\""]

FROM python:${PYTHON_VERSION}-slim AS office-dependencies
COPY --from=ghcr.io/astral-sh/uv:0.13.14 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_PYTHON_DOWNLOADS=0 UV_LINK_MODE=copy PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends libseccomp2 ca-certificates fonts-dejavu-core curl && rm -rf /var/lib/apt/lists/*

FROM office-dependencies AS office-converter
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends libnss3 libnspr4 libdbus-1-3 libxinerama1 libcairo2 libxrender1 libxext6 libsm6 libice6 libfontconfig1 libfreetype6 libx11-6 libx11-xcb1 libcups2t64 && rm -rf /var/lib/apt/lists/*
# Official archives, verified independently against the publisher's SHA-256.
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) arch=aarch64; stem=aarch64; hash=54a780b666fcda7510c2eebe85265b71dd209db280fc16882fca5589015ca505 ;; \
      amd64) arch=x86_64; stem=x86-64; hash=8290c8f46cb33d6df8f681cb796e0697461ea070f86ec55b63c94d7eb9d9a476 ;; \
      *) exit 1 ;; \
    esac; \
    archive="26.8.2/deb/${arch}/LibreOffice_26.8.2_Linux_${stem}_deb.tar.gz"; \
    for base in https://download.documentfoundation.org/libreoffice/stable \
                https://mirror1.hs-esslingen.de/pub/Mirrors/tdf/libreoffice/stable \
                https://downloadarchive.documentfoundation.org/libreoffice/old; do \
      curl --silent --show-error --fail --location --proto '=https' --proto-redir '=https' \
        --connect-timeout 15 --max-time 240 --retry 1 --retry-all-errors \
        "$base/$archive" -o /tmp/libreoffice.tar.gz && break; \
    done; \
    echo "$hash  /tmp/libreoffice.tar.gz" | sha256sum -c -; \
    mkdir /tmp/libreoffice; tar -xzf /tmp/libreoffice.tar.gz -C /tmp/libreoffice --strip-components=1; \
    apt-get update; apt-get install -y --no-install-recommends /tmp/libreoffice/DEBS/*.deb; \
    rm -rf /tmp/libreoffice /tmp/libreoffice.tar.gz /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0t64 tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng && rm -rf /var/lib/apt/lists/* \
    && /opt/libreoffice26.8/program/soffice.bin --version

FROM office-dependencies AS office-python
# Use only the pure admission library and the native image decoder from the
# project's hash-pinned lock. No Alpine packages or application environment.
COPY uv.lock ./
RUN python - <<'PY'
import pathlib, tomllib
packages = {p["name"]: p for p in tomllib.loads(pathlib.Path("uv.lock").read_text())["package"]}
with pathlib.Path("runner.requirements").open("w") as requirements:
    for name in ("defusedxml", "pillow"):
        package = packages[name]
        hashes = " ".join("--hash=" + wheel["hash"] for wheel in package["wheels"])
        print(f'{name}=={package["version"]} {hashes}', file=requirements)
PY
RUN --mount=type=cache,target=/root/.cache/uv \
    uv venv && uv pip install --only-binary=:all: --require-hashes -r runner.requirements

FROM office-dependencies AS pdf-python
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project \
    --allow-insecure-host pypi.org --allow-insecure-host files.pythonhosted.org

FROM office-converter AS office-runner
COPY --from=pdf-python /app/.venv/ ./.venv/
COPY src/ ./src/
RUN mkdir -m 0700 /office-work && chown 100:101 /office-work
USER 100:101
ENTRYPOINT ["/app/.venv/bin/python", "-B", "-m", "src.office.supervisor"]

FROM office-dependencies AS pdf-runner
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng hunspell libglib2.0-0t64 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=pdf-python /app/.venv/ ./.venv/
COPY src/ ./src/
COPY config/ocr/ ./config/ocr/
RUN mkdir -m 0700 /pdf-work && chown 100:101 /pdf-work
USER 100:101
ENTRYPOINT ["/app/.venv/bin/python", "-B", "-m", "src.pdf_ocr.runner"]

FROM pre-prod AS prod
CMD ["sh", "-c", "exec granian --interface asgi src.main:app --host 0.0.0.0 --port \"$BACKEND_PORT\""]
