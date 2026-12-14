import io
import json
import zipfile

import pytest
from test_office_docx import supported_docx
from test_office_xlsx import workbook_bytes, xlsm

from src.masking.xlsm_input import normalize_xlsm_to_xlsx
from src.office.batch import extract
from src.office.recovery import seal_pair
from src.office.recovery_batch import BatchRecoveryError, restore_batch


def archive(members):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as bundle:
        for name, data in members:
            bundle.writestr(name, data)
    return output.getvalue()


def original(kind):
    return (rb"{\rtf1 " if kind == "rtf" else b"PK\x03\x04") + f"synthetic original {kind}".encode()


def pairs():
    for index, kind in enumerate(("docx", "xlsx", "rtf", "xlsm"), 1):
        source = original(kind)
        masked = f"synthetic masked {kind}".encode()
        extension = "xlsx" if kind in ("xlsx", "xlsm") else "docx"
        stem = f"document-{index:03}"
        yield f"{stem}.{extension}", masked
        yield f"{stem}.yaml", seal_pair(source, masked, kind)


def test_four_exact_originals():
    result = restore_batch(archive(pairs()), None)
    with zipfile.ZipFile(io.BytesIO(result)) as output:
        assert {name: output.read(name) for name in output.namelist()} == {
            f"original-{index:03}.{kind}": original(kind)
            for index, kind in enumerate(("docx", "xlsx", "rtf", "xlsm"), 1)
        }


def test_batch_progress_stops_on_first_bad_pair():
    members = list(pairs())
    members[3] = (members[3][0], members[1][1])
    events = []
    with pytest.raises(BatchRecoveryError, match="002"):
        restore_batch(archive(members), None, lambda number, step: events.append((number, step)))
    assert events == [("001", 0), ("001", 1), ("001", 2), ("001", 3), ("001", 4), ("002", 0), ("002", 1)]


@pytest.mark.parametrize("broken", ["missing", "wrong", "duplicate"])
def test_invalid_package_does_not_return_a_partial_archive(broken):
    members = list(pairs())
    if broken == "missing":
        members.pop(3)
    elif broken == "wrong":
        members[3] = (members[3][0], members[1][1])
    else:
        members.append(("document-002.docx", b"duplicate pair"))
    with pytest.raises(BatchRecoveryError, match="002"):
        restore_batch(archive(members), None)


def test_mixed_package_inventory_and_exact_xlsm_roundtrip(tmp_path):
    workbook = workbook_bytes()
    macro_book = xlsm(workbook)
    src = tmp_path / "input.zip"
    src.write_bytes(
        archive(
            [
                ("a.docx", supported_docx()),
                ("b.xlsx", workbook),
                ("c.rtf", rb"{\rtf1 plain synthetic source}"),
                ("d.xlsm", macro_book),
            ]
        )
    )
    result = tmp_path / "result"
    result.mkdir()
    extract(src, result, rtf_enabled=True, xlsm_enabled=True)
    rows = json.loads((result / "batch.json").read_text())["entries"]
    assert [(row["kind"], row["state"]) for row in rows] == [
        ("docx", "found"),
        ("xlsx", "found"),
        ("rtf", "found"),
        ("xlsm", "found"),
    ]
    masked = normalize_xlsm_to_xlsx(macro_book, 25 * 1024**2)
    with zipfile.ZipFile(io.BytesIO(masked)) as output:
        assert "xl/vbaProject.bin" not in output.namelist()
    packaged = archive(
        [
            ("document-004.xlsx", masked),
            ("document-004.yaml", seal_pair(macro_book, masked, "xlsm")),
        ]
    )
    with zipfile.ZipFile(io.BytesIO(restore_batch(packaged, None))) as result_zip:
        assert result_zip.read("original-004.xlsm") == macro_book
