# Parallel Office processing on a single Linux host

Status: candidate for isolated validation. Production authorization and VM100
acceptance are independent of the local test result.

## Decision and objections

| Option | Proposal | Operational objection | Decision |
|---|---|---|---|
| A | Raise `JOBS_CONCURRENCY` in each worker. | Extra threads can overlap an Office job and a PDF job. The PG predicate still excludes a second Office job in the same lane. A single socket has one serial supervisor. Extra threads each warm a masker and compete for connections. | Keep as control. |
| B | Give each eligible enhanced Office slot its own Linux container, socket, root volume and cgroup. Reserve resources before claiming. | The PG lease and the external native process have different lifetimes. Direct operations must enter the same budget. An unavailable second runner reduces capacity. | Selected. Strict Office and global PDF stay at one. |
| C | Duplicate a complete worker, native routes and workspaces with a common PG admission decision. | The duplicate worker adds a process, warmed detection state, DB pool and sweeper even when idle. Direct calls still need admission. Capacity depends on the available profile-specific runners on each replica. | Defer until measurements justify this cost. |

Sharing a root would share socket names, daemon startup unlink and orphan sweep.
Sharing a socket would queue in its listen backlog and hide work from PG.
Removing the Office predicate alone cannot establish either resource ownership
or publish authority. ADR-0003 keeps PG authoritative. Valkey is a disposable
cache. Authenticated durable jobs skip it and use owner-scoped spool reads.

Basic and strict use the shared job lane. Enhanced has its own lane. Missing
historical policy metadata can include a strict operation. Preserve the recorded
route, bound such work conservatively, and refuse unavailable strict routing.
Strict supervisor startup creates a fresh container and once.sock, unlinks the
listener on accept, acknowledges this single client and exits. Connecting to
probe readiness consumes its one request.

## Resource envelope

VM100 figures supplied by the owner: 16 vCPU pinned to socket 0 (14C/28T),
6 GiB RAM, about 4.3 GiB available under baseline load. Two occupied 1536 MiB
runner cgroups reserve 3072 MiB. At the same snapshot that leaves about 1.3 GiB
before incremental worker memory. An Office pair plus another 1536 MiB PDF
would exceed this budget. A PDF competes for an existing permit. Treat the
1 GiB MemAvailable floor as a measured acceptance condition. A cgroup memory
limit is a ceiling and does not preallocate memory.

Each active executor thread has its own warm masker. The API owns a separate CPU
pool and IO pool. The dedicated enhanced worker adds one warmed thread at N=2.
Use the sum of per-process pool sizes plus overflow across API and workers, along
with migration, sampler and administration connections, when sizing PostgreSQL.
With one API process, one shared worker and one enhanced worker, the example
settings (pool 5 + overflow 5) give a ceiling of 40 application connections:
the API has separate auth and jobs pools, each worker opens one jobs pool, and
Office metadata reuses its process's jobs pool. Multiply by actual API process
count or replicas when applicable. Two enhanced execution threads, two independent
heartbeat threads and one polling thread can simultaneously need five connections.
A job thread never owns a transaction during native execution. Polling,
heartbeats and finalization also need DB connections. A 16/24-vCPU, 64/128-GB
host requires a new CPU, RAM, DB and native-parser saturation experiment before
changing these bounds.

## Observability

Run `psql -X -v ON_ERROR_STOP=1 -f infra/parallel-queue-metrics.sql` against
the migrated dedicated database using the restricted runtime role. The query
only returns aggregates. Timing arrays hold p50 and p95 for successful jobs
finished in the past five minutes, over retained rows. Submission-to-start
includes staging, retry delay and time to the last attempt. Execution measures
that last attempt. A confirmed Office document or completed PDF apply counts as
one exported document; workflow steps have a separate operations/minute metric.
The oldest queued age and reservation counts feed a two-slot saturation alert.
An opt-in Linux host monitor emits `saturation_alert` at warning priority
after two consecutive true samples and `saturation_cleared` on the next
confirmed false. Missing or invalid observations emit `database_unknown`
at error priority. A valid sample emits `database_recovered` after an
outage. Unknown observations interrupt pending alerts and preserve an active
alert until a confirmed clear. Duplicate states are silent. Events go to
local syslog with identifier `kashtanka-parallel` and to stdout.

On an authorized host with Python 3.10+ and psql, point libpq's `PGHOST`,
`PGPORT` and `PGDATABASE` at the dedicated monitored database, and set
`PGPASSFILE` to a mode-0600 passfile for `docmasker_runtime`. Start
`python3 infra/parallel_alert.py` in the foreground or under the local
service manager. On a systemd host use `journalctl -t kashtanka-parallel` to
read transitions. Each sample opens one read-only connection, sets a
three-second connect and SQL timeout, and has an eight-second subprocess
deadline. The next sample starts 15 seconds after the previous one finishes.
The monitor holds transition state in memory and starts fresh on restart.
Its predicate is shared with the metrics query via
`infra/parallel-queue-saturation.sql`. Both SQL files must be present when
running the metrics script with psql. To check the transition sequence
offline, run `(cd infra && python3 -B -m unittest -v test_parallel_alert)`.

During a database outage a direct operation that cannot acquire its reservation
returns HTTP 503 with `dependency_unavailable`. No document handler starts.

Reservations can persist while a native supervisor drains or a slot is
quarantined. Use runner-child activity samples, cgroup memory, OOM, CPU,
iowait and VM swap in the isolated workload evidence to interpret them.
The sampler and repeat procedure are in `PARALLEL_BENCHMARK.md`.

## Candidate settings and rollback

| Variable | Default | Use |
|---|---:|---|
| PARALLEL_PROCESSING | false | Activate only with migration 0013, reviewed grants and guarded runner images. |
| ENHANCED_RUNNER_SOCKET_2 | unset | Second enhanced Office volume and listener. |
| PARALLEL_TOTAL_LIMIT | 2 | All concurrent durable and direct reservations in candidate mode. |
| PARALLEL_SHARED_LIMIT / PARALLEL_ENHANCED_LANE_LIMIT | 1 / 2 | Per-lane caps. |
| PARALLEL_ENHANCED_PROFILE_LIMIT | 2 | Enhanced profile cap. Strict and basic stay at one. |
| PARALLEL_NATIVE_LIMIT | 2 | Cross-profile native capacity. Global PDF cap stays at one. |
| PARALLEL_FORMAT_LIMITS | {} | Individual limits for txt, docx, xlsx, rtf, xlsm, pdf and zip. The optional generic limit counts all in-process formats together. Office batches charge zip. An unknown format counts against each specific format limit. |
| PARALLEL_MEMORY_MB / PARALLEL_CPU_MILLIS | 3072 / 3500 | Sum of concurrent reservations. Each charged job requests 1536 MiB. |
| NATIVE_CAPACITY_REQUIRED | unset | Guard handshake in the credential-free supervisor; use 1 on every candidate parser. |

Every process must share the same configuration, PostgreSQL and private jobs
spool. The stage-1 overlay is for one Linux kernel and shared local filesystem
with flock and Unix FD passing. API and workers retain separate mounts from
parsers. Each runner receives only its own work root. The added enhanced volume
needs the same private 100:101 ownership and 0700 directory permissions as the
first. Do not set worker concurrency above the pool capacity. Check actual
resolved compose limits, including any site overlays, before enabling traffic.

1. Quiesce new document operations and direct calls. Stop claiming, drain the
   old workers and stop the old one-use supervisors. Verify no old native
   processes remain, including during a cancelled job. Keep PG and all job,
   document, cache and artifact volumes. Deploy matched versions of API,
   workers, one-use supervisors and persistent runners together.
2. Upgrade Alembic as migrator and apply the reviewed runtime grants. Check
   effective permissions with the restricted role. Start the private volumes
   and runner daemons, then the workers and API. Verify both enhanced mounts,
   live listeners, limits, global PDF exclusion and strict fail-closed behavior
   on the authorized isolated stand before resuming submissions.
3. For rollback, quiesce and drain in the same order. Confirm independent
   native processes, direct calls and supervisors have terminated. Disable PARALLEL_PROCESSING and NATIVE_CAPACITY_REQUIRED together, remove
   the second runner and restore the previous worker concurrency. Keep the
   release containing the guarded file publication and cleanup fixes. A full
   binary downgrade to dd48515 restores its known stale-worker deletion race. Leave migration
   0013 in place. Legacy jobs and successful artifacts retain their original
   file names and ownership checks. Never clear queued rows or recreate the
   spool. Verify a previously queued synthetic job completes after restart.
4. Treat a nonempty capacity pin left by an abruptly killed supervisor as
   unavailable. Only reconcile after independently verifying that every process
   that could own that physical work has stopped. A process restart, missing
   socket or elapsed database lease on its own does not establish this.

### Strict supervision and physical recovery

For the candidate, set `PARALLEL_PROCESSING=true` in **both host service
manager environments** that invoke `infra/office-once.sh` and
`infra/pdf-once.sh`. The scripts pass the required guard handshake into every
new one-use container. Removing that host setting returns the original
supervisor behavior. A readiness probe checks the listener and the held
`.runner-alive` inode without connecting. A second guarded daemon cannot
replace a listener on the same root.

After admission, the API or worker sends only locked capacity-file descriptors
over the private Unix connection. The trusted supervisor marks the permits
dirty before launching native work. The parser receives none of the descriptors.
A socket runner is the init process of its dedicated container. After normal
execution its Linux subreaper kills and waits for adopted descendants, including
detached process groups, before clearing the markers.

Local PDF and spelling work each use two credential-free processes in the
existing caller cgroup. The guardian and its child monitor each register as a
Linux subreaper. A private pipe signals caller death to the guardian, and a
second pipe signals guardian death to the monitor. If the monitor dies, the
guardian adopts its descendants, kills them, waits for them to exit and clears
the original locked permits. If the guardian dies, the monitor observes EOF and
performs that cleanup. The local PDF path also retains the spool-wide PDF lock.
Spelling sends text through a separate input descriptor mapped to the native
program's stdin. Keep its native execution deadline at three seconds.
This topology needs no additional Linux privileges. On the isolated Docker
runtime, UID 100 had zero effective capabilities, seccomp mode 2, and returned
EPERM for unshare of a new user, PID, or combined user/PID namespace.

The six Linux fault tests kill the caller, guardian and monitor separately for
each local path. Each run uses a synthetic parser with a detached child and
requires both PIDs to disappear before the original clean slot is reusable.
A synthetic observation of the two supervision processes measured combined RSS
of 28.6–28.8 MiB for local PDF and 29.8–30.0 MiB for spelling. This includes
shared pages counted twice and excludes the parser. Include the two processes
in live cgroup samples when evaluating the VM memory floor.

If both local subreapers are lost, or an entire guarded socket runner container
dies mid-operation, its persistent dirty markers quarantine its resources.
Use **offline maintenance** when clean termination cannot be proved. Disable
automatic startup and one-use supervisors, quiesce requests and stop the entire
dedicated Compose project, including DB and cache. Keep its volumes. Confirm
the affected processes are gone and no other host, manual process or external
volume consumer uses this private deployment. Run on the Docker host:

```sh
infra/reconcile-parallel-offline.sh PROJECT JOBS_VOLUME LOCAL_API_IMAGE
```

Use the exact project, its existing named jobs volume and the matching local
candidate API image. The host checks Compose ownership, container states and
consumers of project volumes. A temporary unprivileged offline helper takes
exclusive locks on the full known set, validates the marker files, and clears
only the one-byte crash markers. It preserves the inodes and leaves artifact
contents and DB rows alone. Clean DB reservations retire on subsequent
admission. A refusal requires resolving the reported maintenance condition
before retrying. Production use requires a separately verified maintenance
window and rehearsal.


Office archive downloads validate ownership, expiry, confirmation and selected
batch membership before requesting the ZIP budget. An incomplete selection
keeps its 409 response while the lane is occupied. An eligible selection
can return 429. Batch assembly rechecks the parent under its deletion lock
and every selected child under its document lock. A single archive rechecks
download eligibility after admission and before reading its document/key pair.

### Strict one-use standby on one host

With `PARALLEL_PROCESSING=true`, start the existing `infra/office-once.sh`
and `infra/pdf-once.sh` host services under the same dedicated account and
Compose project as before. The host requires Python 3.10+ and Docker Compose.
Each service runs two banks. Each bank has two stable container names. At most
one generation per bank runs, and one fresh replacement is pre-created and
remains stopped. At turnover the host starts the verified, never-run replacement
before removing the finished generation. A stopped replacement retains its
Docker layer and mount configuration and has no process or resident memory.
Each running container has its own PID
namespace, writable temporary state and cgroup. Both generations of a family
mount the family's private exchange volume. The waiting process blocks on
`.runner-turn` before it can enumerate the volume, bind a socket or start a
parser. One holder publishes `.runner-alive` after binding its listener and
unlinks the socket on accept. It reaps native descendants before returning its
only response. A waiting generation then binds a fresh socket at the configured
path. Readiness probes must never connect to a one-use listener.

An idle generation still uses memory. Include both additional waiting processes
in live host/cgroup memory measurements. The per-container ceilings remain
1536 MiB. Admission permits one strict native operation across Office and PDF.
If both generations have been consumed faster than Docker can replace them, the
existing bounded startup deadline still applies.

Drain jobs and direct requests before enabling, upgrading or stopping the
supervisors. SIGTERM asks the listener to drain accepted native work and removes
the managed generations after exit. The host does not escalate a drain to
SIGKILL. Host SIGKILL leaves at most two running and two stopped or finished
generations per family. On restart under the same account,
project, environment and Docker context the supervisor checks the effective
user, image ID, command, environment, mounts, network, privileges and resource
limits before reattaching to those containers. A
configuration mismatch or unexpected nonzero exit stops the supervisor. On a
drained stand, inspect the named containers' Compose labels and image IDs,
remove only the stale generations belonging to that service and restart. A
dirty native permit still requires the offline reconciliation procedure above.

### Optional two-slot basic Office

BASIC_RUNNER_SOCKET_2 designates an independent private basic runner root.
PARALLEL_BASIC_PROFILE_LIMIT defaults to 1. To opt into two basic Office jobs,
set it and PARALLEL_SHARED_LIMIT to 2, JOBS_CONCURRENCY=2 on the shared worker,
and PARALLEL_CPU_MILLIS=4000 on all admission participants. The conservative
basic reservation is 2000 millicores per job, even where a site limits each
runner to 1.5 CPU. Total/native limits remain 2 and memory remains 3072 MiB.
PDF remains globally 1 and strict retains its single profile reservation.
Keep all socket configuration and private mounts consistent between processes.
The optional infra/compose.parallel.basic.yaml extends the existing parallel
overlay. Mirror the site's first basic runner CPU cap on its second instance.
Rollback drains native work, restores the saved images/configuration and removes
the second basic endpoint from routing. No database migration is required.
