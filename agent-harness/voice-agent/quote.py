"""Read-only price checks from spoken amounts or telephone keypad events."""
from __future__ import annotations

import json
import math
import re
import urllib.request
from urllib.parse import urlsplit

ENDPOINT = "https://realty.peycheff.com/mcp"
VERSION = "2026-07-28"
TOOL = "xray_balkan_listing"
PLACES = frozenset("""bg-sofia bg-sandanski bg-plovdiv bg-varna bg-burgas bg-bansko
gr-thessaloniki gr-kavala gr-halkidiki gr-athens si-ljubljana si-koper si-maribor
rs-belgrade rs-novisad rs-nis mk-skopje mk-ohrid""".split())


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
