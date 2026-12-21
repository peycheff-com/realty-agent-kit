"""Run one bounded pass, independent of the contact and invitation services."""

import argparse
import json
from http.client import HTTPException
from pathlib import Path
import sys
import time

from index import Ledger
from source import Fetch, PLACES, extract, page_url
from thumbnails import overlap


def run(ledger, cities, source, at, photo_pairs=0):
    ledger.prune(at)
    seen, pairs, notes = [], [], {}
    for town in dict.fromkeys(cities):
        if ledger.fresh(town, at):
            notes[town] = {"status": "fresh"}
            continue
        try:
            rows = extract(source.get(page_url(town)), town)
        except (ValueError, HTTPException, OSError) as exc:
            notes[town] = {"status": "unavailable", "reason": type(exc).__name__}
            continue
        note = ledger.observe(town, rows, at)
        notes[town] = note
        if note["status"] == "observed":
            seen.extend(rows)
            pairs.extend(ledger.pairs(rows, at))
    ordered = sorted(pairs, key=lambda x: (x[0].area != x[1].area, x[0].price - x[1].price))
    findings = []
    for a, b in ordered:
        item = {"keys": [a.key, b.key], "city": a.city, "asksEur": [a.price, b.price],
                "differenceEur": b.price - a.price, "sameUnitVerified": False,
                "sameArea": a.area == b.area, "sameYearClaim": bool(a.vintage and a.vintage == b.vintage)}
        if photo_pairs > 0 and item["differenceEur"] and item["sameArea"] and a.photos and b.photos:
            item["comparison"] = overlap(a, b, source.get)
            photo_pairs -= 1
        findings.append(item)
    return {"places": notes, "requests": source.requests, "pointsWritten": len(seen),
            "pairs": findings, "unitIdentityChecked": False, "priceChangesAreAsks": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True, help="Private Qdrant local directory outside the checkout")
    parser.add_argument("--city", action="append", choices=list(PLACES))
    parser.add_argument("--compare-thumbnails", action="store_true", help="Read at most three pairs of thumbnails in memory")
    args = parser.parse_args()
    base = args.db.expanduser().resolve()
    project = Path(__file__).resolve().parents[2]
    if base == project or project in base.parents or base in project.parents:
        parser.error("Choose a private directory outside the project")
    base.mkdir(exist_ok=True, parents=True, mode=0o700)
    ledger = Ledger(base)
    try:
        report = run(ledger, args.city or PLACES, Fetch(), int(time.time()), 3 if args.compare_thumbnails else 0)
    finally:
        ledger.close()
    print(json.dumps(report, separators=(",", ":")))
    return int(any(v["status"] not in ("observed", "fresh") for v in report["places"].values()))


if __name__ == "__main__":
    sys.exit(main())
