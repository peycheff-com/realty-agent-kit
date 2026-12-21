"""Small, public, first-page sample. No account, proxy, JavaScript or challenge handling."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from http.client import HTTPSConnection
from time import monotonic, sleep
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

from scrapling.parser import Selector

PLACES = {
    "bg-burgas": "grad-burgas", "bg-varna": "grad-varna", "bg-sofia": "grad-sofiya",
    "bg-plovdiv": "grad-plovdiv", "bg-bansko": "oblast-blagoevgrad/gr-bansko",
    "bg-sandanski": "oblast-blagoevgrad/gr-sandanski",
}
HOST = "www.imot.bg"
AGENT = "PeycheffRealty/2.1 (+https://realty.peycheff.com)"
PICTURE = re.compile(
    r"https://(?:imotstatic[1-4]|cdn3)\.focus\.bg/imot/photosimotbg/1/(\d{3})/(1b\d{15})_[A-Za-z0-9]{2,5}\.jpg"
)
REF = re.compile(r"https://www\.imot\.bg/obiava-(1b\d{15})-prodava-dvustaen-apartament-([a-z0-9-]+)")


def page_url(city):
    return f"https://{HOST}/obiavi/prodazhbi/{PLACES[city]}/dvustaen"


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def absolute(s):
    return "https:" + s if s.startswith("//") else s


def checked_thumbnail(path, ref):
    found = PICTURE.fullmatch(path)
    return found and found[1] == ref[-3:] and found[2] == ref


class Fetch:
    """Only these listing pages and the thumbnails embedded in their own rows."""

    def __init__(self):
        self.rules = {}
        self.last = {}
        self.blocked = set()
        self.requests = 0

    def _read(self, host, path, limit, types, pace=1.1):
        if host in self.blocked:
            raise ValueError("host_unavailable")
        delay = self.last.get(host, 0) + pace - monotonic()
        if delay > 0:
            sleep(delay)
        conn = HTTPSConnection(host, timeout=8)
        try:
            self.requests += 1
            conn.request("GET", path, headers={"User-Agent": AGENT, "Accept": ", ".join(types)})
            r = conn.getresponse()
            if r.status == 404 and path == "/robots.txt":
                return b""
            if r.status != 200:
                if r.status in (401, 403, 429) or 500 <= r.status:
                    self.blocked.add(host)
                raise ValueError("http_" + str(r.status))
            if r.headers.get_content_type() not in types:
                raise ValueError("unexpected_type")
            data = r.read(limit + 1)
            if not data or len(data) > limit:
                raise ValueError("unexpected_size")
            return data
        finally:
            self.last[host] = monotonic()
            conn.close()

    def get(self, url, photo_ref=None):
        photo = photo_ref and checked_thumbnail(url, photo_ref)
        if not photo and url not in (page_url(place) for place in PLACES):
            raise ValueError("invalid_source")
        host, path = urlsplit(url).hostname, urlsplit(url).path
        if host not in self.rules:
            payload = self._read(host, "/robots.txt", 65536, ("text/plain",))
            robots = RobotFileParser()
            robots.parse(payload.decode("utf8").splitlines())
            self.rules[host] = robots
        robots = self.rules[host]
        if not robots.can_fetch(AGENT, url):
            raise ValueError("robots_denied")
        pace = max(1.1, robots.crawl_delay(AGENT) or 0)
        if pace > 15:
            raise ValueError("crawl_delay")
        return self._read(host, path, 524288, ("image/jpeg",) if photo else ("text/html",), pace)


@dataclass(frozen=True)
class Ad:
    city: str
    item: str
    zone: str
    area: int                  # hundredths of a square metre
    floor: int
    levels: int
    status: int                # 1 advertised in use, -1 pending, 0 unknown
    vintage: int
    price: int
    # Links exist only long enough to compare a shortlist in memory.
    photos: tuple[str, ...] = field(repr=False, compare=False, default=())

    @property
    def key(self):
        return digest("imot.bg/" + self.item)

    def geometry(self):
        return [self.city, self.zone, self.area, self.floor, self.levels, self.status, self.vintage]


def _one(row, selector):
    parts = row.css(selector)
    return " ".join(parts[0].text.split()) if parts else ""


def _parse(row, city):
    links = [REF.fullmatch(absolute(m.attrib.get("href", ""))) for m in row.css("a")]
    link = next((m for m in links if m), None)
    if not link or row.attrib.get("id") != "ida" + link[1]:
        return
    slug = PLACES[city].replace("/", "-")
    if link[2] != slug and not link[2].startswith(slug + "-"):
        return
    fields = _one(row, "div.info").split(", ")
    if not fields:
        return
    area = re.fullmatch(r"(\d{2,3})(?:[,.](\d{1,2}))?\s*кв\.?\s*м", fields[0], re.I)
    price = re.fullmatch(r"([\d ]+)\s*(?:€|euro)", _one(row, "div.price div"), re.I)
    if not area or not price:
        return
    size = int(area[1]) * 100 + int((area[2] or "").ljust(2, "0"))
    asking = int(price[1].replace(" ", ""))
    if not 1400 <= size <= 90000 or not 15000 <= asking <= 12000000:
        return
    floor = levels = status = year = 0
    for part in fields[1:8]:
        storey = re.fullmatch(r"(\d{1,2})-(?:ви|ри|ти|ми|и|ли) ет\. от (\d{1,2})", part)
        stage = re.fullmatch(
            r"(Ще бъде |Не е )?[Вв]ъведен в експлоатация(?: (\d{4})(?: - \d{4})? г\.)?", part
        )
        if storey and 1 <= int(storey[1]) <= int(storey[2]) <= 80:
            if floor:
                return
            floor, levels = int(storey[1]), int(storey[2])
        if stage:
            if status:
                return
            status, year = -1 if stage[1] else 1, int(stage[2] or 0)
    location = _one(row, "location")
    zone = re.fullmatch(r"град [^,]{1,36}, ([а-яА-Я .0-9-]{2,43})", location)
    tag = digest(city + "/" + zone[1]) if zone and not re.search(r"\d{4}", zone[1]) else ""
    photos = [absolute(m.attrib.get("src", "")) for m in row.css("img")]
    thumbs = tuple(dict.fromkeys(u for u in photos if checked_thumbnail(u, link[1])))[:4]
    return Ad(city, link[1], tag, size, floor, levels, status, year, asking, thumbs)


def extract(raw, city):
    if city not in PLACES or len(raw) > 524288:
        raise ValueError("invalid_response")
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        html = raw.decode("cp1251", "replace")
    page = Selector(html, huge_tree=False)
    seen, disputed = {}, set()
    for row in page.css("div.item[id^=ida1b]")[:40]:
        ad = _parse(row, city)
        if not ad:
            continue
        if ad.item in seen and seen[ad.item] != ad:
            disputed.add(ad.item)
        seen[ad.item] = ad
    return tuple(ad for key, ad in seen.items() if key not in disputed)
