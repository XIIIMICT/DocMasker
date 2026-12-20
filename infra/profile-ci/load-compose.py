"""Generate a private N=1 or N=2 Compose stand from the profile CI definition."""

import argparse
import copy
import json
import re
import shutil
import subprocess
from pathlib import Path
from uuid import uuid4


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--project", required=True, help="unique name starting with dm-load-")
    parser.add_argument(
        "--images",
        required=True,
        help="local repository containing :api, :pdf, :office and :front",
    )
    parser.add_argument("--parallel", action="store_true")
    parser.add_argument(
        "--faults",
        action="store_true",
        help="mark a fresh dm-load-fault-* parallel stand for fault tests",
    )
    parser.add_argument("--api-port", type=int, default=18361)
    parser.add_argument("--front-port", type=int, default=15361)
    parser.add_argument(
        "--runtime-volume",
        action="store_true",
        help="mount a seeded native source volume read-only",
    )
    args = parser.parse_args()
    if not re.fullmatch(r"dm-load-[a-z0-9-]+", args.project):
        parser.error("choose a dedicated dm-load- project")
    if args.faults and (not args.parallel or not re.fullmatch(r"dm-load-fault-[a-z0-9][a-z0-9-]*", args.project)):
        parser.error("--faults requires --parallel and a dedicated dm-load-fault-* project")
    ports = {args.api_port, args.front_port}
    if len(ports) != 2 or ports & {5000, 8000, 5001, 8001} or not all(1024 <= port < 65536 for port in ports):
        parser.error("two distinct unprivileged lab ports are required")
    docker = shutil.which("docker")
    if not docker:
        parser.error("docker CLI unavailable")
    source = Path(__file__).with_name("compose.yaml")
    config = json.loads(
        subprocess.check_output(  # noqa: S603 - fixed argv and local Compose definition
            [
                docker,
                "compose",
                "--env-file",
                "/dev/null",
                "-p",
                args.project,
                "-f",
                str(source),
                "config",
                "--no-normalize",
                "--format",
                "json",
            ],
            text=True,
        )
    )
    config.pop("x-api", None)
    config.pop("x-runner", None)
    services = config["services"]
    frontend = f"http://127.0.0.1:{args.front_port}"
    for name, service in services.items():
        if service["image"].startswith("dm-profile-linux:"):
            service["image"] = args.images + ":" + service["image"].split(":")[-1]
        if name in {"back", "worker", "worker-enhanced"}:
            service["environment"].update(
                DATABASE_URL="postgresql+psycopg://docmasker_runtime:lab-runtime@postgres:5432/profile_lab",
                AUTH_APP_ORIGIN=frontend,
            )
        if name in {"back", "front"}:
            service["ports"][0]["published"] = str(args.api_port if name == "back" else args.front_port)
        if service.get("network_mode") == "none" and name != "init":
            service["cpus"] = 1.5
            if args.parallel:
                service.setdefault("environment", {})["NATIVE_CAPACITY_REQUIRED"] = "1"
        if args.runtime_volume and name not in {"init", "postgres", "valkey", "front"}:
            service["volumes"].append(
                {
                    "type": "volume",
                    "source": "runtime-src",
                    "target": "/app/src",
                    "read_only": True,
                    "volume": {"nocopy": True},
                }
            )
    services["front"]["environment"]["AUTH_APP_ORIGIN"] = frontend
    if args.parallel:
        for name in ("worker", "worker-enhanced", "back"):
            services[name]["environment"].update(
                PARALLEL_PROCESSING="true",
                ENHANCED_RUNNER_SOCKET_2="/office-enhanced-2/runner.sock",
            )
        services["worker-enhanced"]["environment"]["JOBS_CONCURRENCY"] = "2"
        for name in ("worker-enhanced", "back"):
            services[name]["volumes"].append(
                {
                    "type": "volume",
                    "source": "enhanced-2",
                    "target": "/office-enhanced-2",
                }
            )
        services["enhanced-2"] = copy.deepcopy(services["enhanced"])
        for mount in services["enhanced-2"]["volumes"]:
            if mount.get("target") == "/office-work":
                mount["source"] = "enhanced-2"
        services["init"]["volumes"].append({"type": "volume", "source": "enhanced-2", "target": "/check/enhanced-2"})
        config["volumes"]["enhanced-2"] = {}
    if args.runtime_volume:
        config["volumes"]["runtime-src"] = {}
        services["source-init"] = {
            "image": "python:3.15-alpine",
            "profiles": ["seed-source"],
            "network_mode": "none",
            "read_only": True,
            "cap_drop": ["ALL"],
            "security_opt": ["no-new-privileges:true"],
            "volumes": ["runtime-src:/snapshot"],
            "entrypoint": ["sh", "-eu", "-c"],
            "command": ['test -z "$$(ls -A /snapshot)" && tar -xf - -C /snapshot'],
        }
    if args.faults:
        nonce = str(uuid4())
        for service in services.values():
            service.setdefault("labels", {})["io.docmasker.synthetic-fault-run"] = nonce
        for name in ("worker", "worker-enhanced", "back"):
            services[name]["environment"]["JOBS_LEASE_SECONDS"] = "30"
    with args.output.open("x") as handle:
        json.dump(config, handle, indent=2)
        handle.write("\n")


if __name__ == "__main__":
    main()
