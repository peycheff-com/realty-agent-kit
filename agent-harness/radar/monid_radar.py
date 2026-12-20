#!/usr/bin/env python3
"""Monid + freebie-radar multi-platform real estate signal collector.

Queries public Reddit/TikTok/YouTube discovery feeds via local SearXNG (zero paid API keys),
applies deterministic freebie-radar scoring (price-drop, distress, off-market, legal-doc signals),
deduplicates by canonical SHA-256 fingerprint, and emits structured JSONL.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any

DEFAULT_SEARXNG_URL = "http://127.0.0.1:8082"
DEFAULT_USER_AGENT = "realty-agent-kit-monid-radar/2.0"

PLATFORM_QUERIES: tuple[tuple[str, str], ...] = (
    ("reddit", 'site:reddit.com ("price drop" OR "motivated seller" OR "Act 16" OR "Nota Simple") apartment'),
    ("youtube", 'site:youtube.com ("real estate crash" OR "price drop" OR "property teardown") Europe'),
    ("tiktok", 'site:tiktok.com ("real estate" OR "apartment tour") ("price drop" OR "undervalued")'),
)

SIGNAL_WEIGHTS: tuple[tuple[str, re.Pattern[str], int], ...] = (
    ("price_drop", re.compile(r"\b(price\s+drop|reduced|discount|undervalued|below\s+market)\b", re.I), 30),
    ("distress_or_urgent", re.compile(r"\b(urgent|motivated\s+seller|foreclosure|auction|must\s+sell)\b", re.I), 25),
    ("legal_registry_signal", re.compile(r"\b(act\s*16|htk|nota\s+simple|dpe|grundbuch|zemljiska|imoten\s+list)\b", re.I), 25),
    ("freebie_or_open_data", re.compile(r"\b(open\s+data|free\s+dataset|public\s+registry|cadastre|deed)\b", re.I), 20),
)


@dataclass(frozen=True)
class RadarSignal:
    fingerprint: str
    platform: str
    title: str
    url: str
    snippet: str
    score: int
    matched_rules: list[str]
    discovered_at: str


def canonical_fingerprint(platform: str, url: str, title: str) -> str:
    norm = f"{platform.lower()}|{url.strip().lower()}|{re.sub(r'\\s+', ' ', title.strip().lower())}"
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()[:20]


def score_candidate(platform: str, title: str, url: str, snippet: str) -> RadarSignal:
    corpus = f"{title}\n{snippet}"
    score = 0
    matched: list[str] = []
    for name, pattern, weight in SIGNAL_WEIGHTS:
        if pattern.search(corpus):
            score += weight
            matched.append(name)
    return RadarSignal(
        fingerprint=canonical_fingerprint(platform, url, title),
        platform=platform,
        title=title.strip()[:240],
        url=url.strip(),
        snippet=snippet.strip()[:400],
        score=min(score, 100),
        matched_rules=matched,
        discovered_at=datetime.now(timezone.utc).isoformat(),
    )


def deduplicate_signals(signals: list[RadarSignal], min_score: int = 20) -> list[RadarSignal]:
    seen: set[str] = set()
    kept: list[RadarSignal] = []
    for sig in sorted(signals, key=lambda s: s.score, reverse=True):
        if sig.score < min_score or sig.fingerprint in seen:
            continue
        seen.add(sig.fingerprint)
        kept.append(sig)
    return kept


def query_searxng(searxng_url: str, query: str, timeout: float = 10.0) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode({"q": query, "format": "json"})
    req = urllib.request.Request(
        f"{searxng_url.rstrip('/')}/search?{params}",
        headers={"User-Agent": DEFAULT_USER_AGENT, "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    results = payload.get("results", [])
    return results if isinstance(results, list) else []


def run_radar(
    *,
    searxng_url: str = DEFAULT_SEARXNG_URL,
    min_score: int = 20,
    dry_run: bool = False,
) -> list[RadarSignal]:
    if dry_run:
        fixtures = [
            (
                "reddit",
                "Sofia Lozenets 2-bed Act 16 price drop 12% below deed benchmark",
                "https://www.reddit.com/r/bulgaria/comments/demo1/sofia_price_drop/",
                "Motivated seller with clean Act 16 and open data cadastre verification.",
            ),
            (
                "youtube",
                "Madrid Nota Simple + Valencia undervalued apartment teardown",
                "https://www.youtube.com/watch?v=demo2",
                "Full legal check with Nota Simple and price drop analysis.",
            ),
            (
                "tiktok",
                "Random coffee vlog",
                "https://www.tiktok.com/@demo/video/3",
                "No real estate signal here.",
            ),
        ]
        raw = [score_candidate(p, t, u, s) for p, t, u, s in fixtures]
        return deduplicate_signals(raw, min_score=min_score)

    raw_signals: list[RadarSignal] = []
    for platform, query in PLATFORM_QUERIES:
        try:
            items = query_searxng(searxng_url, query)
        except Exception:
            continue
        for item in items[:10]:
            title = str(item.get("title") or "")
            url = str(item.get("url") or "")
            snippet = str(item.get("content") or "")
            if url:
                raw_signals.append(score_candidate(platform, title, url, snippet))
    return deduplicate_signals(raw_signals, min_score=min_score)


def main() -> None:
    parser = argparse.ArgumentParser(description="Monid + freebie-radar realty signal collector")
    parser.add_argument("--searxng-url", default=os.getenv("SEARXNG_INTERNAL_URL", DEFAULT_SEARXNG_URL))
    parser.add_argument("--min-score", type=int, default=20)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    signals = run_radar(searxng_url=args.searxng_url, min_score=args.min_score, dry_run=args.dry_run)
    print(json.dumps({"ok": True, "count": len(signals), "signals": [asdict(s) for s in signals]}, indent=2))


if __name__ == "__main__":
    main()
