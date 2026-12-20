# Parallel processing benchmark

The [paired local measurements](parallel-evidence/measurements.md) include all
five repetitions at each session count, resource charts, successful/failed
session counts and the full ZIP and one-DOCX controls. The
[baseline matrix](parallel-evidence/baseline-matrix.json) and
[corrected-candidate matrix](parallel-evidence/corrected-matrix.json) record
the exact profile and format cases exercised on each runtime.

Use a disposable copy of the profile CI Compose project, synthetic fixtures from
`infra/profile-ci/fixtures.py`, a separate PostgreSQL database and an independent
temporary-access frontend at 127.0.0.1:15361. The browser and load generator use
the same Next proxy. Use the role and migration procedure from SECURITY.md.
Configure both measured stacks with the same VM resources, admission limits and
1.5 CPU / 1536 MiB per native runner. Record available VM resources, other active
workloads, build revision, architecture and resource limits alongside results.

### Recreate the local stand

From the root of each revision under test, build the four profile CI images
using the architecture and Dockerfiles in the profiles job, tagging each
revision under its own local image repository. All four builds must use the
same native architecture for both variants. Run the benchmark commands below
from the checkout containing this harness, including when testing older images.
Pass the tested revision's `infra` directory to `seed-load.sh` so its role SQL
matches the schema, including the pre-0013 grants for an older baseline. The following
Bash example chooses an unused pair of lab ports and a new project name.
Omit `--parallel` and `enhanced-2` for N=1.

```bash
set -eu
images=dm-load-candidate
project=dm-load-candidate-local
output="$PWD/.parallel-lab/$project"
mkdir -p "$output/fixtures"
python3 infra/profile-ci/load-compose.py "$output/compose.json" --project "$project" \
  --images "$images" --parallel --front-port 25361 --api-port 28361
dc=(docker compose --env-file /dev/null -p "$project" -f "$output/compose.json")
bash infra/profile-ci/seed-load.sh "$output/compose.json" infra
docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m --entrypoint /app/.venv/bin/python \
  "$images:office" - < infra/profile-ci/fixtures.py > "$output/fixtures.zip"
unzip -q "$output/fixtures.zip" -d "$output/fixtures"
"${dc[@]}" up -d basic basic-pdf enhanced enhanced-2 enhanced-pdf back worker worker-enhanced front
export PROFILE_CI_BASE_URL=http://127.0.0.1:25361
curl --retry 60 --retry-all-errors --retry-delay 1 -fsS http://127.0.0.1:28361/ready
```

For the N=2 profile matrix, run one host supervisor per strict family.
The N=1 control uses the serial launch loop from `infra/profile-ci/run.sh`.
Record the supervisor PIDs and stop them after draining the stand. The timed
load scenarios use enhanced runners.

```bash
python3 infra/strict-standby.py strict -- "${dc[@]}" & strict_pid=$!
python3 infra/strict-standby.py strict-pdf -- "${dc[@]}" & strict_pdf_pid=$!
bun infra/profile-ci/matrix.ts "$PWD" "$output"
(cd front && E2E_BASE_URL="$PROFILE_CI_BASE_URL" E2E_OPERATOR_QUEUE=true \
  E2E_OFFICE_FORMAT_FIXTURES="$output/fixtures" bunx --no-install playwright test \
  e2e/operator-queue.smoke.spec.ts --project=smoke --output="$output/browser-results")
```

The generator assigns a project-local jobs volume, database volume and
separate socket volume per runner, including the second enhanced Office
runner. Only backend and frontend ports are published on loopback.
`--runtime-volume` optionally mounts the same project-private Linux source
volume read-only into every API, worker and parser. Seed it once from an
immutable, sanitized application tree with files 0644 and directories 0755:
`COPYFILE_DISABLE=1 tar -C "$frozen_src" -cf - . | "${dc[@]}" run --rm -T --no-deps source-init`.
Record its manifest separately from the base images, and use the same mount
type on both measured stacks. For a host Next build, omit the
Compose front service, use the generator's front environment and set
`BACKEND_INTERNAL_URL` to the generated loopback API URL and `PORT` to the
chosen front port. After recording results stop only this project's
supervisors and use `"${dc[@]}" down -v` for its disposable resources.

Start the sampler before application traffic. Recreate the measured application's
workers and runners, wait for readiness and separate the first (process-cold) run
from one warmup and five measured repetitions. A process restart preserves OS page
caches. Do not run Playwright, builds, or a second benchmark against the measured
stack during a measurement window. Compare identical workloads on both stacks.

```sh
python3 infra/profile-ci/sample-cgroups.py "$project" "$output/cgroups" &
sampler=$!
bun infra/profile-ci/load.ts "$output/fixtures" zip 1 1 > "$output/cold.jsonl"
bun infra/profile-ci/load.ts "$output/fixtures" zip 1 1 > "$output/warmup.jsonl"
bun infra/profile-ci/load.ts "$output/fixtures" zip 1 5 > "$output/zip.jsonl"
bun infra/profile-ci/load.ts "$output/fixtures" office 1 5 > "$output/single-docx.jsonl"
bun infra/profile-ci/load.ts "$output/fixtures" isolation 2 5 > "$output/isolation.jsonl"
for n in 5 10 30; do
  bun infra/profile-ci/load.ts "$output/fixtures" office "$n" 5 > "$output/office-$n.jsonl"
  bun infra/profile-ci/load.ts "$output/fixtures" mixed "$n" 5 > "$output/mixed-$n.jsonl"
done
kill "$sampler"
uv run --no-project infra/profile-ci/summarize-load.py "$output/cgroups" "$output"/*.jsonl > "$output/summary.ndjson"
```

Each repetition logs in independently before its timed interval. Before a burst
of thirty, the generator leaves a 61-second idle authentication window for the
temporary session creation limiter. Uploads, reviews and rejections are counted
on the first attempt. All sessions
upload through one frontend, with identical filenames and independent synthetic
DOCX markers. ZIP measures the enhanced DOCX/XLSX/RTF cycle from upload through
child review, PATCH/confirm of every child, package download and streamed restore.
It checks all three recovered byte streams against that session's input.
The `office` burst ends at actionable DOCX review, and mixed bursts alternate OCR PDF and DOCX, starting with PDF
(3:2 at five sessions, 5:5 at ten, 15:15 at thirty). The client uses the same
synthetic PDF buffer and rebuilds each DOCX with its own marker. All input
preparation and logins complete before the timer. The client then launches
requests in input order, alternately PDF first and DOCX; the two use separate
HTTP routes. Per-format admission counts describe this dispatch pattern. `isolation 2` checks review, source, keys
and result access across sessions after confirmation and verifies the marker in
each owner's output. None of these scenarios writes documents, cookies or keys
to its measurement output.

Latency uses nearest-rank p50 and p95 for successful sessions within a burst.
Acceptance latency is the HTTP upload/202 round trip. Ready latency includes the
250 ms polling interval. For ZIP, the total also includes confirm, packaging and
byte-verified restore. Throughput counts successful scenarios per wall minute.
Report counts at each burst size, including every rejected or failed session.
A successful three-child ZIP counts as one cycle and three restored documents.
Use the five independent one-user DOCX review latencies for the single-job baseline
and compute their nearest-rank p95 separately from the burst measurements.

The sampler reads cumulative cgroup v2 counters and memory.current approximately
at synchronized one-second boundaries in each API, worker and persistent parser container. The joiner uses only samples inside each burst.
CPU is core equivalents. Peak cgroup memory includes charged caches. Throttle and
I/O pressure are cumulative seconds within the sampled interval. VM iowait comes
from /proc/stat in the API container and includes workloads outside the stand.
For native daemons, a PID 1 child indicates a subprocess was live at that instant.
Sampling can miss short tasks. Host frontend RAM and CPU are outside container
measurements when Next runs on the host. Run the DB queue sampler in a separate shell for the workload window. It emits only epoch seconds, lane, kind, queue depth, active
count and oldest queued age.

```bash
"${dc[@]}" exec -T postgres psql -Xq -U docmasker_runtime -d profile_lab \
  < infra/profile-ci/sample-queue.sql > "$output/queue.tsv"
```

At the end, stop the observer at the database and wait for the client to exit.
Killing the attached Compose command alone can leave `psql` running in the
container. Scope the following termination to the single-purpose stand DB:

```bash
"${dc[@]}" exec -T postgres psql -XqAt -U docmasker_runtime -d profile_lab -c "
  SELECT pg_terminate_backend(pid) FROM pg_stat_activity
  WHERE datname=current_database() AND usename=current_user
    AND application_name='dm_load_queue_observer' AND pid<>pg_backend_pid()"
```

To compare measured warm repetitions, join their JSONL files only (exclude cold,
warmup, and isolation) and run the chart generator on the two resulting NDJSON
files. Throughput sums successful documents and wall time across all repetitions,
including partially accepted bursts. Review p95 pools successful request
histograms. The resource and rejection panels show the median burst value. The memory panel
sums sampled peaks per Office runner, which can occur at different instants.

```sh
uv run --no-project --with matplotlib infra/profile-ci/plot-load.py "$output/comparison.png" N1="$baseline/summary.ndjson" N2="$candidate/summary.ndjson"
```

Extended samples record lifetime cgroup memory.peak, memory.swap.current,
VM MemAvailable, SwapFree and swap page counters. The stage CPU estimates for a
single ZIP count CPU milliseconds strictly inside each stage; stages shorter
than two sample instants have no estimate. Record the cold and warmup results
beside the measured repetitions. Never infer a production limit from the local VM.

For exact DB timing inside each client window, run `infra/profile-ci/measure-jobs.sql`
with psql variables `start_ms=started` and `end_ms=started+wall_ms` as the restricted
runtime role. It returns completed job counts and p50/p95 queue, execution and
total seconds by lane, format and operation. Queue time uses the latest claim on
a retried job. A ZIP restoration streamed by the API has no durable job record.

For physical overlap correlate `office-overlap.sql` (the same start_ms/end_ms
arguments) with `simultaneous_native.longest_sampled_span` in the summary. The
SQL exports the two completed enhanced Office execution intervals. The sampler
pairs only the first and second enhanced Office service, including their profile
CI and deployment service names. Each end of a sampled span includes the VM
daemon PID and the child PID in the container namespace. Consecutive samples
must show the same two children, with observations at most 100 ms apart. The
report distinguishes an observed zero from missing joint samples. A single
sample has no observed duration. PostgreSQL execution includes work outside the
native child, so compare the two data sources using their wall-clock timestamps.

## Reproduce the worker and database faults

Use a fresh fault project for each controller invocation. Run it separately
from the timed load and profile matrix. The generator adds a unique run label
to every service, a 30-second lease and both enhanced Office runners. Use a
locally built candidate image set that includes migration 0013, with two unused
loopback ports. The controller talks directly to the private test API and uses
the generated temporary-auth bridge. No frontend or strict supervisor is needed.

```bash
set -eu
images=dm-load-candidate
project="dm-load-fault-$(date +%s)-$$"
output="$PWD/.parallel-lab/$project"
mkdir -p "$output"
python3 infra/profile-ci/load-compose.py "$output/compose.json" --project "$project" \
  --images "$images" --parallel --faults --front-port 25362 --api-port 28362
uv run --project back python infra/profile-ci/faults.py "$output/compose.json" --check-config
dc=(docker compose --env-file /dev/null -p "$project" -f "$output/compose.json")
bash infra/profile-ci/seed-load.sh "$output/compose.json" infra
"${dc[@]}" up -d basic basic-pdf enhanced enhanced-2 enhanced-pdf worker-enhanced back
uv run --project back python infra/profile-ci/faults.py "$output/compose.json" > "$output/faults.jsonl"
cat "$output/faults.jsonl"
# After collecting the evidence, retire only this disposable project.
"${dc[@]}" down -v
```

The offline `--check-config` validates the generated file. At runtime the
controller pins the local Unix Docker endpoint and exact container IDs,
verifies the run label, Compose file path, project-owned volumes and their
live consumers, private network and loopback-only API. It requires empty job
history, a healthy API, and access to `profile_lab` as `docmasker_runtime`.
Keep this project dedicated to the controller until it finishes.

Each scenario creates an enhanced DOCX review using generated text and two
independent temporary sessions. Before injecting the fault the controller joins
the job and reservation by ID and lease token, verifies attempt one and observes
a child under PID 1 in that exact Office slot. A missing observation fails the
test before any signal. The four default scenarios are:

| Scenario | Action | Required result |
|---|---|---|
| `cancel` | Owner cancels via the job API. | Cancelled on attempt one, no result. |
| `term` | SIGTERM to the captured enhanced worker, wait for exit, restart that container. | Ready review on attempt one. |
| `kill` | SIGKILL to the same worker, restart that container. | Ready review on a later attempt. |
| `outage` | Stop the captured PostgreSQL container with zero grace, hold it stopped for 33 seconds, restart it. | Runtime role and API become ready, review succeeds on a later attempt. |

For a subset, repeat `--scenario` in the desired order on a fresh project.
The controller allows up to seven minutes for PostgreSQL recovery. It checks
denial of the other owner's job result and document, the owner's access to the
completed review, zero running/cancelling jobs and idle children in both
enhanced runners. It reports only scenario, terminal status, attempts, active
count and elapsed seconds. On a failure, keep the stand for inspection;
the controller attempts to restart each exact container it stopped.

The original stand-specific controller results in `PARALLEL_ACCEPTANCE.ru.md`
refer to an intermediate runtime. The reusable controller subsequently passed
all four scenarios on final runtime manifest `45248548`. The evidence records
the full source and image digests, live container verification, outcomes and
teardown. [Final worker fault results](parallel-evidence/worker-faults-final.json).

### Instrumented single-DOCX review

The [follow-up measurements](parallel-evidence/p95-followup.md) record the
predeclared cohort, stage timings, source manifests and outstanding cold-submit
latency.

The diagnostic probe on the disposable API records numeric time spent staging
a multipart upload, in owner-scoped Office and job repository methods and in
individual file writes and fsync calls. Stage durations are nested. To attribute
disk flush time, sum the fsync durations and compare against server wall time.
Keep the first cold document separate from the warm measurements. Compare the
client's time to actionable review with three distinct observations: HTTP submit
time, the durable job's queue/execution interval, and post-completion review
materialization. A completed database job can precede an actionable document
review. The final pair also observes the worker's completion callback and API
state polling. Query only fixed operation/suffix names and timestamps on the
generated stand; exclude document, job, owner and session identifiers.

The [strict standby qualification](parallel-evidence/strict-standby-local.json)
records the seven-format pass, pixel comparison, Chromium mixed queue,
host-supervisor crash adoption and controlled unavailability on the
`088c02bc` runtime. Individual Office bank rotations spanned 0.532–21.007 s.
The other bank could accept work during replenishment.
