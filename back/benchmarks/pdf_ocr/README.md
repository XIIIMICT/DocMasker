# Local PDF OCR comparison

Use a separate Python 3.12 environment. The application stays on Python 3.15;
Paddle and its model cache are comparison-only and are not app dependencies.

```sh
uv venv --python 3.12 /absolute/private/ocr-bench/venv
uv pip install --python /absolute/private/ocr-bench/venv/bin/python -r back/benchmarks/pdf_ocr/requirements.txt
PYTHONPATH=back /absolute/private/ocr-bench/venv/bin/python back/benchmarks/pdf_ocr/generate.py /absolute/private/ocr-bench/synthetic --font /absolute/path/to/font.ttf
PYTHONPATH=back /absolute/private/ocr-bench/venv/bin/python back/benchmarks/pdf_ocr/compare.py tesseract /absolute/private/ocr-bench
PYTHONPATH=back /absolute/private/ocr-bench/venv/bin/python back/benchmarks/pdf_ocr/compare.py paddle /absolute/private/ocr-bench
```

Install Tesseract 5 and put official `tessdata_fast` rus/eng/osd files in the
private benchmark directory's `tessdata/` folder. Pre-download the documented
Paddle models without document input, then use the local cache/offline mode.
Do not download model weights during timed inference.

Run engines sequentially on the same machine, with two native inference threads.
Each processing worker is isolated; its process and descendants are sampled every
50 ms with a 4 GiB RSS budget and a 20-minute wall limit. This is measured RSS,
not a claim about a production server's remaining RAM. Whole-document wall time
includes initialization and children; the per-page sum and model startup are
also reported. Public PDF originals and detailed recognition artifacts are
private files outside Git. Only aggregate comparisons belong in documentation.

The synthetic set has 24 pages (16 estimates), 272 exact monetary ground-truth
values and boxes, negative controls, repeated values, pale printing, skew,
rotated pages and merged headings. Both engines consume freshly rendered page
pixels, never source text. Compare per-page raster SHA-256 values before using
results. Equal values are matched by region, not by text.

Quality matching requires spatial overlap and equal Decimal values. A wrong
value counts as a digit error and as a missed exact value, not as success.
False candidates and role errors are separate; role accuracy is evaluated only
for correctly located/read values. Always report missing values before roles.
The dataset is a synthetic development/acceptance set, not an independent field
accuracy study. Record calibration changes and rerun both engines identically.
