"""Read-only price checks from spoken amounts or telephone keypad events."""
from __future__ import annotations

import json
import math
import re
import urllib.request
from urllib.parse import urlsplit

ENDPOINT = "https://realty.peycheff.com/mcp"
XRAY_ENDPOINT = "https://realty.peycheff.com/api/xray"
VERSION = "2026-07-28"
TOOL = "xray_balkan_listing"
PLACES = frozenset("""bg-sofia bg-sandanski bg-plovdiv bg-varna bg-burgas bg-bansko
gr-thessaloniki gr-kavala gr-halkidiki gr-athens si-ljubljana si-koper si-maribor
rs-belgrade rs-novisad rs-nis mk-skopje mk-ohrid me-podgorica me-budva me-kotor
es-madrid es-barcelona es-valencia es-malaga
pt-lisbon pt-porto pt-faro
it-milan it-rome it-florence
fr-paris fr-lyon fr-nice
de-berlin de-munich de-frankfurt
at-vienna at-graz at-salzburg
ch-zurich ch-geneva ch-basel
nl-amsterdam nl-rotterdam nl-utrecht
be-brussels be-antwerp be-ghent
lu-luxembourg
gb-london gb-manchester gb-edinburgh
ie-dublin ie-cork
pl-warsaw pl-krakow pl-gdansk
cz-prague cz-brno
sk-bratislava sk-kosice
hu-budapest hu-debrecen
ro-bucharest ro-cluj ro-brasov
hr-zagreb hr-split hr-dubrovnik
dk-copenhagen dk-aarhus
se-stockholm se-gothenburg se-malmo
no-oslo no-bergen
fi-helsinki fi-tampere
ee-tallinn ee-tartu
lv-riga lv-jurmala
lt-vilnius lt-kaunas
cy-limassol cy-nicosia cy-paphos
mt-valletta mt-sliema""".split())


def inputs(place: str, price: int, area: float) -> dict:
    if place not in PLACES:
        raise ValueError("Confirm a supported place first")
    if type(price) is not int or not 15000 <= price <= 12000000:
        raise ValueError("The asking price must be in whole euros")
    if type(area) not in (int, float) or not math.isfinite(area) or not 14 <= area <= 900:
        raise ValueError("Confirm an area from 14 to 900 square metres")
    return {"corridorId": place, "askingEur": price, "areaSqm": area}


def keypad(place: str, digits: str) -> dict:
    entry = re.fullmatch(r"([1-9][0-9]{4,7})\*([1-9][0-9]{1,2})#", digits)
    if not entry:
        raise ValueError("Enter asking euros, star, whole square metres and hash")
    return inputs(place, int(entry[1]), int(entry[2]))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def read_price(facts: dict, endpoint: str = ENDPOINT) -> dict:
    """Return a short grounded reading. Only the three confirmed facts leave."""
    url = urlsplit(endpoint)
    if (url.username or url.password or url.query or url.fragment or url.path not in ("/mcp", "/api/mcp")
            or not ((url.scheme == "https" and url.netloc == "realty.peycheff.com")
                    or (url.scheme == "http" and url.hostname == "127.0.0.1" and url.port))):
        raise ValueError("The price service must be Realty or the loopback test server")
    args = inputs(facts["corridorId"], facts["askingEur"], facts["areaSqm"])
    params = {"name": TOOL, "arguments": args, "_meta": {
        "io.modelcontextprotocol/protocolVersion": VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
    }}
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}).encode()
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(endpoint, data=payload, headers={
        "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/call", "Mcp-Name": TOOL,
        "User-Agent": "realty-agent-kit/2.1",
    })
    with client.open(request, timeout=8) as response:
        if response.headers.get_content_type() != "application/json":
            raise ValueError("Unexpected response type")
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("Unexpected response length")
    reply = json.loads(raw)
    result = reply.get("result") or {}
    data = result.get("structuredContent") or {}
    if (reply.get("id") != 1 or result.get("resultType") != "complete" or result.get("isError")
            or not data.get("complete") or any(data["input"].get(k) != v for k, v in args.items())):
        raise ValueError("No matching price check")
    source = data["reference"]
    return {
        **args, "askingPerSqm": data["metrics"]["askingPerSqm"],
        "estimatedTotalEur": data["closing"]["allInEur"],
        "referenceEurPerSqm": source["value"], "kind": source["kind"],
        "method": source["method"]["en"], "publisher": source["publisher"],
        "sourceUrl": source["url"], "titleVerified": False, "contactAuthorized": False,
    }


def normalize_preread(raw: dict) -> dict:
    """Normalize a listing X-Ray / duplicate / deed benchmark pre-read payload."""
    if not isinstance(raw, dict):
        raise ValueError("Pre-read payload must be a JSON object")
    asking_eur = raw.get("asking_eur") or raw.get("price_eur") or raw.get("askingEur")
    area_sqm = raw.get("area_sqm") or raw.get("areaSqm")
    ask_per_sqm = raw.get("ask_eur_sqm") or raw.get("asking_per_sqm") or raw.get("askingPerSqm")
    if ask_per_sqm is None and asking_eur and area_sqm:
        try:
            ask_per_sqm = round(float(asking_eur) / max(float(area_sqm), 1.0))
        except (TypeError, ValueError):
            ask_per_sqm = None
    deed_sqm = (
        raw.get("deed_benchmark_eur_sqm")
        or raw.get("referenceEurPerSqm")
        or raw.get("deed_eur_sqm")
    )
    spread_pct = raw.get("spread_pct")
    if spread_pct is None and ask_per_sqm and deed_sqm:
        try:
            spread_pct = round(((float(ask_per_sqm) - float(deed_sqm)) / max(float(deed_sqm), 1.0)) * 100.0, 1)
        except (TypeError, ValueError):
            spread_pct = None
    dup_spread = raw.get("duplicate_spread_eur") or raw.get("savings_eur") or 0
    red_flags = raw.get("red_flags") if isinstance(raw.get("red_flags"), list) else []
    return {
        "listing_url": str(raw.get("listing_url") or raw.get("url") or ""),
        "title": str(raw.get("title") or raw.get("listing_title") or ""),
        "country": str(raw.get("country") or "").upper()[:2],
        "corridor": str(raw.get("corridor") or raw.get("corridorId") or ""),
        "asking_eur": int(round(float(asking_eur))) if asking_eur is not None else None,
        "area_sqm": float(area_sqm) if area_sqm is not None else None,
        "ask_eur_sqm": int(round(float(ask_per_sqm))) if ask_per_sqm is not None else None,
        "deed_benchmark_eur_sqm": int(round(float(deed_sqm))) if deed_sqm is not None else None,
        "spread_pct": float(spread_pct) if spread_pct is not None else None,
        "duplicate_spread_eur": int(round(float(dup_spread))) if dup_spread else 0,
        "duplicate_portal": str(raw.get("duplicate_portal") or ""),
        "red_flags": [str(flag)[:180] for flag in red_flags[:5] if str(flag).strip()],
        "verify_unit_url": str(raw.get("verify_unit_url") or ""),
    }


def fetch_preread_xray(
    listing_url: str,
    country: str = "",
    corridor: str = "",
    endpoint: str = XRAY_ENDPOINT,
) -> dict:
    """Fetch a read-only pre-read X-Ray from Realty or the loopback test server before sentence #1."""
    if not isinstance(listing_url, str) or not listing_url.startswith(("http://", "https://")):
        raise ValueError("listing_url must be an http(s) URL")
    url = urlsplit(endpoint)
    if (
        url.username
        or url.password
        or url.query
        or url.fragment
        or url.path != "/api/xray"
        or not (
            (url.scheme == "https" and url.netloc == "realty.peycheff.com")
            or (url.scheme == "http" and url.hostname == "127.0.0.1" and url.port)
        )
    ):
        raise ValueError("The X-Ray service must be Realty or the loopback test server")
    body = {"url": listing_url}
    if country:
        body["country"] = country.upper()[:2]
    if corridor:
        body["corridor"] = corridor
    payload = json.dumps(body).encode()
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(
        endpoint,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "realty-agent-kit/3.0",
        },
    )
    with client.open(request, timeout=8) as response:
        if response.headers.get_content_type() != "application/json":
            raise ValueError("Unexpected response type")
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("Unexpected response length")
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("Unexpected X-Ray response")
    parsed.setdefault("listing_url", listing_url)
    if country:
        parsed.setdefault("country", country.upper()[:2])
    if corridor:
        parsed.setdefault("corridor", corridor)
    return normalize_preread(parsed)
