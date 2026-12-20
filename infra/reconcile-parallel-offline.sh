#!/bin/sh
# Trusted host only. Caller disables supervisors/restarts and drains the project.
set -eu
[ "$#" -eq 3 ] || { echo 'usage: reconcile-parallel-offline.sh PROJECT JOBS_VOLUME LOCAL_API_IMAGE' >&2; exit 2; }
project=$1
volume=$2
image=$3
case "$project" in ''|-*|*[!a-zA-Z0-9_.-]*) exit 2;; esac
case "$volume" in ''|-*|*[!a-zA-Z0-9_.-]*) exit 2;; esac
case "$image" in ''|-*) exit 2;; esac
owner=$(docker volume inspect --format '{{ index .Labels "com.docker.compose.project" }}' "$volume")
logical=$(docker volume inspect --format '{{ index .Labels "com.docker.compose.volume" }}' "$volume")
[ "$owner" = "$project" ] || exit 1
case "$logical" in jobs-data|jobs) ;; *) exit 1;; esac

check_stopped() {
    ids=$(docker ps -aq --filter "$1")
    for id in $ids; do
        state=$(docker inspect --format '{{.State.Status}}' "$id")
        case "$state" in exited|created) ;; *) echo 'capacity reconciliation requires a stopped project' >&2; exit 1;; esac
    done
}
check_stopped "label=com.docker.compose.project=$project"
volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
for candidate in $volumes; do
    check_stopped "volume=$candidate"
done
docker run --rm --pull never --network none --read-only --user 100:101 --cap-drop ALL \
    --security-opt no-new-privileges --pids-limit 12 -v "$volume:/spool" \
    --entrypoint /app/.venv/bin/python "$image" -c '
from pathlib import Path
from src.native_permit import reconcile_offline
try:
    count = reconcile_offline(Path("/spool"))
except (ValueError, OSError):
    raise SystemExit("capacity reconciliation refused") from None
print("cleared_capacity_markers", count)
'
