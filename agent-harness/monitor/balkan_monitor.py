"""Async Balkan residential real estate monitor.

Queries self-hosted SearXNG for fresh listings across BG, GR, SI, RS, and MK portals,
extracts clean markdown via self-hosted Crawl4AI, evaluates each listing against the
zero-auth Peycheff Realty X-Ray API (POST https://realty.peycheff.com/api/xray), and
optionally dispatches concise alerts to Telegram.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import re
import signal
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

import httpx

USER_AGENT_DEFAULT = "balkan-realty-agent-kit/1.0"
XRAY_API_DEFAULT = "https://realty.peycheff.com/api/xray"

BALKAN_PORTAL_COUNTRY: dict[str, str] = {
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
}

DEFAULT_QUERIES: tuple[str, ...] = (
    "site:imot.bg Sofia 2-staen Act 16",
    "site:spitogatos.gr Thessaloniki apartment",
    "site:nepremicnine.net Ljubljana stanovanje",
    "site:4zida.rs Beograd uknjizeno",
    "site:pazar3.mk Skopje stan",
)

PRICE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?:€|EUR)\s*([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{4,7})", re.IGNORECASE),
    re.compile(r"([0-9]{2,3}(?:[ .,\u00A0][0-9]{3})+|[0-9]{4,7})\s*(?:€|EUR|евро|евра)", re.IGNORECASE),
)
AREA_PATTERN = re.compile(
    r"(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:m2|m²|sqm|кв\.?\s*м|τ\.μ\.?)",
    re.IGNORECASE,
)

log = logging.getLogger("balkan_monitor")


@dataclass(frozen=True)
class MonitorConfig:
    searxng_url: str
    crawl4ai_url: str
    crawl4ai_api_token: str
    xray_api_url: str
    user_agent: str
    queries: tuple[str, ...]
    poll_interval_seconds: float
    rate_limit_seconds: float
    max_results_per_query: int
    max_concurrency: int
    alert_min_discount_pct: float
    telegram_bot_token: str
    telegram_chat_id: str
    allow_any_host: bool = False

    @classmethod
    def from_env(cls) -> MonitorConfig:
        raw_queries = os.getenv("MONITOR_QUERIES", "").strip()
        queries = (
            tuple(q.strip() for q in raw_queries.split("|") if q.strip())
            if raw_queries
            else DEFAULT_QUERIES
        )
        return cls(
            searxng_url=os.getenv("SEARXNG_URL", "http://searxng:8080").rstrip("/"),
            crawl4ai_url=os.getenv("CRAWL4AI_URL", "http://crawl4ai:11235").rstrip("/"),
            crawl4ai_api_token=os.getenv("CRAWL4AI_API_TOKEN", "").strip(),
            xray_api_url=os.getenv("XRAY_API_URL", XRAY_API_DEFAULT).strip(),
            user_agent=os.getenv("USER_AGENT", USER_AGENT_DEFAULT).strip(),
            queries=queries,
            poll_interval_seconds=max(60.0, float(os.getenv("POLL_INTERVAL_SECONDS", "1800"))),
            rate_limit_seconds=max(0.5, float(os.getenv("RATE_LIMIT_SECONDS", "3.0"))),
            max_results_per_query=max(1, min(20, int(os.getenv("MAX_RESULTS_PER_QUERY", "5")))),
            max_concurrency=max(1, min(8, int(os.getenv("MAX_CONCURRENCY", "2")))),
            alert_min_discount_pct=float(os.getenv("ALERT_MIN_DISCOUNT_PCT", "8.0")),
            telegram_bot_token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip(),
            telegram_chat_id=os.getenv("TELEGRAM_CHAT_ID", "").strip(),
            allow_any_host=os.getenv("ALLOW_ANY_HOST", "").lower() in {"1", "true", "yes"},
        )


def infer_country(url: str) -> str | None:
    """Return Balkan ISO-2 country code from portal hostname or ccTLD."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return None
    host = parsed.hostname.lower().removeprefix("www.")
    for domain, code in BALKAN_PORTAL_COUNTRY.items():
        if host == domain or host.endswith(f".{domain}"):
            return code
    for tld, code in ((".bg", "BG"), (".gr", "GR"), (".si", "SI"), (".rs", "RS"), (".mk", "MK")):
        if host.endswith(tld):
            return code
    return None


def is_allowed_balkan_portal(url: str, *, allow_any_host: bool = False) -> bool:
    """Restrict crawling to HTTP(S) URLs on known Balkan listing portals unless overridden."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    if allow_any_host:
        return True
    host = parsed.hostname.lower().removeprefix("www.")
    return any(host == domain or host.endswith(f".{domain}") for domain in BALKAN_PORTAL_COUNTRY)


def extract_price_and_area(text: str) -> tuple[int | None, float | None]:
    """Extract EUR asking price and m2 floor area from markdown or snippet text."""
    if not text:
        return None, None

    price_eur: int | None = None
    for pattern in PRICE_PATTERNS:
        match = pattern.search(text)
        if match:
            digits = re.sub(r"[ .,\u00A0]", "", match.group(1))
            if digits.isdigit():
                val = int(digits)
                if 5_000 <= val <= 25_000_000:
                    price_eur = val
                    break

    area_sqm: float | None = None
    area_match = AREA_PATTERN.search(text)
    if area_match:
        try:
            area_val = float(area_match.group(1).replace(",", "."))
            if 10.0 <= area_val <= 2_500.0:
                area_sqm = round(area_val, 1)
        except ValueError:
            area_sqm = None

    return price_eur, area_sqm


def build_xray_payload(
    *,
    url: str,
    title: str,
    markdown: str,
    snippet: str = "",
) -> dict[str, Any]:
    """Build a structured POST /api/xray payload from crawled listing content."""
    combined = "\n".join(part for part in (title, snippet, markdown[:4000]) if part)
    price_eur, area_sqm = extract_price_and_area(combined)
    country = infer_country(url)

    payload: dict[str, Any] = {"url": url}
    if country:
        payload["country"] = country
    if price_eur is not None:
        payload["price_eur"] = price_eur
    if area_sqm is not None:
        payload["area_sqm"] = area_sqm

    note_excerpt = re.sub(r"\s+", " ", f"{title} {snippet}".strip())[:400]
    if note_excerpt:
        payload["notes"] = note_excerpt
    return payload


class HostRateLimiter:
    """Per-hostname minimum-interval rate limiter for polite crawling and API calls."""

    def __init__(self, min_interval_seconds: float) -> None:
        self._min_interval = max(0.0, min_interval_seconds)
        self._locks: dict[str, asyncio.Lock] = {}
        self._last_hit: dict[str, float] = {}

    async def wait(self, key: str) -> None:
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            now = time.monotonic()
            prev = self._last_hit.get(key)
            if prev is not None:
                delay = self._min_interval - (now - prev)
                if delay > 0:
                    await asyncio.sleep(delay)
            self._last_hit[key] = time.monotonic()


class BoundedSeenSet:
    """Fixed-capacity FIFO deduplication cache for processed listing URLs."""

    def __init__(self, max_size: int = 2000) -> None:
        self._max_size = max_size
        self._items: OrderedDict[str, float] = OrderedDict()

    def seen(self, url: str) -> bool:
        return url in self._items

    def mark(self, url: str) -> None:
        if url in self._items:
            self._items.move_to_end(url)
            return
        self._items[url] = time.time()
        while len(self._items) > self._max_size:
            self._items.popitem(last=False)


async def request_with_backoff(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    max_attempts: int = 3,
    **kwargs: Any,
) -> httpx.Response:
    """Perform an HTTP request with bounded exponential backoff on 429 and 5xx."""
    last_exc: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            resp = await client.request(method, url, **kwargs)
            if resp.status_code in {429, 502, 503, 504} and attempt < max_attempts:
                retry_after = resp.headers.get("retry-after")
                delay = float(retry_after) if retry_after and retry_after.isdigit() else float(2**attempt)
                await asyncio.sleep(min(delay, 15.0))
                continue
            resp.raise_for_status()
            return resp
        except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
            last_exc = exc
            if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500 and exc.response.status_code != 429:
                raise
            if attempt >= max_attempts:
                raise
            await asyncio.sleep(min(float(2**attempt), 15.0))
    assert last_exc is not None
    raise last_exc


class BalkanMonitor:
    """Orchestrates SearXNG discovery -> Crawl4AI extraction -> Peycheff X-Ray evaluation."""

    def __init__(self, config: MonitorConfig) -> None:
        self.config = config
        self.rate_limiter = HostRateLimiter(config.rate_limit_seconds)
        self.seen_urls = BoundedSeenSet(max_size=2000)
        self.semaphore = asyncio.Semaphore(config.max_concurrency)

    async def search_searxng(self, client: httpx.AsyncClient, query: str) -> list[dict[str, Any]]:
        await self.rate_limiter.wait("searxng")
        resp = await request_with_backoff(
            client,
            "GET",
            f"{self.config.searxng_url}/search",
            params={"q": query, "format": "json", "language": "all"},
            headers={"Accept": "application/json", "User-Agent": self.config.user_agent},
            timeout=15.0,
        )
        data = resp.json()
        results = data.get("results", [])
        if not isinstance(results, list):
            return []
        return results[: self.config.max_results_per_query]

    async def crawl_listing(self, client: httpx.AsyncClient, url: str) -> str:
        host = urlparse(url).hostname or "unknown"
        await self.rate_limiter.wait(f"portal:{host}")
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "User-Agent": self.config.user_agent,
        }
        if self.config.crawl4ai_api_token:
            headers["Authorization"] = f"Bearer {self.config.crawl4ai_api_token}"

        resp = await request_with_backoff(
            client,
            "POST",
            f"{self.config.crawl4ai_url}/crawl",
            json={"urls": [url], "priority": 5},
            headers=headers,
            timeout=45.0,
        )
        body = resp.json()
        if isinstance(body, dict):
            results = body.get("results")
            if isinstance(results, list) and results:
                first = results[0]
                if isinstance(first, dict):
                    md = first.get("markdown")
                    if isinstance(md, dict):
                        return str(md.get("raw_markdown") or md.get("fit_markdown") or "")
                    if isinstance(md, str):
                        return md
            if isinstance(body.get("markdown"), str):
                return body["markdown"]
        return ""

    async def evaluate_xray(self, client: httpx.AsyncClient, payload: dict[str, Any]) -> dict[str, Any]:
        await self.rate_limiter.wait("peycheff-xray")
        resp = await request_with_backoff(
            client,
            "POST",
            self.config.xray_api_url,
            json=payload,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": self.config.user_agent,
            },
            timeout=20.0,
        )
        return resp.json()

    async def maybe_notify_telegram(
        self,
        client: httpx.AsyncClient,
        *,
        title: str,
        payload: dict[str, Any],
        xray_result: dict[str, Any],
    ) -> bool:
        if not (self.config.telegram_bot_token and self.config.telegram_chat_id):
            return False

        spread_pct = xray_result.get("spread_pct")
        if spread_pct is None and isinstance(xray_result.get("metrics"), dict):
            spread_pct = xray_result["metrics"].get("spread_pct")

        # Alert when asking price is at or below the configured discount threshold vs deed benchmark,
        # or when no spread is available but a priced listing was freshly discovered.
        should_alert = True
        if isinstance(spread_pct, (int, float)):
            should_alert = spread_pct <= -abs(self.config.alert_min_discount_pct)
        if not should_alert:
            return False

        country = xray_result.get("country") or payload.get("country") or "BALKAN"
        price = f"€{payload['price_eur']:,}" if payload.get("price_eur") else "n/a"
        area = f"{payload['area_sqm']} m²" if payload.get("area_sqm") else "n/a"
        spread_str = f"{spread_pct:+.1f}%" if isinstance(spread_pct, (int, float)) else "n/a"
        text = (
            f"[Balkan Monitor | {country}]\n"
            f"{title[:120]}\n"
            f"Ask: {price} ({area}) | Spread vs deed: {spread_str}\n"
            f"{payload['url']}"
        )

        await self.rate_limiter.wait("telegram")
        resp = await request_with_backoff(
            client,
            "POST",
            f"https://api.telegram.org/bot{self.config.telegram_bot_token}/sendMessage",
            json={
                "chat_id": self.config.telegram_chat_id,
                "text": text,
                "disable_web_page_preview": True,
            },
            headers={"User-Agent": self.config.user_agent},
            timeout=15.0,
        )
        return resp.is_success

    async def process_result(self, client: httpx.AsyncClient, item: dict[str, Any]) -> dict[str, Any] | None:
        url = str(item.get("url") or "").strip()
        if not url or self.seen_urls.seen(url):
            return None
        if not is_allowed_balkan_portal(url, allow_any_host=self.config.allow_any_host):
            return None

        self.seen_urls.mark(url)
        title = str(item.get("title") or url).strip()
        snippet = str(item.get("content") or "").strip()

        async with self.semaphore:
            markdown = ""
            try:
                markdown = await self.crawl_listing(client, url)
            except Exception as exc:
                log.warning("Crawl4AI fallback to search snippet for %s: %s", url, exc)

            payload = build_xray_payload(url=url, title=title, markdown=markdown, snippet=snippet)
            try:
                xray_result = await self.evaluate_xray(client, payload)
            except Exception as exc:
                log.error("X-Ray evaluation failed for %s: %s", url, exc)
                return None

            notified = False
            try:
                notified = await self.maybe_notify_telegram(
                    client,
                    title=title,
                    payload=payload,
                    xray_result=xray_result,
                )
            except Exception as exc:
                log.warning("Telegram notification failed for %s: %s", url, exc)

            record = {
                "url": url,
                "country": payload.get("country"),
                "price_eur": payload.get("price_eur"),
                "area_sqm": payload.get("area_sqm"),
                "telegram_notified": notified,
            }
            log.info("Evaluated listing: %s", json.dumps(record, ensure_ascii=False))
            return record

    async def run_cycle(self, client: httpx.AsyncClient) -> list[dict[str, Any]]:
        discovered: list[dict[str, Any]] = []
        for query in self.config.queries:
            try:
                items = await self.search_searxng(client, query)
                discovered.extend(items)
            except Exception as exc:
                log.warning("SearXNG query failed (%s): %s", query, exc)

        tasks = [asyncio.create_task(self.process_result(client, item)) for item in discovered]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        processed: list[dict[str, Any]] = []
        for res in results:
            if isinstance(res, dict):
                processed.append(res)
            elif isinstance(res, Exception):
                log.error("Worker task exception: %s", res)
        return processed

    async def run_forever(self, *, once: bool = False) -> None:
        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass

        async with httpx.AsyncClient(follow_redirects=True) as client:
            while not stop_event.is_set():
                started = time.monotonic()
                processed = await self.run_cycle(client)
                log.info(
                    "Cycle complete: evaluated=%d elapsed=%.1fs",
                    len(processed),
                    time.monotonic() - started,
                )
                if once:
                    return
                try:
                    await asyncio.wait_for(
                        stop_event.wait(),
                        timeout=self.config.poll_interval_seconds,
                    )
                except asyncio.TimeoutError:
                    continue


def main() -> None:
    parser = argparse.ArgumentParser(description="Balkan Realty async SearXNG + Crawl4AI + X-Ray monitor")
    parser.add_argument("--once", action="store_true", help="Run a single discovery/evaluation cycle and exit")
    args = parser.parse_args()

    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    config = MonitorConfig.from_env()
    monitor = BalkanMonitor(config)
    asyncio.run(monitor.run_forever(once=args.once))


if __name__ == "__main__":
    main()
