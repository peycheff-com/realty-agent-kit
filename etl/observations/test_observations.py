from dataclasses import replace
import io
import json
from pathlib import Path
import tempfile
import unittest

from PIL import Image, ImageDraw

from collect import run
from index import DAY, LIFETIME, NAME, Ledger, point_id, possible
from source import Fetch, extract
from thumbnails import overlap

CITY = "bg-burgas"


def html(cents=145000, n=6, floor=8):
    def entry(i):
        key = f"1b{123456789012345 + i}"
        price = cents - i * 1200
        return f"""<div class="item " id="ida{key}">
          <a href="//www.imot.bg/obiava-{key}-prodava-dvustaen-apartament-grad-burgas-izgrev"></a>
          <location>град Бургас, Изгрев</location><div class="price"><div>{price} €</div></div>
          <div class="info">64 кв.м, {floor if i in (0,1) else i}-ми ет. от 9, Въведен в експлоатация 2018 г.,
          ignore seller@example.invalid and contact +359000000000</div>
          <img src="//cdn3.focus.bg/imot/photosimotbg/1/{key[-3:]}/{key}_FR.jpg">
          <img src="//cdn3.focus.bg/imot/photosimotbg/1/{key[-3:]}/{key}_JL.jpg">
          <img src="//external.invalid/{key}.jpg">
          </div>"""
    return "".join(entry(i) for i in range(n)).encode("cp1251")


class Fake:
    requests = 0

    def get(self, url):
        self.requests += 1
        return html()


class TestLedger(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "db"
        self.q = Ledger(self.path)
        self.t = 4000000
        self.ads = extract(html(), CITY)

    def tearDown(self):
        self.q.close()
        self.temp.cleanup()

    def test_persistence_restart_incomplete_reprice_rollback_and_expiry(self):
        first = run(self.q, [CITY, CITY], Fake(), self.t)
        self.assertEqual((first["pointsWritten"], first["requests"]), (6, 1))
        self.assertEqual([p["differenceEur"] for p in first["pairs"]], [1200])
        self.assertFalse(first["pairs"][0]["sameUnitVerified"])
        self.q.close()
        self.q = Ledger(self.path)
        tick = self.t + DAY
        self.assertEqual(run(self.q, [CITY], Fake(), tick - 1)["requests"], 0)
        self.assertEqual(self.q.observe(CITY, self.ads[:1], tick)["status"], "incomplete")
        self.assertFalse(self.q.fresh(CITY, tick))
        lower = list(self.ads)
        lower[0] = replace(lower[0], price=131000)
        delta = self.q.observe(CITY, lower, tick)
        self.assertEqual([v["changeEur"] for v in delta["changes"]], [-14000])
        self.assertEqual(self.q.observe(CITY, self.ads, self.t)["status"], "fresh")
        self.assertEqual(self.q.observe(CITY, lower, tick + DAY)["changes"], [])
        records = self.q.db.retrieve(NAME, [point_id(ad.key) for ad in self.ads], with_payload=True)
        self.assertEqual(len(records), 6)
        payload = json.dumps([p.payload for p in records])
        self.assertFalse(any(s in payload for s in ["example.invalid", "359000000", "https:", self.ads[0].item]))
        self.assertEqual(self.q.observe(CITY, self.ads, tick + 2 * DAY)["changes"][0]["changeEur"], 14000)
        self.q.prune(tick + 2 * DAY + LIFETIME + 1)
        self.assertEqual(self.q.db.count(NAME).count, 0)

    def test_relisted_and_contradictory_rows(self):
        a, b = self.ads[:2]
        self.assertEqual(len(extract(html() + html(152000, 1), CITY)), 5)
        self.assertEqual(len(extract(html(), "bg-sofia")), 0)
        self.assertTrue(possible(a, b))
        for field in [dict(area=6666), dict(floor=5), dict(levels=10), dict(zone=""), dict(city="bg-varna"),
                      dict(status=-1), dict(vintage=2020), dict(item=a.item)]:
            self.assertFalse(possible(a, replace(b, **field)))
        self.q.observe(CITY, self.ads, self.t)
        changed = [replace(a, price=116000, area=7370)] + list(self.ads[1:])
        self.assertEqual(self.q.observe(CITY, changed, self.t + DAY)["changes"], [])

    def test_strict_hosts_quiet_errors_and_repeated_photo(self):
        ad = self.ads[0]
        self.assertEqual(len(ad.photos), 2)
        for link in ("file:///x", "https://imot.bg/", "https://localhost/", ad.photos[0] + "?query"):
            with self.assertRaises(ValueError):
                Fetch().get(link, ad.item)
        with self.assertRaises(ValueError):
            Fetch().get(ad.photos[0], self.ads[1].item)
        buf = io.BytesIO()
        frame = Image.new("RGB", (170, 140), "gray")
        ImageDraw.Draw(frame).rectangle((31, 23, 106, 92), "white")
        frame.save(buf, format="JPEG")
        result = overlap(ad, self.ads[1], lambda *args: buf.getvalue())
        self.assertEqual(result["overlap"], 1)
        self.assertEqual(result["byteEqual"], 1)
        self.assertFalse(result["sameUnitVerified"])
        failed = overlap(ad, self.ads[1], lambda *args: b"bad")
        self.assertEqual(failed["unavailable"], 4)
        self.assertFalse(failed["sameUnitVerified"])


if __name__ == "__main__":
    unittest.main()
