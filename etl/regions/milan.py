"""Derived OMI illustrations. No manufactured transactions or rehosted source rows."""
import csv
from collections import Counter
from decimal import Decimal
import re


def records(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream, delimiter=";", strict=True))


def areas(folder):
    raw = records(folder / "it.csv")
    zones = records(folder / "zones.csv")
    names = {r["LinkZona"]: r for r in zones}
    if len(names) != len(zones):
        raise ValueError("Nonunique OMI boundary key")
    rows, seen, gaps = [], set(), Counter()
    latest = max((r["Anno"], r["Periodo"]) for r in raw)
    if latest != ("2025","2 semestre"):
        raise ValueError("Select the matching OMI geography for the new release")
    for r in raw:
        if (r["Anno"],r["Periodo"]) != latest or r["Cod_Tip"] != "20":
            continue
        if r["Stato"] not in ("NORMALE","OTTIMO"):
            gaps["unselected_condition"] += 1
            continue
        zone = names.get(r["LinkZona"])
        if not zone or any(r[k] != zone[k] for k in ("Fascia","Zona","Comune_amm")):
            raise ValueError("Unmatched OMI geography")
        if (r["Comune_amm"],r["Descr_Tipologia"],r["Sup_NL_compr"]) != ("F205","Abitazioni civili","L"):
            raise ValueError("Unexpected city, property type or measurement basis")
        key = (r["Zona"],r["Stato"])
        if key in seen:
            raise ValueError("Ambiguous quotation range")
        seen.add(key)
        lo, hi = (Decimal(r[k].replace(",",".")) for k in ("Compr_min","Compr_max"))
        if not 0 < lo < hi:
            raise ValueError("Nonpositive or inverted quotation range")
        label = zone["Zona_Descr"].strip("' ").title()
        label = re.sub(r"\s*-\s*", " / ", label)
        rows.append({
            "country":"IT", "code":r["Zona"], "place":label, "period":"2025-H2",
            "segment":"normal" if r["Stato"]=="NORMALE" else "excellent",
            "observations":None, "p25":None, "median":None, "p75":None, "median_area":None,
            "currency":"EUR", "unit":"gross_m2", "kind":"quotation_midpoint",
            "midpoint": float((hi+lo)/2),
            "source":"Agenzia delle Entrate OMI via Comune di Milano",
        })
    if not rows:
        raise ValueError("No matching quotations")
    coverage = Counter(r["segment"] for r in rows)
    return {
        "records":len(raw), "boundary_records":len(zones), "geographies":len({r["code"] for r in rows}),
        "reasons":dict(gaps), "matched":dict(coverage),
        "definition":"Midpoint of OMI purchase interval for civil dwellings by zone and condition. Gross area. No sale count or median.",
    }, sorted(rows, key=lambda x:(x["code"],x["segment"]))
