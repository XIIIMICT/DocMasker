"""Compare local dictionary engines on identical synthetic OCR words, outside prod."""

import argparse
import contextlib
import itertools
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import psutil


def worker(engine: str, words: Path, dictionary: Path, output: Path) -> None:
    inputs = json.loads(words.read_text())
    started = time.monotonic()
    answers = []
    if engine == "spylls":
        from spylls.hunspell import Dictionary  # ty: ignore[import-not-found]  # noqa: PLC0415 - comparison-only dependency

        model = Dictionary.from_files(str(dictionary))
        for word in inputs:
            answers.append(None if model.lookup(word) else list(itertools.islice(model.suggest(word), 3)))
    else:
        for start in range(0, len(inputs), 64):
            chunk = inputs[start : start + 64]
            result = subprocess.run(  # noqa: S603 - fixed CLI, escaped synthetic input
                [
                    shutil.which("hunspell") or "/usr/bin/hunspell",
                    "-a",
                    "-i",
                    "UTF-8",
                    "-p",
                    "/dev/null",
                    "-d",
                    str(dictionary),
                ],
                input="".join(f"^{word}\n" for word in chunk),
                text=True,
                capture_output=True,
                timeout=30,
                check=True,
            )
            sections = result.stdout.split("\n", 1)[1].strip().split("\n\n")
            assert len(sections) == len(chunk)
            for section in sections:
                answers.append(
                    None
                    if section.startswith(("*", "+", "-"))
                    else section.split(": ", 1)[1].split(", ")[:3]
                    if ": " in section
                    else []
                )
    output.write_text(json.dumps({"seconds": time.monotonic() - started, "answers": answers}))


def main(snapshot: Path, dictionary: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    pages = json.loads(snapshot.read_text())
    inputs = sorted(
        {
            word["text"].lower()
            for page in pages
            for word in page["words"]
            if re.fullmatch("[А-Яа-яЁё]{3,32}", word["text"])
        }
    )
    truth = {"колнчество": "количество", "количесвто": "количество", "договр": "договор", "стоимосьт": "стоимость"}
    inputs = sorted(set(inputs) | truth.keys())
    words = output / "synthetic-words.json"
    words.write_text(json.dumps(inputs, ensure_ascii=False))
    reports: dict[str, dict] = {}
    for engine in ["hunspell", "spylls"]:
        result = output / f"{engine}.json"
        process = subprocess.Popen(  # noqa: S603 - fixed comparison script
            [sys.executable, __file__, "--worker", engine, str(words), str(dictionary), str(result)]
        )
        peak = 0
        started = time.monotonic()
        while process.poll() is None:
            with contextlib.suppress(psutil.Error):
                parent = psutil.Process(process.pid)
                peak = max(
                    peak, sum(p.memory_info().rss for p in [parent, *parent.children(recursive=True)] if p.is_running())
                )
            if time.monotonic() - started > 120:
                process.kill()
                msg = "pilot_limit"
                raise TimeoutError(msg)
            time.sleep(0.01)
        assert process.returncode == 0
        data = json.loads(result.read_text())
        reports[engine] = {
            "engine_seconds": data["seconds"],
            "process_tree_peak_bytes": peak,
            "missed_control_suggestions": sum(
                target not in (data["answers"][inputs.index(word)] or []) for word, target in truth.items()
            ),
            "answers": data["answers"],
        }
    disagreement = sum(
        a != b for a, b in zip(reports["hunspell"]["answers"], reports["spylls"]["answers"], strict=True)
    )
    for report in reports.values():
        report.pop("answers")
    summary = {
        "pages": len(pages),
        "distinct_synthetic_words": len(inputs),
        "control_typos": len(truth),
        "answer_disagreements": disagreement,
        "engines": reports,
    }
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary))


if __name__ == "__main__":
    if sys.argv[1] == "--worker":
        worker(sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5]))
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument("snapshot", type=Path)
        parser.add_argument("dictionary", type=Path)
        parser.add_argument("output", type=Path)
        arguments = parser.parse_args()
        main(arguments.snapshot, arguments.dictionary, arguments.output)
