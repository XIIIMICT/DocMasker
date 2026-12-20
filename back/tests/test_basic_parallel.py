"""Basic Office uses two isolated endpoints while sharing the global budget."""

from pathlib import Path

from src.config import Settings
from src.jobs.capacity import Demand, _endpoint, fits
from src.jobs.physical import PhysicalGuard
from src.office.isolated import _physical_socket


def test_basic_second_slot_and_shared_budget():
    settings = Settings(
        OFFICE_RUNNER_SOCKET="/basic/runner.sock",
        BASIC_RUNNER_SOCKET_2="/basic-2/runner.sock",
        PARALLEL_BASIC_PROFILE_LIMIT=2,
        PARALLEL_SHARED_LIMIT=2,
        PARALLEL_CPU_MILLIS=4000,
    )
    first = Demand("office", "basic", "docx")
    assert fits(settings, [first], first)
    assert not fits(settings, [first, first], first)
    guard = PhysicalGuard("office", "basic", 1, ())
    assert _endpoint(settings, "office", "basic", 1) == "/basic-2/runner.sock"
    assert _physical_socket(Path("/basic/runner.sock"), guard, settings) == Path("/basic-2/runner.sock")
    assert not fits(settings, [Demand("pdf", "strict", "pdf")], Demand("pdf", "basic", "pdf"))


def test_basic_remains_single_by_default():
    settings = Settings()
    assert not fits(settings, [Demand("office", "basic", "docx")], Demand("office", "basic", "docx"))
