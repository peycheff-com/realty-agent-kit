"""Verify overlap of the photos offered by two ads. Overlap is never a unit ID."""

from hashlib import sha256
from http.client import HTTPException
from io import BytesIO
from pathlib import Path
import sys

from PIL import Image, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ai-auditor"))
from dedupe_engine import compute_dhash, compute_phash  # noqa: E402


def describe(raw):
    with Image.open(BytesIO(raw), formats=("JPEG",)) as image:
        if min(image.size) < 70 or image.width * image.height > 4_000_000:
            return None
        image.load()
        gray = image.convert("L")
        if ImageStat.Stat(gray).stddev[0] < 14:
            return None
        return sha256(raw).digest(), compute_dhash(gray), compute_phash(gray)


def similar(a, b):
    return a[0] == b[0] or ((a[1] ^ b[1]).bit_count() <= 5 and (a[2] ^ b[2]).bit_count() <= 6)


def samples(ad, read):
    values = []
    errors = 0
    for url in ad.photos:
        try:
            item = describe(read(url, ad.item))
            if item and not any(similar(item, v) for v in values):
                values.append(item)
        except (HTTPException, OSError, ValueError, Image.DecompressionBombError):
            errors += 1
    return values, errors


def overlap(a, b, read):
    left, first = samples(a, read)
    right, second = samples(b, read)
    # One-to-one matching. Repeated copies of a hero count once.
    edges = [(x[0] != y[0], i, j) for i, x in enumerate(left)
             for j, y in enumerate(right) if similar(x, y)]
    used, paired = set(), set()
    exact = 0
    for differs, i, j in sorted(edges):
        if i not in used and j not in paired:
            used.add(i)
            paired.add(j)
            exact += int(not differs)
    return {"photosChecked": [len(left), len(right)], "overlap": len(used), "byteEqual": exact,
            "unavailable": first + second, "sameUnitVerified": False}
