"""Cohorts with one value per transfer and a minimum publication count."""
from pathlib import Path
from typing import Any

MIN_REPORT = 30
DEFINITIONS = {
    "FR": "Single-row, single-lot apartment sales with built area and a positive consideration. Each sale contributes one price per square metre.",
    "GB": "Standard category A resales in England and Wales, by district and property type. Price is for the entire property.",
}


def stats(db, sql):
    cur = db.execute(sql)
    return dict(zip([x[0] for x in cur.description], cur.fetchone(), strict=True))


def france(db, folder: Path) -> dict[str, Any]:
    files = [str(folder / f"fr{i}.csv.gz") for i in (25, 26)]
    # Quoted commas first appear far beyond DuckDB's default sampling window.
    db.execute("""
        CREATE TEMP TABLE dvf AS
        SELECT right(filename, 11) AS edition, id_mutation AS transfer,
               date_mutation::DATE AS sale_day, nature_mutation AS kind,
               code_commune AS code, nom_commune AS place,
               valeur_fonciere::DECIMAL(18,2) AS consideration,
               type_local AS asset, nombre_lots::INTEGER AS lots,
               surface_reelle_bati::INTEGER AS area
        FROM read_csv(?, header=true, delim=',', all_varchar=true,
                      quote='"', escape='"', filename=true, strict_mode=true)
    """, [files])
    profile = stats(db, """
        SELECT count(*) AS records, count(DISTINCT (edition,transfer)) AS transfers,
               count(*) FILTER(WHERE transfer IS NULL OR sale_day IS NULL
                 OR year(sale_day) != 2000 + substr(edition,3,2)::INTEGER) AS invalid_keys,
               count(*) FILTER(WHERE area IS NULL) AS missing_area,
               count(*) FILTER(WHERE consideration IS NULL) AS missing_price,
               count(*) FILTER(WHERE asset='Appartement' AND kind='Vente') AS apartment_rows,
               min(sale_day)::VARCHAR AS first_observation, max(sale_day)::VARCHAR AS last_observation
        FROM dvf
    """)
    # Group before any type, date or price filters. A house, parking space,
    # second unit or vacant parcel can share the same recorded consideration.
    db.execute("""
        CREATE TEMP TABLE sales AS
        WITH single AS (
            SELECT * FROM dvf QUALIFY count(*) OVER (PARTITION BY edition,transfer)=1
        )
        SELECT sale_day, code, place, 'flat' AS segment,
               (consideration * 100)::HUGEINT AS cents, (area::HUGEINT * 100) AS divisor, area
        FROM single
        WHERE kind='Vente' AND asset='Appartement' AND lots=1
          AND code IS NOT NULL AND place IS NOT NULL AND area>0 AND consideration>0
    """)
    db.execute("DROP TABLE dvf")
    return profile


def england_wales(db, folder: Path) -> dict[str, Any]:
    files = [str(folder / f"gb{i}.csv") for i in (25, 26)]
    # Do not keep addresses or postcodes. Reject non-standard file layouts.
    columns = ",".join(f"'f{i}':'VARCHAR'" for i in range(16))
    db.execute(f"""
        CREATE TEMP TABLE ppd AS
        SELECT f0 AS transfer, f1::BIGINT AS consideration, f2::TIMESTAMP::DATE AS sale_day,
               f4 AS type_code, f5 AS new_build, f12 AS district, f13 AS county,
               f14 AS category, f15 AS action, right(filename,8) AS edition
        FROM read_csv(?, header=false, delim=',', quote='"', escape='"',
                      filename=true, auto_detect=false, columns={{{columns}}}, strict_mode=true)
    """, [files])
    profile = stats(db, """
        SELECT count(*) AS records, count(DISTINCT transfer) AS transfers,
            count(*) FILTER(WHERE transfer IS NULL OR sale_day IS NULL OR action IS DISTINCT FROM 'A'
              OR year(sale_day) != 2000 + substr(edition,3,2)::INTEGER) AS invalid_keys,
            count(*) FILTER(WHERE district IS NULL) AS missing_place,
            count(*) FILTER(WHERE consideration IS NULL) AS missing_price,
            count(*) FILTER(WHERE category='B') AS additional_sales,
            count(*) FILTER(WHERE new_build='Y') AS new_builds,
            min(sale_day)::VARCHAR AS first_observation, max(sale_day)::VARCHAR AS last_observation
        FROM ppd
    """)
    if profile["records"] != profile["transfers"]:
        raise ValueError("A PPD transfer appears more than once")
    if db.execute("SELECT district FROM ppd GROUP BY district HAVING count(DISTINCT county)>1").fetchone():
        raise ValueError("Ambiguous PPD district")
    db.execute("""
        CREATE TEMP TABLE sales AS
        SELECT sale_day, lower(trim(regexp_replace(district,'[^A-Z0-9]+','-','g'),'-')) AS code,
               district AS place, CASE type_code WHEN 'D' THEN 'detached' WHEN 'S' THEN 'semi'
                   WHEN 'T' THEN 'terraced' WHEN 'F' THEN 'flat' END AS segment,
               consideration::HUGEINT AS cents, 1::HUGEINT AS divisor, NULL::INTEGER AS area
        FROM ppd
        WHERE category='A' AND new_build='N' AND type_code IN ('F','S','D','T')
          AND district IS NOT NULL AND consideration>0
    """)
    db.execute("DROP TABLE ppd")
    return profile


def groups(db, country, profile):
    if profile["invalid_keys"]:
        raise ValueError("Missing or inconsistent record keys")
    db.execute("""CREATE TEMP TABLE ambiguous AS SELECT code FROM sales
                  GROUP BY code HAVING count(DISTINCT place)!=1 OR code=''""")
    profile["conflicting_codes"] = [c[0] for c in db.execute("SELECT code FROM ambiguous ORDER BY code").fetchall()]
    # Do not silently combine name changes that may reflect a changed boundary.
    if profile["conflicting_codes"] and (country != "FR" or
            not set(profile["conflicting_codes"]) <= {"44162","69096","45284","62447"}):
        raise ValueError("New region code collision. Review the administrative geography.")
    profile["quarantined"] = db.execute("SELECT count(*) FROM sales JOIN ambiguous USING(code)").fetchone()[0]
    db.execute("DELETE FROM sales WHERE code IN (SELECT code FROM ambiguous)")
    db.execute("DROP TABLE ambiguous")
    profile["eligible"] = db.execute("SELECT count(*) FROM sales").fetchone()[0]
    # One annual base and two like-for-like windows. Never treat missing
    # periods as zero or infer that lower provisional counts mean a decline.
    # Do the interpolation as a ratio of integers, with a single half-up
    # rounding at publication. In Grimaud the first quartile is exactly
    # 3,312.50. Quantizing the individual ratios first changes the result.
    db.execute("""
        CREATE OR REPLACE TEMP MACRO blend(a,b,w) AS
          ((4-w)*a.n*b.d + w*b.n*a.d + 2*a.d*b.d) // (4*a.d*b.d);
        CREATE OR REPLACE TEMP MACRO quarter(v,k) AS
          blend(v[1+(k*(len(v)-1))//4],v[2+(k*(len(v)-1))//4],(k*(len(v)-1))%4);
    """)
    query = """
        WITH periods AS (
            SELECT *, '2025' AS period FROM sales WHERE year(sale_day)=2025
            UNION ALL
            SELECT *, year(sale_day)::VARCHAR||'-H1' AS period FROM sales WHERE month(sale_day)<=6
        ), frequencies AS (
            SELECT *, count(*) over (partition by code,segment,period,sale_day) AS day_count
            FROM periods
        ), ranked AS (
            SELECT ? AS country, code, place, segment, period, count(*)::INTEGER AS observations,
                max(day_count)::INTEGER AS peak,
                list(struct_pack(n:=cents,d:=divisor) ORDER BY cents/divisor, cents, divisor) AS v,
                median(area)::DOUBLE AS median_area
            FROM frequencies GROUP BY code,place,segment,period HAVING count(*)>=?
        )
        SELECT country, code, place, segment, period, observations, peak,
            quarter(v,1)::BIGINT AS p25, quarter(v,2)::BIGINT AS median,
            quarter(v,3)::BIGINT AS p75, median_area
        FROM ranked ORDER BY code,segment,period
    """
    cur = db.execute(query, [country, MIN_REPORT])
    fields = [x[0] for x in cur.description]
    rows = [dict(zip(fields, r, strict=True)) for r in cur.fetchall()]
    db.execute("DROP TABLE sales")
    # A bulk disposal or a run of registrations may dominate a local
    # estimate. Exclude the group without asserting a common cause.
    profile["withheld_day_concentration"] = [
        {key:r[key] for key in ("code", "segment", "period", "observations", "peak")}
        for r in rows if 2*r["peak"] >= r["observations"]
    ]
    rows = [r for r in rows if 2*r.pop("peak") < r["observations"]]
    if len({(r["code"],r["segment"],r["period"]) for r in rows}) != len(rows):
        raise ValueError("Nonunique cohort")
    if {r["period"] for r in rows} != {"2025","2025-H1","2026-H1"}:
        raise ValueError("Missing a coverage period")
    for row in rows:
        if not (0 < row["p25"] <= row["median"] <= row["p75"] and row["observations"] >= MIN_REPORT):
            raise ValueError("Invalid distribution")
        if country == "GB":
            row["place"] = row["place"].title().replace(" And ", " and ").replace(" Of ", " of ")
        row.update(currency="EUR" if country == "FR" else "GBP", unit="m2" if country == "FR" else "property",
                   kind="registered_sales", source="DGFiP DVF" if country == "FR" else "HM Land Registry")
    profile["annual_published_observations"] = sum(r["observations"] for r in rows if r["period"] == "2025")
    profile["geographies"] = len({r["code"] for r in rows})
    profile["definition"] = DEFINITIONS[country]
    return rows
