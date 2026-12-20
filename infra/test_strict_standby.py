"""Run from infra with python3 -m unittest test_strict_standby."""

import runpy
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

bank = runpy.run_path(str(Path(__file__).with_name("strict-standby.py")))["bank"]


class StandbyTest(unittest.TestCase):
    def test_rotate_prepared_layer_before_retiring_previous(self):
        events = []
        stop = threading.Event()

        def ensure(_number, key, *, create=True):
            if not create:
                return None
            events.append(("prepare", key))
            return key, "created"

        def wait(identifier, _stop):
            events.append(("wait", identifier))
            if identifier == "b":
                stop.set()
            return "0"

        with patch.dict(
            bank.__globals__,
            cli=lambda _tool, *args: events.append(args),
            wait_for_exit=wait,
        ):
            bank(SimpleNamespace(ensure=ensure), 0, stop)
        self.assertEqual(
            events,
            [
                ("prepare", "a"),
                ("start", "a"),
                ("prepare", "b"),
                ("wait", "a"),
                ("start", "b"),
                ("rm", "a"),
                ("prepare", "a"),
                ("wait", "b"),
                ("rm", "b", "a"),
            ],
        )

    def test_refuse_ambiguous_running_generations(self):
        service = SimpleNamespace(
            ensure=lambda _number, key, **_kwargs: (key, "running")
        )
        with patch.dict(
            bank.__globals__,
            cli=lambda *_args: self.fail("touched ambiguous generation"),
        ):
            with self.assertRaisesRegex(ValueError, "ambiguous"):
                bank(service, 0, threading.Event())
