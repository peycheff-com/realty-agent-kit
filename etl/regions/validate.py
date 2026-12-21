"""Independent streaming calculation. Python CSV and rational interpolation, no SQL."""
from collections import defaultdict, Counter
import csv
from fractions import Fraction
import gzip
from pathlib import Path
import statistics

from sales import MIN_REPORT


SALE_SEGMENTS = {"GB": {"flat", "terraced", "semi", "detached"}, "FR": {"flat"}}


def published_rows(rows):
    """Check semantics independently of the SQL and the field types in Parquet."""
    seen = set()
    for row in rows:
        country = row["country"]
        key = (country, row["code"], row["segment"], row["period"])
        if key in seen:
            raise ValueError(f"Duplicate series {key}")
        seen.add(key)
        if country == "IT":
            if (row["kind"] != "quotation_midpoint" or row["currency"] != "EUR"
                    or row["unit"] != "gross_m2" or row["segment"] not in {"normal", "excellent"}
                    or row["period"] != "2025-H2" or not 0 < (row["midpoint"] or 0) < float("inf")
                    or any(row[k] is not None for k in ("observations", "median", "p25", "p75", "median_area"))):
                raise ValueError(f"Invalid quotation {key}")
            continue
        if (row["kind"] != "registered_sales" or row["midpoint"] is not None
                or row["segment"] not in SALE_SEGMENTS.get(country, ())
                or row["period"] not in {"2025", "2025-H1", "2026-H1"}
                or (row["observations"] or 0) < MIN_REPORT
                or not all(row[k] is not None for k in ("p25", "median", "p75"))
                or not 0 < row["p25"] <= row["median"] <= row["p75"]):
            raise ValueError(f"Invalid sale cohort {key}")
        if country == "GB":
            valid = row["currency"] == "GBP" and row["unit"] == "property" and row["median_area"] is None
        else:
            valid = row["currency"] == "EUR" and row["unit"] == "m2" and (row["median_area"] or 0) > 0
        if not valid:
            raise ValueError(f"Unit mismatch {key}")


def french(folder: Path, excluded):
    for year in (25,26):
        source=folder / f"fr{year}.csv.gz"
        with gzip.open(source, "rt", encoding="utf-8-sig", newline="") as stream:
            seen=Counter(r[0] for r in csv.reader(stream, strict=True))
        with gzip.open(source, "rt", encoding="utf-8-sig", newline="") as stream:
            reader=csv.reader(stream, strict=True)
            head=next(reader)
            if (len(head),head[10],head[28],head[30],head[31]) != (40,"code_commune","nombre_lots","type_local","surface_reelle_bati"):
                raise ValueError("Unexpected DVF schema")
            for r in reader:
                if len(r)!=len(head):
                    raise ValueError("Malformed DVF row")
                if seen[r[0]]!=1 or r[3]!="Vente" or r[30]!="Appartement" or r[28]!="1":
                    continue
                if not r[10] or not r[11] or r[10] in excluded:
                    continue
                value, area=Fraction(r[4] or "0"), int(r[31] or 0)
                if value>0 and area>0:
                    yield r[10], "flat", r[1], value/area, area


def british(folder: Path):
    mapping={"F":"flat","S":"semi","T":"terraced","D":"detached"}
    for year in (25,26):
        with (folder / f"gb{year}.csv").open(encoding="utf-8-sig", newline="") as stream:
            for r in csv.reader(stream, strict=True):
                if len(r)!=16:
                    raise ValueError("Unexpected PPD schema")
                if r[5]!="N" or r[14]!="A" or r[4] not in mapping or not r[12] or int(r[1])<=0:
                    continue
                words="".join(c if c.isascii() and c.isalnum() else " " for c in r[12].lower())
                yield "-".join(words.split()), mapping[r[4]], r[2], int(r[1]), None


def quartile(data, k):
    pos, remainder=divmod(k*(len(data)-1),4)
    total=data[pos]*(4-remainder)
    if remainder:
        total+=data[pos+1]*remainder
    return int((total+2)//4)


def reconcile(rows, records):
    buckets=defaultdict(list)
    days=defaultdict(Counter)
    for code, segment, date, value, area in records:
        windows=["2025"] if date.startswith("2025") else []
        if int(date[5:7])<=6:
            windows.append(date[:4]+"-H1")
        for period in windows:
            key=code,segment,period
            buckets[key].append((value,area))
            days[key][date[:10]]+=1
    published={(r["code"],r["segment"],r["period"]):r for r in rows}
    keys={k for k,v in buckets.items() if len(v)>=MIN_REPORT and 2*max(days[k].values())<len(v)}
    if set(published)!=keys or len(keys)!=len(rows):
        raise ValueError("Geography, publication floor or period mismatch")
    errors=[]
    for key in sorted(keys):
        data=sorted(buckets[key])
        prices=[a[0] for a in data]
        area=statistics.median(v for _,v in data) if data[0][1] else None
        check=[len(data),*(quartile(prices,q) for q in (1,2,3)),area]
        actual=[published[key][col] for col in ("observations","p25","median","p75","median_area")]
        if actual!=check:
            errors.append((key,actual,check))
    if errors:
        raise ValueError(f"{len(errors)} mismatched groups. Examples {errors[:4]}")
    return len(keys)


def verify_milan(rows, folder):
    expected={}
    with (folder/"it.csv").open(encoding="utf-8-sig",newline="") as stream:
        lines=csv.reader(stream, delimiter=";")
        next(lines)
        for r in lines:
            if r[:2]!=["2025","2 semestre"] or r[14]!="Abitazioni civili" or r[15] not in ("NORMALE","OTTIMO"):
                continue
            if r[19]!="L" or r[8]!="F205":
                raise ValueError("Different OMI area basis")
            key=(r[11],"normal" if r[15]=="NORMALE" else "excellent")
            if key in expected:
                raise ValueError("Duplicate OMI zone and condition")
            expected[key]=(int(r[17])+int(r[18]))/2
    if len(expected)!=len(rows) or expected!={(r["code"],r["segment"]):r["midpoint"] for r in rows}:
        raise ValueError("Mismatched zone examples")
    return len(expected)
