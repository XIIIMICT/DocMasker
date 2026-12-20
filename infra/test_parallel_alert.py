"""Offline operator checks. Run from infra using unittest."""

import subprocess
import unittest
from unittest.mock import patch

from parallel_alert import Monitor, sample


class ParallelAlertTest(unittest.TestCase):
    def test_saturation_unknown_and_recovery(self) -> None:
        monitor = Monitor()
        observed = []
        for value in (False, True, None, None, True, True, True, None, False, False):
            observed.extend(monitor.update(value))
        self.assertEqual(
            observed,
            [
                "database_unknown",
                "database_recovered",
                "saturation_alert",
                "database_unknown",
                "database_recovered",
                "saturation_cleared",
            ],
        )

    def test_failed_or_unexpected_query_results_are_unknown(self) -> None:
        for result in (
            subprocess.CompletedProcess([], 1, stdout=b"f\n"),
            subprocess.CompletedProcess([], 0, stdout=b"unexpected\n"),
        ):
            with patch("parallel_alert.subprocess.run", return_value=result):
                self.assertIsNone(sample())
        with patch(
            "parallel_alert.subprocess.run",
            side_effect=subprocess.TimeoutExpired("psql", 8),
        ):
            self.assertIsNone(sample())
        for raw, value in ((b"t\n", True), (b"f\n", False)):
            with patch(
                "parallel_alert.subprocess.run",
                return_value=subprocess.CompletedProcess([], 0, stdout=raw),
            ):
                self.assertIs(sample(), value)

    def test_operator_receives_only_transition_events(self) -> None:
        import syslog

        from parallel_alert import main

        with (
            patch("parallel_alert.sample", side_effect=[True, True, True, None, False]),
            patch("parallel_alert.time.sleep") as wait,
            patch("parallel_alert.syslog.openlog"),
            patch("parallel_alert.syslog.syslog") as journal,
            patch("builtins.print") as console,
            self.assertRaises(StopIteration),
        ):
            main()
        self.assertEqual(wait.call_count, 5)
        expected = [
            (syslog.LOG_WARNING, "saturation_alert"),
            (syslog.LOG_ERR, "database_unknown"),
            (syslog.LOG_NOTICE, "database_recovered"),
            (syslog.LOG_NOTICE, "saturation_cleared"),
        ]
        self.assertEqual([call.args for call in journal.call_args_list], expected)
        self.assertEqual(
            [call.args[0] for call in console.call_args_list],
            [event for _, event in expected],
        )
