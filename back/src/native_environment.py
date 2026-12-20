"""
Minimal environment for untrusted-document native helpers, never service secrets.

This limits credential exposure; it is not a filesystem or network sandbox.
"""

import os
from collections.abc import Mapping

_ALLOWED = frozenset(
    {
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TMPDIR",
        "TESSDATA_PREFIX",
        "TESSERACT_CMD",
        "HUNSPELL_CMD",
        "MASKING_CONFIG_DIR",
    }
)


def native_environment(source: Mapping[str, str] | None = None) -> dict[str, str]:
    values = os.environ if source is None else source
    return {
        **{name: value for name, value in values.items() if name in _ALLOWED},
        "OMP_THREAD_LIMIT": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "DOCMASKER_NATIVE_CHILD": "1",
        "PYTHONNOUSERSITE": "1",
    }
