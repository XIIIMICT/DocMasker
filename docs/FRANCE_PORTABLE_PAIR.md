# France · portable pair release runbook

Status: preparation only. No PR, publication, production migration or traffic switch is authorized by this document. The reviewer must approve the exact artifact and a separate deployment window. Use synthetic data for every rehearsal.

## 1. Identify the target

Record the current release digest, image digests, Compose project, active services, mounts, DB revision and reverse-proxy upstream. Keep the old image set and private configuration for rollback. Do not print environment variables, YAML, passwords or document content.

```sh
uname -m
uname -r
docker version --format '{{.Client.Version}} / {{.Server.Version}} ({{.Server.Arch}})'
docker compose version
docker system df
df -h
docker ps --format '{{.Names}} {{.Status}} {{.Ports}}'
ss -lntup
```

Require native x86_64 / linux-amd64 on staging. The local run used ARM64, Docker Engine 29.9.3 and Compose v5.7.1. Verify support for include, !override, --wait, profiles, long env_file syntax and checksummed Dockerfile ADD. Reject a wrong architecture, insufficient free space for both releases, an unsupported Compose file or a missing sandbox mechanism. Do not restart the shared daemon, prune shared caches or change the host firewall.

Use an independent staging VM or a fully isolated copy of the CI stack. A project name alone is insufficient on a shared host: production Compose hardcodes dm-postgres, dm-valkey, dm-net, dm-net-dev, dm-postgres-data and dm-jobs-data. Also isolate image tags, worker sockets, spool and backup mounts. Never point a rehearsal at production credentials or volumes.

## 2. Assemble and verify

In the approved release root use the existing protected .env with a verified origin. Set OFFICE_CONFIRMATION=true, ORIGINAL_RECOVERY=true, RTF_IMPORT=true and NEXT_PUBLIC_RTF_IMPORT=true before building. Keep XLSM and batch flags at their separately approved values. Set CACHE_TTL_SECONDS=7200 and keep JOBS_TTL_SECONDS=3600 or a shorter existing value. Never use temporary login for confidential files. Preserve the existing production auth policy. Inventory any v1 keys before changing mounts. Only an installation with existing v1 capsules should include infra/compose.office.legacy-keys.yaml and the original read-only volumes. A new key cannot restore legacy files.

Use a site-specific final override for loopback-only front publication if a host proxy terminates TLS. The stock front mapping publishes on all interfaces. Verify effective bindings before starting. Back must stay loopback-only, PostgreSQL internal or loopback, Valkey private, parsers networkless. Preserve current TCP and UDP 443 owners and other virtual hosts. Confirm the trusted proxy, certificate chain, SNI, upload size and timeouts using synthetic files. Never disable TLS verification in release automation. Audit the existing build-time exceptions in back/Dockerfile and front/Dockerfile against the approved CA policy before release.

Example for an isolated host, with the reviewed project name and any required site and legacy overlays applied consistently to supervisors as well:

```bash
export COMPOSE_PROJECT_NAME=docmasker
dc() {
  docker compose -f compose.yaml -f infra/compose.office.yaml \
    -f infra/compose.office.strict.yaml -f infra/compose.pdf.strict.yaml \
    --profile prod --profile strict "$@"
}
dc config --quiet
dc build back worker front office-runner pdf-once
dc run --rm --no-deps -T --entrypoint /app/.venv/bin/python office-runner -c 'import ctypes,platform; a=ctypes.CDLL(None).syscall(444,0,0,1); print(platform.machine(),a); assert platform.machine()=="x86_64" and a>=6; ctypes.CDLL("libseccomp.so.2")'
for service in office-runner pdf-once; do
  dc run --rm --no-deps -T --entrypoint sh "$service" -ec 'id; command -v tesseract; tesseract --version; tesseract --list-langs; grep -E "NoNewPrivs|CapEff|Seccomp" /proc/self/status'
done
dc run --rm --no-deps -T --entrypoint /opt/libreoffice26.8/program/soffice.bin office-runner --version
```

Check rus, eng and osd. Expected local paths were /usr/share/tesseract-ocr/5/tessdata on the Office image and /usr/share/tessdata on Alpine. Verify LibreOffice 26.8.2.2, matching API/worker/PDF OCR runtime digests, UID:GID 100:101, no capabilities, no-new-privileges, read-only root and no network. Run the ABI probe on pdf-once too. A library load and the container's inherited seccomp mode alone do not prove child confinement. Require actual strict OCR and negative tests with a stopped staging supervisor, denied canary and network access. No fallback is allowed.

## 3. Migrate and start

1. Notify operators of the two-hour deadline. Export required older pairs before cutover. Stop new submissions, drain active jobs and stop only the affected application workers. Take a consistent protected PostgreSQL backup and verify a restore on staging. Do not create extra copies of user documents for testing.
2. On a clean isolated host only, provision the approved database and queue. For production use the existing data services. Check DB role and schema ownership, available connections and Valkey ACLs. Run the following only after approval and before starting application traffic.

```sh
dc run --rm --no-deps -T back alembic current
dc run --rm --no-deps -T back alembic upgrade head
dc run --rm --no-deps -T back alembic current
```

Require exactly 0011_office_retention (head). It caps existing review and batch deadlines at creation plus two hours without extending earlier deadlines. Closing access is intentional. Downgrade will not re-open old material. Confirm no review or batch has expires_at later than created_at + interval '2 hours'. Check aggregate counts only.

3. Initialize the separate new strict-work and pdf-strict-work volume roots with owner 100:101 and mode 0700 before any API mount. Supervise infra/office-once.sh and infra/pdf-once.sh as two independent host services with the same project and volume names. Start one instance each before back and worker. Verify the two once.sock files. Never expose the Docker socket to the application. Start the regular runner, then back, worker and front.

```sh
dc up --no-build -d --wait office-runner
dc up --no-build -d --wait back worker front
dc ps
```

## 4. Decision and rollback

Check API /health and /ready, front /api/health, private session, TLS and ACLs before routing users. Test basic, enhanced and strict profiles. For RTF with PNG and JPEG, inspect the DOCX for [RTF_IMAGE_1] and absence of word/media. Validate merged and nested tables. For RTF, DOCX and XLSX compare SHA-256 after both pair and ZIP recovery in another session. Exercise TXT, PDF, wrong password, foreign keys and unavailable runners. Observe the actual worker removing a synthetic directory after expiry. Only staging may use simulated timestamps. Do not wait for a busy worker to delete files as a substitute for enforcing access denial at expiry.

Stop on any leak, failed migration, unavailable sandbox, silent fallback, missing language, wrong restoration, stale artifacts, unexpected public binding, regression of other services or resource saturation. Leave the prior upstream active until signed acceptance. If needed, drain the new stack and return to the approved compatible images and settings. Preserve the shorter retention deadline even under rollback. The older writer may issue longer deadlines, so block uploads until the cap is guaranteed. Never restore expired documents, rotate legacy keys, drop volumes or restore the live DB automatically. Recheck neighboring hosts and record the release digest and results.
