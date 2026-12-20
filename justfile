set dotenv-load := true

# Keep the Windows shell compatible with the project's pinned just 1.55.1.
set windows-shell := ["powershell.exe", "-Command"]

export UV_SYSTEM_CERTS := "1"
export NODE_OPTIONS := "--use-system-ca"

# Запуск prod-стека: бэкенд, воркер заданий и фронтенд
prod:
    docker compose --profile prod --profile enhanced up -d back worker front office-runner pdf-basic office-enhanced pdf-enhanced worker-enhanced

# То же самое, но с пересборкой
prod-build:
    docker compose --profile prod --profile enhanced up --build -d back worker front office-runner pdf-basic office-enhanced pdf-enhanced worker-enhanced

# dev-стек (всегда с пересборкой, compose --watch): + воркер заданий
dev:
    docker compose --profile dev --profile enhanced up --build --watch back-dev worker-dev front-dev office-runner pdf-basic office-enhanced pdf-enhanced worker-enhanced

# The elevated lane can also be started separately.
enhanced-stand:
    docker compose --profile enhanced up --build -d office-enhanced pdf-enhanced worker-enhanced

# Explicit host-controlled, single-use handlers. Never restart a busy handler.
strict-office:
    uv run --no-sync --directory back -m src.scripts.start_once office

strict-pdf:
    uv run --no-sync --directory back -m src.scripts.start_once pdf

# Optional trusted-host supervisors: restart only after a successful operation.
strict-office-service:
    uv run --no-sync --directory back -m src.scripts.start_once office --service

strict-pdf-service:
    uv run --no-sync --directory back -m src.scripts.start_once pdf --service

# Поднять отдельный стенд данных (PostgreSQL + Valkey) — как в ReportCollector.
# Приложение НЕ поднимает их само: just dev / just prod работают с уже
# существующим PostgreSQL/Valkey. Перед per-test БД применяем just seed.
db-stand:
    docker compose up -d --wait postgres valkey

# Local Keycloak import for authenticated development and e2e.
auth-stand:
    docker compose up -d --wait keycloak

# Sidecar резервных копий: ежедневный полный pg_dump + еженедельный drill.
# Не входит в db-stand (явный список сервисов) — поднимается отдельно.
backup-stand:
    docker compose up -d --wait pgbackup

# Внеочередной полный бекап (после правки конфигурации или при алерте).
backup-now:
    docker compose run --rm --no-deps pgbackup backup

# Репетиция восстановления последнего дампа в scratch-БД с проверкой данных.
backup-drill:
    docker compose run --rm --no-deps pgbackup drill

# Логи sidecar: причина провала pg_dump / pg_restore / off-host.
backup-logs:
    docker compose logs --no-color pgbackup

# Только Alloy — логи идут во внешний/центральный Loki (LOKI_URL из .env)
monitoring:
    docker compose up -d alloy

# Полный локальный стек: Loki, Grafana, Alloy, Prometheus, Alertmanager, SMTP-релей
monitoring-stand:
    docker compose up -d loki grafana alloy prometheus alertmanager smtp-relay

# Локальная проверка дрейфа общих конфигов между тремя стеками и DWH
drift-check:
    python ../infra/check-drift.py

# Подготовить PostgreSQL и тестового пользователя локального Keycloak.
seed:
    uv run --directory back -m src.scripts.seed_database
    uv run --directory back -m src.scripts.database_roles
    docker compose up -d --wait keycloak
    uv run --directory back -m src.scripts.seed_local_user

# Legacy host-side migration for developers (uv installs backend deps on the
# host; the working tree may differ from the deployed image). For deployments
# use `migrate-docker` below so schema and app come from a freshly built image.
migrate:
    uv run --directory back -m src.scripts.migrate_database

# One-off migration in the prod backend image. We always rebuild
# docmasker-back:latest from the current tree first, so the migration uses the
# newest available source; there is no image version parameter. Preflight prints host/port/schema and refuses an
# ambiguous local target unless ALLOW_LOCAL_DB=1; no password is printed.
# `--no-deps` keeps worker/front out of the one-off container.
migrate-docker:
    uv run --no-sync --directory back python -m src.scripts.check_migration_target
    docker compose -f compose.yaml --profile prod build back
    docker compose --profile migration run --rm --no-deps -T migrator python -m src.scripts.migrate_database

# Read-only counterpart of `migrate-docker`: current revision before/after.
migrate-docker-current:
    uv run --no-sync --directory back python -m src.scripts.check_migration_target
    docker compose -f compose.yaml --profile prod build back
    docker compose --profile migration run --rm --no-deps -T migrator alembic current

# One-off container command shared by the gated Docker seed recipes. The same
# included migration service as `migrate-docker` (no second image);
# --no-deps keeps worker/front out; the service passes the migrator URL.
_seed_run := "docker compose --profile migration run --rm --no-deps -T migrator"

# Gated one-off seed in the prod backend image. ALLOW_SEED=1 is mandatory for
# ANY target; the migration preflight still applies (ALLOW_LOCAL_DB=1 for
# local/compose hosts). The image is rebuilt from the current tree. The
# default seeder is additive/idempotent and never passes --reset. All opt-ins
# belong in the operator shell, NOT in the shared .env. The guard prints gate
# failures on stdout so PowerShell cannot mask its exit 2 as a shell error.
seed-docker:
    uv run --no-sync --directory back python -m src.scripts.check_seed_guard --mode seed
    uv run --no-sync --directory back python -m src.scripts.check_migration_target
    docker compose -f compose.yaml --profile prod build back
    {{_seed_run}} python -m src.scripts.seed_database

# Read-only counterpart: current Alembic revision and the full owner/workflow
# schema contract. Never seeds, never writes, needs no ALLOW_SEED.
seed-docker-current:
    uv run --no-sync --directory back python -m src.scripts.check_migration_target
    docker compose -f compose.yaml --profile prod build back
    {{_seed_run}} alembic current
    {{_seed_run}} python -m src.scripts.check_schema_contract

# DESTRUCTIVE. Requires ALLOW_SEED=1 AND ALLOW_SEED_RESET=1 AND an explicit
# SEED_BACKUP_VERIFIED=1 acknowledgement of a verified dump + artifact copy.
# `--reset` downgrades to base first (drops the user, job, review and batch
# schema and its rows). NEVER for production without explicit maintainer
# approval; no automatic row deletion or volume/artifact cleanup is performed.
seed-docker-reset:
    uv run --no-sync --directory back python -m src.scripts.check_seed_guard --mode reset
    uv run --no-sync --directory back python -m src.scripts.check_migration_target
    docker compose -f compose.yaml --profile prod build back
    {{_seed_run}} python -m src.scripts.seed_database --reset

# Новая ревизия Alembic: just revision "описание"
revision message:
    uv run --directory back alembic revision --autogenerate -m "{{message}}"

# Установка / обновление зависимостей (uv, bun)
deps:
    uv sync --directory back
    bun install --cwd front

# Линтинг проекта (ruff)
lint:
    uv run --directory back ruff check --fix
    uv run --directory back ruff format
    bun run --cwd front lint
    bun run --cwd front format

# Проверка типов (ty, bun check)
typecheck:
    uv run --directory back ty check --fix
    bun run --cwd front typecheck

# Тестирование (детерминированное, офлайн — без сети и моделей).
# Интеграционные тесты PostgreSQL требуют beforehand: just db-stand && just seed,
# затем TEST_DATABASE_URL (см. docs/WORKFLOW.md).
test:
    uv run --directory back pytest
    bun run --cwd front test

# Интеграционное e2e-тестирование (требует запущенного стека: just prod или just dev,
# затем E2E_BASE_URL=http://127.0.0.1:5001 — см. docs/WORKFLOW.md).
e2e:
    bun run --cwd front test:e2e --project=smoke

# # Локальный запуск на хосте бэкенда и фронтенда
# # (пока не было необходимости)
# back:
#     uv run --directory back granian --interface asgi --reload --reload-ignore-dirs logs src.main:app --port {{ env_var("BACKEND_PORT") }}

# front:
#     bun run --cwd front dev --hostname 127.0.0.1 --port {{ env_var("FRONT_PORT") }}
