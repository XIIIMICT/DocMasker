"""Verify worker fencing and recovery against an empty synthetic fault stand."""

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from uuid import UUID, uuid4

import httpx2
from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE

LABEL = "io.docmasker.synthetic-fault-run"
SERVICES = ("back", "postgres", "worker-enhanced", "enhanced", "enhanced-2")
SCENARIOS = ("cancel", "term", "kill", "outage")
BRIDGE = "synthetic-profile-linux-bridge-not-for-use"
DATABASE = "postgresql+psycopg://docmasker_runtime:lab-runtime@postgres:5432/profile_lab"


class FaultError(Exception):
    """Report only a fixed diagnostic, never command output or HTTP data."""


def require(condition: bool, code: str) -> None:
    if not condition:
        raise FaultError(code)


def lab_settings(env: dict[str, str], service: str) -> bool:
    return (
        env.get("PARALLEL_PROCESSING") == "true"
        and env.get("DATABASE_URL") == DATABASE
        and env.get("AUTH_ACCESS_MODE") == "temporary"
        and env.get("AUTH_BRIDGE_SECRET") == BRIDGE
        and env.get("JOBS_LEASE_SECONDS") == "30"
        and (service != "worker-enhanced" or env.get("JOBS_WORKER_LANE") == "enhanced")
    )


def check_file(path: Path) -> tuple[str, str]:
    config = json.loads(path.read_bytes())
    name = config["name"]
    require(bool(re.fullmatch(r"dm-load-fault-[a-z0-9][a-z0-9-]*", name)), "wrong_project")
    services = config["services"]
    marker = services["back"]["labels"][LABEL]
    require(str(UUID(marker, version=4)) == marker, "invalid_fault_marker")
    for service in SERVICES:
        require(services[service]["labels"][LABEL] == marker, "mismatched_fault_marker")
    for service in ("back", "worker-enhanced"):
        env = services[service]["environment"]
        require(lab_settings(env, service), "wrong_synthetic_config")
    return name, marker


def wait[T](probe: Callable[[], T], seconds: int, code: str, *, interval: float = 0.2) -> T:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(interval)
    raise FaultError(code)


class Stand:
    def __init__(self, config: Path, project: str, marker: str) -> None:
        docker = shutil.which("docker")
        require(bool(docker), "docker_cli_missing")
        self.command = [str(docker)]
        self.env = os.environ.copy()
        host = os.environ.get("DOCKER_HOST")
        if os.environ.get("DOCKER_CONTEXT") or not host:
            host = self.docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        require(bool(host and host.startswith("unix:///")), "docker_endpoint_must_be_local")
        self.env.pop("DOCKER_HOST", None)
        self.env.pop("DOCKER_CONTEXT", None)
        self.command += ["--host", str(host)]
        self.ids = {}
        checked_volumes: set[str] = set()
        for service in SERVICES:
            container = self.docker(
                "ps",
                "--no-trunc",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={project}",
                "--filter",
                f"label=com.docker.compose.service={service}",
                "--filter",
                f"label={LABEL}={marker}",
            )
            require(
                bool(re.fullmatch("[0-9a-f]{64}", container)),
                "missing_or_duplicate_service",
            )
            self.ids[service] = container
            detail = json.loads(self.docker("inspect", container))[0]
            labels = detail["Config"]["Labels"]
            require(
                Path(labels["com.docker.compose.project.config_files"]).resolve() == config,
                "wrong_compose_file",
            )
            require(
                detail["HostConfig"]["RestartPolicy"]["Name"] in ("", "no"),
                "unexpected_restart_policy",
            )
            for mount in detail["Mounts"]:
                if mount["Type"] == "volume":
                    volume = mount["Name"]
                    if volume in checked_volumes:
                        continue
                    checked_volumes.add(volume)
                    users = self.docker("ps", "-q", "--filter", f"volume={volume}").splitlines()
                    local = self.docker(
                        "ps",
                        "-q",
                        "--filter",
                        f"volume={volume}",
                        "--filter",
                        f"label={LABEL}={marker}",
                        "--filter",
                        f"label=com.docker.compose.project={project}",
                    ).splitlines()
                    require(set(users) == set(local), "external_volume_consumer")
                    owner = self.docker(
                        "volume",
                        "inspect",
                        "--format",
                        '{{ index .Labels "com.docker.compose.project" }}',
                        mount["Name"],
                    )
                    require(owner == project, "shared_or_external_volume")
                else:
                    require(
                        mount["Type"] == "bind" and not mount["RW"] and mount["Destination"] == "/app/src",
                        "unexpected_mount",
                    )
            if service in ("back", "worker-enhanced", "postgres"):
                require(set(detail["NetworkSettings"]["Networks"]) == {project + "_default"}, "unexpected_network")
            if service in ("back", "worker-enhanced"):
                env = dict(value.split("=", 1) for value in detail["Config"]["Env"])
                require(lab_settings(env, service), "unexpected_live_role_or_settings")
            if service == "back":
                bindings = detail["NetworkSettings"]["Ports"]["8000/tcp"]
                require(
                    len(bindings) == 1 and bindings[0]["HostIp"] == "127.0.0.1",
                    "api_not_loopback_only",
                )
                self.url = f"http://127.0.0.1:{int(bindings[0]['HostPort'])}"
            if service == "postgres":
                require(
                    not any((detail["NetworkSettings"]["Ports"] or {}).values()),
                    "db_port_published",
                )
            if service.startswith("enhanced"):
                require(
                    detail["HostConfig"]["NetworkMode"] == "none",
                    "parser_network_enabled",
                )

    def docker(self, *args: str, check: bool = True) -> str:
        result = subprocess.run(
            [*self.command, *args], capture_output=True, text=True, timeout=90, check=False, env=self.env
        )
        if check:
            require(result.returncode == 0, "docker_command_failed")
        return result.stdout.strip() if result.returncode == 0 else ""

    def sql(self, query: str, *, check: bool = True) -> str:
        return self.docker(
            "exec",
            "-e",
            "PGCONNECT_TIMEOUT=2",
            "-e",
            "PGOPTIONS=-c statement_timeout=5000",
            self.ids["postgres"],
            "psql",
            "-XAtq",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "docmasker_runtime",
            "-d",
            "profile_lab",
            "-c",
            query,
            check=check,
        )

    def child(self, slot: int) -> bool:
        require(slot in (0, 1), "invalid_physical_slot")
        runner = self.ids[("enhanced", "enhanced-2")[slot]]
        return bool(self.docker("exec", runner, "cat", "/proc/1/task/1/children"))

    def readiness(self, client: httpx2.Client) -> None:
        role = "SELECT current_database() || '/' || current_user FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND NOT rolbypassrls"
        wait(
            lambda: self.sql(role, check=False) == "profile_lab/docmasker_runtime",
            420,
            "database_not_ready",
            interval=1,
        )

        def api_ready() -> bool:
            try:
                return client.get("/ready", timeout=3).status_code == 200
            except httpx2.RequestError:
                return False

        wait(api_ready, 120, "api_not_ready", interval=1)


def synthetic_docx() -> bytes:
    doc = Document()
    for key, rel in list(doc.part.rels.items()):
        if rel.reltype == RELATIONSHIP_TYPE.CUSTOM_XML:
            doc.part.drop_rel(key)
    for number in range(19):
        doc.add_paragraph(f"Учебная запись {number}. Почта qa@example.invalid.")
    buffer = io.BytesIO()
    doc.save(buffer)
    return buffer.getvalue()


def session(client: httpx2.Client) -> dict[str, str]:
    bridge = {"X-DocMasker-Auth-Bridge": BRIDGE}
    response = client.post(
        "/api/auth/sessions",
        headers=bridge,
        json={"provider": "temporary", "subject": str(uuid4())},
    )
    require(response.is_success, "synthetic_session_failed")
    return bridge | {"X-DocMasker-Session": response.json()["session_id"]}


def scenario(
    stand: Stand,
    client: httpx2.Client,
    kind: str,
    owner: dict,
    other: dict,
    sample: bytes,
) -> dict:
    start = time.monotonic()
    response = client.post(
        "/api/office/documents",
        headers=owner,
        files={"file": ("synthetic.docx", sample)},
        data={"processing_profile": "enhanced"},
    )
    require(response.is_success, "synthetic_upload_failed")
    document = UUID(response.json()["id"])
    job = UUID(stand.sql(f"SELECT review_job_id FROM office_reviews WHERE id='{document}'"))

    def claimed() -> bool:
        slot = stand.sql(
            f"SELECT r.slot FROM processing_reservations r JOIN jobs j ON r.job_id=j.id AND r.job_lease_token=j.lease_token "
            f"WHERE j.id='{job}' AND j.status='running' AND j.attempt=1 AND r.profile='enhanced' AND r.family='office'"
        )
        return bool(slot) and stand.child(int(slot))

    wait(claimed, 90, "no_observed_native_attempt")
    if kind == "cancel":
        require(
            client.delete(f"/api/jobs/{job}", headers=owner).status_code in (200, 202, 204),
            "cancel_failed",
        )
    else:
        service = stand.ids["postgres" if kind == "outage" else "worker-enhanced"]
        try:
            if kind == "outage":
                stand.docker("stop", "--time", "0", service)
                time.sleep(33)  # More than the required 30-second lease.
            else:
                stand.docker(
                    "kill",
                    "--signal",
                    "SIGKILL" if kind == "kill" else "SIGTERM",
                    service,
                )
            wait(
                lambda: stand.docker("inspect", "--format", "{{.State.Status}}", service) == "exited",
                120,
                "service_not_stopped",
            )
        finally:
            stand.docker("start", service)
        stand.readiness(client)

    def terminal() -> str:
        row = stand.sql(f"SELECT status || ',' || attempt FROM jobs WHERE id='{job}'")
        return row if row.partition(",")[0] in ("cancelled", "failed", "succeeded", "expired") else ""

    status, attempts = wait(terminal, 180, "job_not_terminal").split(",")
    require(
        status == ("cancelled" if kind == "cancel" else "succeeded"),
        "unexpected_terminal_state",
    )
    require(
        int(attempts) == 1 if kind in ("cancel", "term") else int(attempts) >= 2,
        "unexpected_attempt_count",
    )
    result = client.get(f"/api/jobs/{job}/result", headers=owner)
    if kind == "cancel":
        require(result.status_code in (404, 409), "cancelled_result_visible")
    else:
        require(result.status_code == 409, "internal_review_archive_visible")
        state = client.get(f"/api/office/documents/{document}", headers=owner)
        require(
            state.is_success and state.json()["state"] == "ready",
            "owner_review_not_ready",
        )
    for path in (f"/api/jobs/{job}/result", f"/api/office/documents/{document}"):
        require(
            client.get(path, headers=other).status_code in (403, 404),
            "cross_owner_access",
        )
    require(
        stand.sql("SELECT count(*) FROM jobs WHERE status IN ('running','cancelling')") == "0",
        "running_jobs_remain",
    )
    wait(
        lambda: not any(stand.child(slot) for slot in (0, 1)),
        30,
        "native_children_remain",
    )
    return {
        "scenario": kind,
        "status": status,
        "attempt": int(attempts),
        "running_after": 0,
        "seconds": round(time.monotonic() - start, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("compose", type=Path)
    parser.add_argument(
        "--check-config",
        action="store_true",
        help="offline file check; never contacts Docker or the API",
    )
    parser.add_argument(
        "--scenario",
        choices=SCENARIOS,
        action="append",
        help="repeatable; default runs all four",
    )
    args = parser.parse_args()
    path = args.compose.resolve(strict=True)
    project, marker = check_file(path)
    if args.check_config:
        print("synthetic_fault_config_ok")
        return
    stand = Stand(path, project, marker)
    with httpx2.Client(base_url=stand.url, timeout=30, trust_env=False, follow_redirects=False) as client:
        stand.readiness(client)
        require(
            stand.sql("SELECT count(*) FROM jobs") == "0",
            "stand_must_start_with_empty_job_history",
        )
        owner, other = session(client), session(client)
        sample = synthetic_docx()
        for kind in args.scenario or SCENARIOS:
            print(
                json.dumps(scenario(stand, client, kind, owner, other, sample)),
                flush=True,
            )


if __name__ == "__main__":
    try:
        main()
    except FaultError as error:
        sys.exit(str(error))
    except (
        OSError,
        ValueError,
        KeyError,
        IndexError,
        AttributeError,
        TypeError,
        subprocess.SubprocessError,
        httpx2.HTTPError,
    ):
        sys.exit("fault_harness_unavailable")
