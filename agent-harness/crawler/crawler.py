"""24/7 Multi-Market Real Estate Duplicate & Price-Signal Crawler.

Queries self-hosted SearXNG for public European & Balkan listings, extracts
structured metadata and optional public thumbnail perceptual hashes (zero
CAPTCHA bypass), upserts 64-dim vectors into Qdrant (`realty_listing_photos`),
and reports cross-broker duplicate candidates to `realty-control-plane`.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import math
import os
import re
import time
from typing import Any
from urllib.parse import urlparse

import httpx
from PIL import Image

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [realty-crawler] %(levelname)s %(message)s",
)
log = logging.getLogger("realty-crawler")

PORTAL_COUNTRY: dict[str, str] = {
    "imot.bg": "BG",
    "alo.bg": "BG",
    "homes.bg": "BG",
    "spitogatos.gr": "GR",
    "xe.gr": "GR",
    "nepremicnine.net": "SI",
    "4zida.rs": "RS",
    "halooglasi.com": "RS",
    "pazar3.mk": "MK",
    "reklama5.mk": "MK",
    "idealista.pt": "PT",
    "idealista.es": "ES",
    "idealista.it": "IT",
    "immobiliare.it": "IT",
    "seloger.com": "FR",
    "rightmove.co.uk": "GB",
    "zoopla.co.uk": "GB",
}

DEFAULT_QUERIES: tuple[tuple[str, str, str], ...] = (
    ("BG", "Sofia", "imot.bg Sofia 2-staen EUR"),
    ("BG", "Sofia", "alo.bg Sofia 2-staen EUR"),
    ("BG", "Varna", "imot.bg Varna dvustaen EUR"),
    ("GR", "Athens", "spitogatos.gr Athens apartment EUR"),
    ("GR", "Thessaloniki", "spitogatos.gr Thessaloniki apartment EUR"),
    ("SI", "Ljubljana", "nepremicnine.net Ljubljana stanovanje EUR"),
    ("RS", "Belgrade", "4zida.rs Beograd stan EUR"),
    ("MK", "Skopje", "pazar3.mk Skopje stan EUR"),
    ("PT", "Lisbon", "idealista.pt Lisboa apartamento EUR"),
    ("ES", "Madrid", "idealista.es Madrid piso EUR"),
    ("IT", "Milan", "immobiliare.it Milano bilocale EUR"),
    ("FR", "Paris", "seloger.com Paris appartement EUR"),
    ("GB", "London", "rightmove.co.uk London flat GBP"),
)

PRICE_RE = re.compile(
    r"(?:€|EUR)\s*([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{5,7})|"
    r"([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{5,7})\s*(?:€|EUR|евро|евра)",
    re.IGNORECASE,
)
AREA_RE = re.compile(r"\b(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:m2|m²|sqm|кв\.?\s*м|τ\.μ\.?)\b", re.IGNORECASE)
OG_IMAGE_RE = re.compile(r'<meta[^>]+(?:property|name)=["\'](?:og:image|twitter:image)["\'][^>]+content=["\'](https://[^"\']+)["\']', re.IGNORECASE)
LOGO_IMAGE_RE = re.compile(r"(?:logo|social-img|share-fb|og-default|favicon|avatar|placeholder|sprite|icon)", re.IGNORECASE)
CATEGORY_URL_RE = re.compile(r"/(?:obiavi/prodazhbi|property-for-sale/find|venta-viviendas|vendita-case|achat-immobilier|prodaja-stanova/?$|search|results)/?$", re.IGNORECASE)


def is_listing_detail_url(url: str) -> bool:
    if CATEGORY_URL_RE.search(url):
        return False
    # Prefer URLs with numeric listing IDs or concrete offer slugs
    return bool(re.search(r"(?:\d{5,}|obiava-|property-|inmueble|annuncio|annonce|oglas|details)", url, re.IGNORECASE))


def parse_price(text: str) -> int | None:
    m = PRICE_RE.search(text or "")
    if not m:
        return None
    raw = (m.group(1) or m.group(2) or "").replace(" ", "").replace("\u00a0", "").replace(".", "").replace(",", "")
    try:
        val = int(raw)
        return val if 15_000 <= val <= 15_000_000 else None
    except ValueError:
        return None


def parse_area(text: str) -> float | None:
    m = AREA_RE.search(text or "")
    if not m:
        return None
    try:
        val = float(m.group(1).replace(",", "."))
        return round(val, 1) if 15.0 <= val <= 1000.0 else None
    except ValueError:
        return None


def infer_portal(url: str) -> tuple[str, str | None]:
    host = (urlparse(url).hostname or "").lower().removeprefix("www.")
    for domain, cc in PORTAL_COUNTRY.items():
        if host == domain or host.endswith("." + domain):
            return domain, cc
    return host or "web", None


def stable_point_id(url: str) -> int:
    return int(hashlib.sha256(url.encode("utf-8")).hexdigest()[:15], 16)


def normalize_vec(vec: list[float]) -> list[float]:
    norm = math.sqrt(sum(x * x for x in vec))
    if norm <= 1e-9:
        return [1.0 / math.sqrt(len(vec))] * len(vec)
    return [round(x / norm, 6) for x in vec]


def image_bytes_to_vec64(raw: bytes) -> list[float] | None:
    try:
        img = Image.open(io.BytesIO(raw)).convert("L").resize((9, 8))
        px = list(img.getdata())
        vec: list[float] = []
        for row in range(8):
            for col in range(8):
                a = px[row * 9 + col]
                b = px[row * 9 + col + 1]
                vec.append(1.0 if a > b else -1.0)
        return normalize_vec(vec)
    except Exception:
        return None


def text_feature_vec64(country: str, city: str, area: float | None, price: int | None, text: str) -> list[float]:
    buckets = [0.0] * 64
    tokens = re.findall(r"[a-z0-9а-яё]{3,}", f"{country} {city} {text}".lower())
    # Weight city + rounded area bucket strongly so same-unit cross-broker listings cluster
    weighted = [f"cc:{country}", f"city:{city.lower()}"] * 4
    if area:
        weighted += [f"area:{int(round(area / 5.0) * 5)}"] * 5
    if price:
        weighted += [f"price:{int(round(price / 25000.0) * 25000)}"] * 2
    for tok in weighted + tokens[:40]:
        h = hashlib.blake2b(tok.encode("utf-8"), digest_size=4).digest()
        idx = h[0] % 64
        sign = 1.0 if (h[1] & 1) else -1.0
        buckets[idx] += sign
    return normalize_vec(buckets)


def ensure_qdrant_collection(client: httpx.Client, qdrant_url: str, collection: str) -> None:
    r = client.get(f"{qdrant_url}/collections/{collection}", timeout=5.0)
    if r.status_code == 200:
        return
    client.put(
        f"{qdrant_url}/collections/{collection}",
        json={"vectors": {"size": 64, "distance": "Cosine"}},
        timeout=8.0,
    )
    for field, schema in (("country", "keyword"), ("portal", "keyword"), ("area_sqm", "float")):
        client.put(
            f"{qdrant_url}/collections/{collection}/index",
            json={"field_name": field, "field_schema": schema},
            timeout=5.0,
        )


def run_cycle(
    searxng_url: str,
    qdrant_url: str,
    collection: str,
    control_plane_url: str,
    webhook_secret: str,
    max_per_query: int = 4,
    fetch_thumbs: bool = True,
) -> dict[str, Any]:
    stats = {"queries": 0, "results_seen": 0, "points_upserted": 0, "duplicates_reported": 0, "errors": 0}
    headers = {"User-Agent": "realty-agent-kit-crawler/2.2 (+https://realty.peycheff.com)"}

    with httpx.Client(headers=headers, follow_redirects=True) as client:
        ensure_qdrant_collection(client, qdrant_url, collection)

        for country, city, query in DEFAULT_QUERIES:
            stats["queries"] += 1
            try:
                res = client.get(
                    f"{searxng_url}/search",
                    params={"q": query, "format": "json", "language": "en"},
                    timeout=12.0,
                )
                if res.status_code != 200:
                    stats["errors"] += 1
                    continue
                items = (res.json().get("results") or [])[:max_per_query]
            except Exception as exc:
                log.warning("SearXNG query failed (%s): %s", query, exc)
                stats["errors"] += 1
                continue

            for item in items:
                url = str(item.get("url") or "").strip()
                if not url.startswith("http") or not is_listing_detail_url(url):
                    continue
                stats["results_seen"] += 1
                title = str(item.get("title") or "")
                snippet = str(item.get("content") or "")
                combined = f"{title} {snippet}"
                portal, detected_cc = infer_portal(url)
                cc = detected_cc or country
                price_eur = parse_price(combined)
                area_sqm = parse_area(combined)

                vec: list[float] | None = None
                vector_mode = "structured_signature"

                if fetch_thumbs:
                    try:
                        img_url = str(item.get("img_src") or item.get("thumbnail") or "").strip()
                        if not img_url and url.startswith("https://"):
                            page = client.get(url, timeout=6.0)
                            if page.status_code == 200 and "text/html" in (page.headers.get("content-type") or ""):
                                html = page.text[:80_000]
                                if price_eur is None:
                                    price_eur = parse_price(html[:20_000])
                                if area_sqm is None:
                                    area_sqm = parse_area(html[:20_000])
                                m = OG_IMAGE_RE.search(html)
                                if m:
                                    img_url = m.group(1)
                        if img_url.startswith("https://") and not LOGO_IMAGE_RE.search(img_url):
                            img_res = client.get(img_url, timeout=6.0)
                            if img_res.status_code == 200 and len(img_res.content) < 1_500_000:
                                vec = image_bytes_to_vec64(img_res.content)
                                if vec:
                                    vector_mode = "visual_dhash_64"
                    except Exception:
                        pass

                if vec is None:
                    vec = text_feature_vec64(cc, city, area_sqm, price_eur, combined)

                pid = stable_point_id(url)
                payload = {
                    "url": url,
                    "portal": portal,
                    "country": cc,
                    "city": city,
                    "title": title[:160],
                    "price_eur": price_eur,
                    "area_sqm": area_sqm,
                    "vector_mode": vector_mode,
                    "observed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                }

                # Search for potential cross-broker duplicates BEFORE upserting self
                try:
                    search_res = client.post(
                        f"{qdrant_url}/collections/{collection}/points/search",
                        json={
                            "vector": vec,
                            "limit": 3,
                            "with_payload": True,
                            "score_threshold": 0.90,
                            "filter": {"must": [{"key": "country", "match": {"value": cc}}]},
                        },
                        timeout=6.0,
                    )
                    if search_res.status_code == 200:
                        for hit in search_res.json().get("result") or []:
                            hit_payload = hit.get("payload") or {}
                            hit_url = str(hit_payload.get("url") or "")
                            if hit_url == url or not hit_url:
                                continue
                            # Only report genuine cross-listing duplicate signals (either visual_dhash_64 match >= 0.92 or concrete price gap)
                            hit_price = hit_payload.get("price_eur")
                            savings = (
                                abs(price_eur - hit_price)
                                if isinstance(price_eur, int) and isinstance(hit_price, int) and price_eur != hit_price
                                else None
                            )
                            score_val = round(float(hit.get("score") or 0.0), 4)
                            if vector_mode != "visual_dhash_64" and savings is None:
                                continue
                            if vector_mode == "visual_dhash_64" and score_val < 0.92:
                                continue
                            if control_plane_url and webhook_secret:
                                client.post(
                                    f"{control_plane_url}/duplicates/ingest",
                                    headers={"Authorization": f"Bearer {webhook_secret}"},
                                    json={
                                        "country": cc,
                                        "city": city,
                                        "listing_url": url,
                                        "match_url": hit_url,
                                        "listing_price_eur": price_eur,
                                        "match_price_eur": hit_price,
                                        "savings_eur": savings,
                                        "score": round(float(hit.get("score") or 0.0), 4),
                                        "vector_mode": vector_mode,
                                    },
                                    timeout=6.0,
                                )
                                stats["duplicates_reported"] += 1
                except Exception as exc:
                    log.debug("Duplicate search/report skipped: %s", exc)

                try:
                    up = client.put(
                        f"{qdrant_url}/collections/{collection}/points",
                        json={"points": [{"id": pid, "vector": vec, "payload": payload}]},
                        timeout=6.0,
                    )
                    if up.status_code == 200:
                        stats["points_upserted"] += 1
                except Exception as exc:
                    log.warning("Qdrant upsert failed: %s", exc)
                    stats["errors"] += 1

            time.sleep(0.5)

    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Realty 24/7 duplicate & price-signal crawler")
    parser.add_argument("--once", action="store_true", help="Run a single crawl cycle and exit")
    parser.add_argument("--no-thumbs", action="store_true", help="Skip thumbnail downloads")
    args = parser.parse_args()

    searxng_url = os.getenv("SEARXNG_URL", "http://searxng:8080").rstrip("/")
    qdrant_url = os.getenv("QDRANT_URL", "http://qdrant:6333").rstrip("/")
    collection = os.getenv("QDRANT_COLLECTION", "realty_listing_photos")
    control_plane_url = os.getenv("CONTROL_PLANE_URL", "http://realty-control-plane:8787").rstrip("/")
    webhook_secret = os.getenv("WEBHOOK_SHARED_SECRET", "").strip()
    interval = max(120, int(os.getenv("CRAWL_INTERVAL_SECONDS", "1800")))

    while True:
        stats = run_cycle(
            searxng_url=searxng_url,
            qdrant_url=qdrant_url,
            collection=collection,
            control_plane_url=control_plane_url,
            webhook_secret=webhook_secret,
            fetch_thumbs=not args.no_thumbs,
        )
        print(json.dumps({"event": "crawl_cycle_complete", **stats}))
        if args.once:
            break
        time.sleep(interval)


if __name__ == "__main__":
    main()
