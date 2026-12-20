"""Rotate bounded one-use containers on the trusted Docker host."""

import concurrent.futures
import dataclasses
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
from pathlib import Path


class GenerationError(ValueError):
    """Safe fixed operator diagnostic."""


def cli(*argv: str, data: str | None = None) -> str:
    return subprocess.run(
        argv, input=data, capture_output=True, text=True, check=True
    ).stdout.strip()


@dataclasses.dataclass
class Service:
    project: str
    name: str
    definition: dict
    volumes: dict
    image: dict
    version: str

    def ensure(
        self, bank: int, letter: str, *, create: bool = True
    ) -> tuple[str, str] | None:
        role = f"{self.name}-standby-{bank}-{letter}"
        name = f"{self.project}-{role}"
        identifier = cli(
            "docker", "ps", "-aq", "--no-trunc", "--filter", f"name=^/{name}$"
        )
        if not identifier and not create:
            return None
        if not identifier:
            spec = dict(
                self.definition,
                container_name=name,
                labels={"io.docmasker.strict-standby": self.version},
            )
            spec.pop("build", None)
            spec.pop("profiles", None)
            spec["environment"] = dict(
                spec.get("environment", {}),
                NATIVE_CAPACITY_REQUIRED="1",
                STRICT_STANDBY="1",
            )
            model = {
                "name": self.project,
                "services": {role: spec},
                "volumes": self.volumes,
            }
            cli(
                "docker",
                "compose",
                "--env-file",
                "/dev/null",
                "-p",
                self.project,
                "-f",
                "-",
                "create",
                "--no-build",
                "--pull",
                "never",
                "--no-recreate",
                role,
                data=json.dumps(model),
            )
            identifier = cli("docker", "inspect", "--format", "{{.Id}}", name)
        if not re.fullmatch("[a-f0-9]{64}", identifier):
            raise GenerationError("ambiguous generation")
        (item,) = json.loads(cli("docker", "inspect", identifier))
        cfg, host = item["Config"], item["HostConfig"]
        labels = cfg["Labels"]
        mounts = {
            (m["Name"], m["Destination"], m["RW"])
            for m in item["Mounts"]
            if m["Type"] == "volume"
        }
        expected_mounts = {
            (
                self.volumes[m["source"]]["name"],
                m["target"],
                not m.get("read_only", False),
            )
            for m in self.definition["volumes"]
        }
        env = dict(v.split("=", 1) for v in self.image["Config"]["Env"])
        env.update(
            self.definition.get("environment", {}),
            NATIVE_CAPACITY_REQUIRED="1",
            STRICT_STANDBY="1",
        )
        if not all(
            (
                item["Name"] == "/" + name,
                item["Image"] == self.image["Id"],
                labels.get("com.docker.compose.project") == self.project,
                labels.get("com.docker.compose.service") == role,
                labels.get("io.docmasker.strict-standby") == self.version,
                cfg["User"] == "100:101",
                cfg["Entrypoint"] == self.image["Config"]["Entrypoint"],
                cfg.get("Cmd") == self.image["Config"].get("Cmd"),
                env == dict(v.split("=", 1) for v in cfg["Env"]),
                env.get("OFFICE_SINGLE_USE") == "1",
                env.get("OFFICE_PDF_ONLY", "0") == ("1" if "pdf" in self.name else "0"),
                len(mounts) == len(item["Mounts"]),
                mounts == expected_mounts,
                host["NetworkMode"] == "none",
                host["ReadonlyRootfs"],
                not host["Privileged"],
                not host["CapAdd"],
                host["CapDrop"] == ["ALL"],
                host["SecurityOpt"] == ["no-new-privileges:true"],
                not host["Devices"],
                not host["DeviceRequests"],
                not host["PidMode"],
                host["IpcMode"] == "private",
                host["PidsLimit"] == 64,
                host["Memory"] == int(self.definition["mem_limit"]) == 1536 * 1024**2,
                0
                < host["NanoCpus"]
                == round(float(self.definition["cpus"]) * 1e9)
                <= 2_000_000_000,
                host["RestartPolicy"]["Name"] in ("", "no"),
            )
        ):
            raise GenerationError("generation configuration mismatch")
        return identifier, item["State"]["Status"]


def wait_for_exit(identifier: str, stop: threading.Event) -> str:
    with subprocess.Popen(
        ["docker", "wait", identifier],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    ) as waiter:
        while waiter.poll() is None:
            if stop.wait(0.1):
                # The listening daemon drains an accepted request; a blocked
                # generation has no parser. Never escalate to SIGKILL here.
                if (
                    cli(
                        "docker",
                        "inspect",
                        "--format",
                        "{{.State.Running}}",
                        identifier,
                    )
                    == "true"
                ):
                    try:
                        cli("docker", "kill", "--signal", "TERM", identifier)
                    except subprocess.CalledProcessError:
                        if (
                            cli(
                                "docker",
                                "inspect",
                                "--format",
                                "{{.State.Running}}",
                                identifier,
                            )
                            == "true"
                        ):
                            raise
                break
        result, _ = waiter.communicate()
        if waiter.returncode:
            raise GenerationError("could not verify exit")
        return result.strip()


def bank(service: Service, number: int, stop: threading.Event) -> None:
    generations = {key: service.ensure(number, key, create=False) for key in ("a", "b")}
    running = []
    for key, generation in generations.items():
        if generation:
            identifier, state = generation
            if state == "running":
                running.append(key)
            elif state == "exited" and cli("docker", "wait", identifier) == "0":
                cli("docker", "rm", identifier)
                generations[key] = None
            elif state != "created":
                raise GenerationError("unexpected generation state")
    if len(running) > 1:
        raise GenerationError("ambiguous running generations")
    key = running[0] if running else next((k for k, v in generations.items() if v), "a")
    current, state = generations[key] or service.ensure(number, key)
    if state == "created":
        cli("docker", "start", current)
    while True:
        other = "b" if key == "a" else "a"
        spare, state = service.ensure(number, other)
        if state != "created":
            raise GenerationError("spare already used")
        status = wait_for_exit(current, stop)
        if status != "0" and not stop.is_set():
            raise GenerationError("native generation exited unexpectedly")
        if stop.is_set():
            cli("docker", "rm", current, spare)
            return
        # Start the prepared, never-run image before removing the old layer.
        cli("docker", "start", spare)
        cli("docker", "rm", current)
        current, key = spare, other


def main() -> None:
    name, separator, *compose = sys.argv[1:]
    if (
        name not in ("strict", "strict-pdf", "office-once", "pdf-once")
        or separator != "--"
        or compose[:2] != ["docker", "compose"]
    ):
        raise GenerationError("expected a strict Compose service")
    config = json.loads(cli(*compose, "config", "--format", "json"))
    project, definition = config["name"], config["services"][name]
    (image,) = json.loads(cli("docker", "image", "inspect", definition["image"]))
    volumes = {
        mount["source"]: config["volumes"][mount["source"]]
        for mount in definition["volumes"]
    }
    if definition["network_mode"] != "none" or not re.fullmatch(
        "[a-z0-9][a-z0-9_-]*", project
    ):
        raise GenerationError("invalid strict service")
    if any(m["type"] != "volume" for m in definition["volumes"]):
        raise GenerationError("unexpected runner mount")
    targets = {(m["target"], bool(m.get("read_only"))) for m in definition["volumes"]}
    if targets not in (
        {("/office-work", False)},
        {("/office-work", False), ("/app/src", True)},
    ):
        raise GenerationError("unexpected exchange mounts")
    version = hashlib.sha256(
        json.dumps([image["Id"], definition, volumes], sort_keys=True).encode()
    ).hexdigest()
    service = Service(project, name, definition, volumes, image, version)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    lock = (
        Path(tempfile.gettempdir()) / f"dm-standby-{os.getuid()}-{project}-{name}.lock"
    )
    with os.fdopen(
        os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "rb+"
    ) as guard:
        fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(bank, service, number, stop) for number in (0, 1)]
            try:
                for future in concurrent.futures.as_completed(futures):
                    future.result()
            finally:
                stop.set()


if __name__ == "__main__":
    try:
        main()
    except GenerationError as error:
        sys.exit(f"Strict one-use supervisor stopped: {error}.")
    except BlockingIOError:
        sys.exit("Strict one-use supervisor already active.")
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        sys.exit(
            "Strict one-use supervisor stopped; inspect local generation ownership and readiness."
        )
