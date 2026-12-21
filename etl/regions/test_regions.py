"""Falsify the published data contract without loading any raw transfers."""
import json
from pathlib import Path
import unittest
from fractions import Fraction

import pyarrow.parquet as pq

from build import COLUMNS
from sources import fingerprint
from validate import reconcile, quartile, published_rows


DATA = Path(__file__).resolve().parents[2] / "datasets"


class RegionTests(unittest.TestCase):
    def test_published_sources_and_boundaries(self):
        path = DATA / "regional-prices.parquet"
        report = json.loads(path.with_suffix(".json").read_bytes())
        self.assertEqual(fingerprint(path), report["sha256"])
        data = pq.read_table(path)
        self.assertEqual(data.schema, COLUMNS)
        self.assertEqual(data.num_rows, report["rows"])
        rows = data.to_pylist()
        published_rows(rows)
        for country, source in report["coverage"].items():
            subset = [r for r in rows if r["country"] == country]
            self.assertEqual(len(subset), source["reconciled"])
            geometry = DATA / "district-boundaries" / (country.lower() + ".json")
            shapes = json.loads(geometry.read_bytes())["districts"]
            self.assertSetEqual(set(shapes), {r["code"] for r in subset})
            self.assertTrue(all(0 <= g["difference"] <= 0.125 and g["contours"]
                                for g in shapes.values()))

    def test_wrong_units_and_sample_counts_never_pass(self):
        rows = pq.read_table(DATA / "regional-prices.parquet").to_pylist()
        for country, changes in [
            ("GB", dict(currency="EUR")), ("GB", dict(unit="m2")),
            ("FR", dict(observations=29)), ("FR", dict(median_area=None)),
            ("IT", dict(observations=0)), ("IT", dict(median=9800)),
            ("IT", dict(kind="registered_sales")), ("IT", dict(midpoint=None)),
        ]:
            with self.subTest(country=country, changes=changes):
                r = next(row for row in rows if row["country"] == country)
                with self.assertRaises(ValueError):
                    published_rows([{**r, **changes}])
        with self.assertRaises(ValueError):
            published_rows([rows[0], rows[0]])

    def test_suppression_and_correction(self):
        source = [("one", "flat", f"2025-11-{n+1:02d}", Fraction(125000, 50), 50)
                  for n in range(30)]
        cohort = dict(code="one", segment="flat", period="2025", median_area=50,
                      p25=2500, median=2500, p75=2500, observations=30)
        self.assertEqual(reconcile([cohort], source), 1)
        self.assertEqual(reconcile([], source[1:]), 0)
        # A repeated transfer day must not become the reference for an area.
        for n in (15, 29, 30):
            skew = source[:30-n] + [source[-1]] * n
            self.assertEqual(reconcile([], skew), 0)
            with self.assertRaises(ValueError):
                reconcile([cohort], skew)
        self.assertEqual(reconcile([cohort], source[:16] + [source[-1]]*14), 1)
        for batch in ([cohort]*2, [dict(cohort, median=2501)], []):
            with self.assertRaises(ValueError):
                reconcile(batch, source)

    def test_do_not_round_before_interpolation(self):
        data = [Fraction(3250), Fraction(10000, 3)]
        self.assertEqual(quartile(data, 3), 3313)
