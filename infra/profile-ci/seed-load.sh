#!/usr/bin/env bash
# Bootstrap the empty private database/volumes in a generated load-compose stand.
set -euo pipefail
file=${1:?generated Compose JSON}
sql_dir=${2:?directory containing role and runtime-grant SQL from the measured revision}
project=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["name"])' "$file")
[[ $project =~ ^dm-load-[a-z0-9-]+$ ]] || exit 2
dc=(docker compose --env-file /dev/null -p "$project" -f "$file")
"${dc[@]}" up -d postgres valkey
ready=0
for ((attempt=0; attempt<180; attempt++)); do
  if "${dc[@]}" exec -T postgres pg_isready -h 127.0.0.1 -U profile_lab -d profile_lab >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
((ready)) || { echo 'Synthetic PostgreSQL did not become ready' >&2; exit 1; }
psql=("${dc[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -X -d profile_lab)
"${psql[@]}" -U profile_lab <<'SQL'
SELECT 'CREATE ROLE docmasker_migrator LOGIN PASSWORD ''lab-migrate'''
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='docmasker_migrator') \gexec
SELECT 'CREATE ROLE docmasker_runtime LOGIN PASSWORD ''lab-runtime'''
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='docmasker_runtime') \gexec
SQL
"${psql[@]}" -U profile_lab -v app_database=profile_lab < "$sql_dir/postgres-app-roles.sql"
"${dc[@]}" run --rm -T --no-deps init
"${dc[@]}" run --rm -T --no-deps -e PARALLEL_PROCESSING=false \
  -e DATABASE_URL=postgresql+psycopg://docmasker_migrator:lab-migrate@postgres:5432/profile_lab \
  back alembic upgrade head
"${psql[@]}" -U docmasker_migrator -v app_database=profile_lab < "$sql_dir/postgres-runtime-grants.sql"
