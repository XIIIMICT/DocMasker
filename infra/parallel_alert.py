"""Opt-in host monitor for the two-slot candidate. Events go to local syslog."""

import os
import subprocess
import syslog
import time
from dataclasses import dataclass
from pathlib import Path

_QUERY = Path(__file__).with_name("parallel-queue-saturation.sql")
_PRIORITY = {
    "database_unknown": syslog.LOG_ERR,
    "database_recovered": syslog.LOG_NOTICE,
    "saturation_alert": syslog.LOG_WARNING,
    "saturation_cleared": syslog.LOG_NOTICE,
}


@dataclass
class Monitor:
    saturated: bool = False
    previous_true: bool = False
    unknown: bool = False

    def update(self, value: bool | None) -> list[str]:
        events = []
        if value is None:
            if not self.unknown:
                events.append("database_unknown")
            self.unknown = True
            self.previous_true = False
            return events
        if self.unknown:
            events.append("database_recovered")
            self.unknown = False
        if value and self.previous_true and not self.saturated:
            events.append("saturation_alert")
            self.saturated = True
        if not value and self.saturated:
            events.append("saturation_cleared")
            self.saturated = False
        self.previous_true = value
        return events


def sample() -> bool | None:
    # One short-lived, read-only libpq connection per sample; suppress psql diagnostics.
    try:
        reply = subprocess.run(
            [
                "psql",
                "-XqAtw",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "docmasker_runtime",
                "-f",
                str(_QUERY),
            ],
            env={
                **os.environ,
                "PGCONNECT_TIMEOUT": "3",
                "PGOPTIONS": "-c default_transaction_read_only=on -c statement_timeout=3000",
            },
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=8,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return (
        {b"t": True, b"f": False}.get(reply.stdout.strip())
        if reply.returncode == 0
        else None
    )


def main() -> None:
    syslog.openlog("kashtanka-parallel", facility=syslog.LOG_DAEMON)
    monitor = Monitor()
    while True:
        for event in monitor.update(sample()):
            syslog.syslog(_PRIORITY[event], event)
            print(event, flush=True)
        time.sleep(15)


if __name__ == "__main__":
    main()
