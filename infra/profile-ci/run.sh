#!/usr/bin/env bash
# Run from the repository root with the four CI images, frontend dependencies and Chromium ready.
set -euo pipefail

output=${1:?Usage: run.sh absolute-output-directory}
mkdir -p "$output/fixtures"
output=$(cd "$output" && pwd)
compose=(docker compose -f infra/profile-ci/compose.yaml)

supervisors=()
stop_supervisors() {
  if (( ${#supervisors[@]} )); then
    kill "${supervisors[@]}" 2>/dev/null || true
    wait "${supervisors[@]}" 2>/dev/null || true
  fi
}
trap stop_supervisors EXIT

docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \
  --entrypoint /app/.venv/bin/python dm-profile-linux:office - < infra/profile-ci/fixtures.py > "$output/fixtures.zip"
unzip -o -q "$output/fixtures.zip" -d "$output/fixtures"
"${compose[@]}" up -d --wait --wait-timeout 60 postgres valkey
"${compose[@]}" run --rm -T --no-deps init
"${compose[@]}" run --rm -T --no-deps back alembic upgrade head
"${compose[@]}" up -d basic enhanced basic-pdf enhanced-pdf back worker worker-enhanced front
for service in strict strict-pdf; do
  (
    while "${compose[@]}" run --rm -T --no-deps "$service"; do :; done
  ) > "$output/$service.log" 2>&1 &
  supervisors+=("$!")
done
for port_path in 18361/ready 15361/api/health; do
  curl --retry 60 --retry-delay 2 --retry-connrefused --retry-all-errors --fail --silent --show-error \
    "http://127.0.0.1:$port_path" > /dev/null
done
bun infra/profile-ci/matrix.ts "$PWD" "$output" | tee "$output/matrix.jsonl"
docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v "$output/pdf:/proof/pdf:ro" --entrypoint /app/.venv/bin/python dm-profile-linux:pdf \
  - /proof < infra/profile-ci/verify-pixels.py | tee "$output/pdf-rgb.jsonl"
"${compose[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U profile_lab -d profile_lab -At <<'SQL' | tee "$output/jobs-lanes.tsv"
SELECT processing_policy->>'profile', processing_lane, kind, status, count(*)
FROM jobs GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jobs WHERE processing_policy->>'profile' = 'enhanced' AND processing_lane <> 'enhanced'
  ) OR (
    SELECT count(DISTINCT kind) FROM jobs WHERE processing_policy->>'profile' = 'enhanced'
  ) <> 7 THEN
    RAISE EXCEPTION 'Missing enhanced jobs or incorrect lane';
  END IF;
END $$;
SQL

(
  cd front
  export E2E_BASE_URL=http://127.0.0.1:15361
  export E2E_OPERATOR_QUEUE=true E2E_OFFICE_FORMAT_FIXTURES="$output/fixtures"
  bunx --no-install playwright test e2e/operator-queue.smoke.spec.ts \
    --project=smoke --reporter=list --output="$output/browser-results"
) 2>&1 | tee "$output/operator-queue.log"
