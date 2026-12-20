"""Start the versioned Office engine alongside the legacy RTF socket."""

import os
import subprocess
import sys


def main() -> None:
    if os.getenv("OFFICE_SINGLE_USE") != "1":
        subprocess.Popen([sys.executable, "-B", "-m", "src.office.rtf_runner"], close_fds=True)
    os.environ["DOCMASKER_RUNNER_KIND"] = "office"
    os.execv(sys.executable, [sys.executable, "-B", "-m", "src.pdf_ocr.runner"])  # noqa: S606 - fixed module


if __name__ == "__main__":
    main()
