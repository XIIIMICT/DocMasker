FROM oven/bun:1.4-slim AS base
# Порт фронтенда. Единственная точка в Dockerfile: значение задаёт
# compose.yaml из FRONT_PORT в .env.
ARG PORT=5001
ENV NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=${PORT} \
    # Установка зависимостей не проверяет сертификаты (сервер за корпоративным прокси).
    NODE_TLS_REJECT_UNAUTHORIZED=0
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM deps AS dev
EXPOSE ${PORT}
COPY . .
CMD ["bun", "dev"]

FROM deps AS build
ARG NEXT_PUBLIC_RTF_IMPORT=false
ARG NEXT_PUBLIC_XLSM_IMPORT=false
ENV NEXT_PUBLIC_RTF_IMPORT=${NEXT_PUBLIC_RTF_IMPORT} \
    NEXT_PUBLIC_XLSM_IMPORT=${NEXT_PUBLIC_XLSM_IMPORT}
COPY . .
RUN bun run build

FROM node:26-alpine AS prod
# Standalone runtime never installs packages; omit the unused npm/npx toolchain.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ARG PORT=5001
EXPOSE ${PORT}
# Run as the image's unprivileged `node` user; the copied app tree is chowned
# so the standalone server needs no root to read its files or write caches.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=${PORT}
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
CMD ["node", "server.js"]
