#!/bin/sh
# Run under a host service manager. Stop on startup failure, never spin-retry.
set -eu
cd "$(dirname "$0")/.."
set --
if [ "${PARALLEL_PROCESSING:-false}" = true ]; then
    exec python3 infra/strict-standby.py office-once -- docker compose -f compose.yaml -f infra/compose.office.yaml -f infra/compose.office.strict.yaml --profile strict
fi
while :; do
    docker compose -f compose.yaml -f infra/compose.office.yaml -f infra/compose.office.strict.yaml \
        --profile strict run --no-deps --rm -T "$@" office-once
done
