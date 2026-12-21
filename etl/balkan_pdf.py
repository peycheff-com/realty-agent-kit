#!/usr/bin/env python3
"""Deterministic parsers for live GURS ETN and RGZ public transaction reports.

Supports:
  - gurs: live PDF annual report (Preglednica 9, secondary market apartments by TAO)
  - rgz: live PDF quarterly report (Tabela 10 cities & Tabela 11 Belgrade areas)
  - gurs-csv: offline unzipped GURS JGP ETN package (posli.csv + delistavb.csv)
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import statistics
import sys
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_GURS_URL = (
    "https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/"
    "Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/"
    "Letno_porocilo_za_leto_2025.pdf"
)
DEFAULT_RGZ_URL = (
    "https://www.rgz.gov.rs/content/docs/000/000/007/"
    "%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20"
    "%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf"
)
UA = "realty-agent-kit/2.2 (+https://github.com/peycheff-com/realty-agent-kit)"


def _parse_eu_int(raw: str) -> int | None:
    cleaned = raw.strip().replace(".", "").replace(",", "").replace(" ", "")
    if not cleaned or cleaned in ("--", "-", "—"):
        return None
    try:
        return int(cleaned)
    except ValueError:
        return None


def _parse_eu_float(raw: str) -> float | None:
    cleaned = raw.strip().replace(".", "").replace(",", ".").replace(" ", "")
    if not cleaned or cleaned in ("--", "-", "—"):
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def _download(url: str, timeout: int = 35) -> tuple[bytes, dict[str, Any]]:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read()
        meta = {
            "httpStatus": resp.status,
            "lastModified": resp.headers.get("Last-Modified"),
            "contentLengthBytes": len(body),
            "sha256": hashlib.sha256(body).hexdigest(),
        }
        return body, meta


def parse_gurs_text(pages_text: list[str]) -> tuple[str | None, list[dict[str, Any]]]:
    """Parse Preglednica 9 from extracted PDF page text."""
    period: str | None = None
    regions: list[dict[str, Any]] = []
    target_text = ""
    for txt in pages_text:
        if "Preglednica 9" in txt and "Analitično območje" in txt:
            target_text = txt
            break
    if not target_text:
        return period, regions

    pm = re.search(r"leto\s+(\d{4})", target_text, re.IGNORECASE)
    if pm:
        period = pm.group(1)

    num_tok = r"(?:\d{1,3}(?:\.\d{3})+|\d+|--)"
    row_re = re.compile(
        rf"^([A-ZČŠŽĆĐ][A-ZČŠŽĆĐa-zčšžćđ\s,\-]+?)\s+({num_tok})\s+({num_tok})\s+({num_tok})\s+({num_tok})\s*$"
    )
    for line in target_text.splitlines():
        line = line.strip()
        if not line or line.startswith(("Analitično", "Preglednica", "Opombe", "območjih", "-")):
            continue
        m = row_re.match(line)
        if not m:
            continue
        name = re.sub(r"\s+", " ", m.group(1)).strip()
        if name.upper() in ("STANOVANJA", "HIŠE"):
            continue
        apt_n = _parse_eu_int(m.group(2))
        apt_med = _parse_eu_int(m.group(3))
        house_n = _parse_eu_int(m.group(4))
        house_med = _parse_eu_int(m.group(5))
        if apt_n is None and house_n is None:
            continue
        regions.append(
            {
                "region": name,
                "apartmentSample": apt_n,
                "apartmentMedianEurSqm": apt_med,
                "houseSample": house_n,
                "houseMedianEur": house_med,
            }
        )
    return period, regions


def fetch_gurs(url: str = DEFAULT_GURS_URL) -> dict[str, Any]:
    from pypdf import PdfReader

    try:
        body, meta = _download(url)
        reader = PdfReader(io.BytesIO(body))
        pages = [page.extract_text() or "" for page in reader.pages]
        period, regions = parse_gurs_text(pages)
        corridor_map = {
            "LJUBLJANA": "si-ljubljana",
            "OBALA": "si-koper",
            "MARIBOR": "si-maribor",
        }
        corridors: list[dict[str, Any]] = []
        for row in regions:
            cid = corridor_map.get(row["region"].upper())
            if cid and row["apartmentMedianEurSqm"]:
                corridors.append(
                    {
                        "corridorId": cid,
                        "region": row["region"],
                        "medianEurSqm": row["apartmentMedianEurSqm"],
                        "sampleSize": row["apartmentSample"],
                        "period": period,
                    }
                )
        return {
            "country": "SI",
            "name": "GURS ETN Annual Market Report (Preglednica 9)",
            "url": url,
            "reachable": len(corridors) == 3,
            "period": period,
            "regionCount": len(regions),
            "regions": regions,
            "corridors": corridors,
            "confidenceTier": "resale",
            **meta,
        }
    except Exception as exc:
        return {
            "country": "SI",
            "name": "GURS ETN Annual Market Report (Preglednica 9)",
            "url": url,
            "reachable": False,
            "httpStatus": None,
            "period": None,
            "regionCount": 0,
            "regions": [],
            "corridors": [],
            "confidenceTier": "resale",
            "error": str(exc),
        }


def _parse_rgz_table(text: str) -> list[dict[str, Any]]:
    # Flatten wrapped multi-line city names such as "СРЕМСКА\nМИТРОВИЦА ..." or "НОВИ\nБЕОГРАД ..."
    normalized_lines: list[str] = []
    pending = ""
    num_start_re = re.compile(r"\d{1,3}(?:\.\d{3})*\s+\d{1,3}(?:\.\d{3})*\s+-?\d+,\d+")
    for raw in text.splitlines():
        line = re.sub(r"\s+", " ", raw).strip()
        if not line:
            continue
        if re.match(r"^[А-ЯЂЈЉЊЋЏA-Z*\s]+$", line) and not num_start_re.search(line):
            # Likely wrapped uppercase label unless it is a header word.
            if line in ("УКУПНО", "ГРАД", "ПОСТОЈЕЋИ", "НОВОИЗГРАЂЕНИ", "СТАНОВИ", "СТАРОГРАДЊА", "НОВОГРАДЊА"):
                pending = ""
            elif len(line) <= 24:
                pending = f"{pending} {line}".strip()
            continue
        if pending:
            line = f"{pending} {line}".strip()
            pending = ""
        normalized_lines.append(line)

    num_int = r"\d{1,3}(?:\.\d{3})*|\d+"
    num_pct = r"-?\d+,\d+"
    row_re = re.compile(
        rf"^([А-ЯЂЈЉЊЋЏA-Z][А-ЯЂЈЉЊЋЏA-Z\s\*]+?)\s+"
        rf"({num_int})\s+({num_int})\s+({num_pct})\s+({num_int})\s+"
        rf"({num_int})\s+({num_int})\s+({num_pct})\s+({num_int})\s+"
        rf"({num_int})\s+({num_int})\s+({num_pct})\s+({num_int})$"
    )
    rows: list[dict[str, Any]] = []
    for line in normalized_lines:
        m = row_re.match(line)
        if not m:
            continue
        label = re.sub(r"\s+", " ", m.group(1)).replace("*", "").strip()
        rows.append(
            {
                "name": label,
                "total": {
                    "medianEurSqm": _parse_eu_int(m.group(2)),
                    "meanEurSqm": _parse_eu_int(m.group(3)),
                    "yoyPct": _parse_eu_float(m.group(4)),
                    "sampleSize": _parse_eu_int(m.group(5)),
                },
                "resale": {
                    "medianEurSqm": _parse_eu_int(m.group(6)),
                    "meanEurSqm": _parse_eu_int(m.group(7)),
                    "yoyPct": _parse_eu_float(m.group(8)),
                    "sampleSize": _parse_eu_int(m.group(9)),
                },
                "newBuild": {
                    "medianEurSqm": _parse_eu_int(m.group(10)),
                    "meanEurSqm": _parse_eu_int(m.group(11)),
                    "yoyPct": _parse_eu_float(m.group(12)),
                    "sampleSize": _parse_eu_int(m.group(13)),
                },
            }
        )
    return rows


def parse_rgz_text(pages_text: list[str]) -> tuple[str | None, list[dict[str, Any]], list[dict[str, Any]]]:
    period: str | None = None
    cities: list[dict[str, Any]] = []
    districts: list[dict[str, Any]] = []
    for txt in pages_text:
        if period is None:
            pm = re.search(r"\((I{1,3}|IV)-(\d{4})/(?:I{1,3}|IV)-\d{4}\)", txt)
            if pm:
                q_map = {"I": "Q1", "II": "Q2", "III": "Q3", "IV": "Q4"}
                period = f"{pm.group(2)}-{q_map[pm.group(1)]}"
        if "Табела 10" in txt and "Статистика цена станова у градовима" in txt:
            cities = _parse_rgz_table(txt)
        elif "Табела 11" in txt and "катастарским општинама" in txt:
            districts = _parse_rgz_table(txt)
    return period, cities, districts


def fetch_rgz(url: str = DEFAULT_RGZ_URL) -> dict[str, Any]:
    from pypdf import PdfReader

    try:
        body, meta = _download(url)
        reader = PdfReader(io.BytesIO(body))
        pages = [page.extract_text() or "" for page in reader.pages]
        period, cities, districts = parse_rgz_text(pages)
        corridor_map = {
            "БЕОГРАД": "rs-belgrade",
            "НОВИ САД": "rs-novisad",
            "НИШ": "rs-nis",
        }
        corridors: list[dict[str, Any]] = []
        for row in cities:
            cid = corridor_map.get(row["name"].upper())
            resale = row["resale"]
            if cid and resale["medianEurSqm"]:
                corridors.append(
                    {
                        "corridorId": cid,
                        "city": row["name"],
                        "medianEurSqm": resale["medianEurSqm"],
                        "meanEurSqm": resale["meanEurSqm"],
                        "yoyPct": resale["yoyPct"],
                        "sampleSize": resale["sampleSize"],
                        "period": period,
                    }
                )
        return {
            "country": "RS",
            "name": "RGZ Quarterly Real Estate Market Report (Tabela 10 & 11)",
            "url": url,
            "reachable": len(corridors) == 3,
            "period": period,
            "cityCount": len(cities),
            "cities": cities,
            "belgradeDistrictCount": len(districts),
            "belgradeDistricts": districts,
            "corridors": corridors,
            "confidenceTier": "resale",
            **meta,
        }
    except Exception as exc:
        return {
            "country": "RS",
            "name": "RGZ Quarterly Real Estate Market Report (Tabela 10 & 11)",
            "url": url,
            "reachable": False,
            "httpStatus": None,
            "period": None,
            "cityCount": 0,
            "cities": [],
            "belgradeDistrictCount": 0,
            "belgradeDistricts": [],
            "corridors": [],
            "confidenceTier": "resale",
            "error": str(exc),
        }


def _quantile(sorted_vals: list[float], q: float) -> float:
    pos = (len(sorted_vals) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    frac = pos - lo
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * frac


def parse_gurs_jgp_dir(directory: Path) -> dict[str, Any]:
    """Compute exact non-parametric p25/median/p75 from unzipped GURS JGP ETN CSVs."""
    posli_path = next(iter(sorted(directory.glob("*POSLI*.csv")) or sorted(directory.glob("*posli*.csv"))), None)
    deli_path = next(
        iter(sorted(directory.glob("*DELISTAVB*.csv")) or sorted(directory.glob("*delistavb*.csv"))), None
    )
    if not posli_path or not deli_path:
        raise FileNotFoundError(f"Expected posli.csv and delistavb.csv in {directory}")

    prices_by_id: dict[str, float] = {}
    with posli_path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh, delimiter=";")
        for row in reader:
            pid = (row.get("ID_POSLA") or "").strip()
            kind = (row.get("TRZNOST_POSLA") or "1").strip()
            raw_price = (row.get("POGODBENA_CENA_ODSKODNINA") or "").replace(",", ".").strip()
            if not pid or kind != "1" or not raw_price:
                continue
            try:
                price = float(raw_price)
            except ValueError:
                continue
            if 15000 <= price <= 10_000_000:
                prices_by_id[pid] = price

    buckets: dict[str, list[float]] = {"si-ljubljana": [], "si-koper": [], "si-maribor": []}
    with deli_path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh, delimiter=";")
        for row in reader:
            pid = (row.get("ID_POSLA") or "").strip()
            if pid not in prices_by_id:
                continue
            usage = (row.get("VRSTA_DELA_STAVBE") or "").strip()
            if usage != "2":  # residential apartment
                continue
            raw_area = (row.get("UPORABNA_POVRSINA") or row.get("PRODANA_POVRSINA") or "").replace(",", ".").strip()
            if not raw_area:
                continue
            try:
                area = float(raw_area)
            except ValueError:
                continue
            if not (14 <= area <= 500):
                continue
            muni = (row.get("OBCINA") or "").strip().upper()
            rate = prices_by_id[pid] / area
            if not (400 <= rate <= 20000):
                continue
            if muni == "LJUBLJANA":
                buckets["si-ljubljana"].append(rate)
            elif muni == "MARIBOR":
                buckets["si-maribor"].append(rate)
            elif muni in ("KOPER", "IZOLA", "PIRAN", "ANKARAN"):
                buckets["si-koper"].append(rate)

    out: list[dict[str, Any]] = []
    for cid, vals in buckets.items():
        if not vals:
            continue
        vals.sort()
        out.append(
            {
                "corridorId": cid,
                "sampleSize": len(vals),
                "p25EurSqm": round(_quantile(vals, 0.25)),
                "medianEurSqm": round(statistics.median(vals)),
                "p75EurSqm": round(_quantile(vals, 0.75)),
            }
        )
    return {"source": str(directory), "corridors": out}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_gurs = sub.add_parser("gurs")
    p_gurs.add_argument("--url", default=DEFAULT_GURS_URL)

    p_rgz = sub.add_parser("rgz")
    p_rgz.add_argument("--url", default=DEFAULT_RGZ_URL)

    p_all = sub.add_parser("all")
    p_all.add_argument("--gurs-url", default=DEFAULT_GURS_URL)
    p_all.add_argument("--rgz-url", default=DEFAULT_RGZ_URL)

    p_csv = sub.add_parser("gurs-csv")
    p_csv.add_argument("--dir", required=True)

    args = parser.parse_args()
    if args.cmd == "gurs":
        result = fetch_gurs(args.url)
    elif args.cmd == "rgz":
        result = fetch_rgz(args.url)
    elif args.cmd == "all":
        result = {"gursEtn": fetch_gurs(args.gurs_url), "rgzReport": fetch_rgz(args.rgz_url)}
    else:
        result = parse_gurs_jgp_dir(Path(args.dir))
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
