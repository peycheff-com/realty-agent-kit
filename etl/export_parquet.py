#!/usr/bin/env python3
"""
Export datasets/global-deed-benchmarks.csv to ZSTD-compressed Parquet via DuckDB
and verify row count, file size, SHA-256, and schema by reading it back.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "datasets" / "global-deed-benchmarks.csv"
PARQUET_PATH = ROOT / "datasets" / "global-deed-benchmarks.parquet"


def export_parquet() -> dict:
    if not CSV_PATH.exists():
        raise FileNotFoundError(f"Missing input CSV: {CSV_PATH}")

    con = duckdb.connect(":memory:")
    csv_sql = str(CSV_PATH).replace("'", "''")
    parquet_sql = str(PARQUET_PATH).replace("'", "''")

    con.execute(
        f"""
        COPY (
            SELECT
                CAST(record_type AS VARCHAR) AS record_type,
                CAST(iso2 AS VARCHAR) AS iso2,
                CAST(eurostat_geo AS VARCHAR) AS eurostat_geo,
                CAST(market_name AS VARCHAR) AS market_name,
                CAST(corridor_id AS VARCHAR) AS corridor_id,
                CAST(corridor AS VARCHAR) AS corridor,
                CAST(currency AS VARCHAR) AS currency,
                TRY_CAST(NULLIF(CAST(deed_p25_eur_sqm AS VARCHAR), '') AS DOUBLE) AS deed_p25_eur_sqm,
                TRY_CAST(NULLIF(CAST(deed_median_eur_sqm AS VARCHAR), '') AS DOUBLE) AS deed_median_eur_sqm,
                TRY_CAST(NULLIF(CAST(deed_p75_eur_sqm AS VARCHAR), '') AS DOUBLE) AS deed_p75_eur_sqm,
                TRY_CAST(NULLIF(CAST(portal_typical_markup_pct AS VARCHAR), '') AS DOUBLE) AS portal_typical_markup_pct,
                TRY_CAST(NULLIF(CAST(gross_yield_pct AS VARCHAR), '') AS DOUBLE) AS gross_yield_pct,
                TRY_CAST(NULLIF(CAST(transfer_tax_pct AS VARCHAR), '') AS DOUBLE) AS transfer_tax_pct,
                TRY_CAST(NULLIF(CAST(notary_registry_pct AS VARCHAR), '') AS DOUBLE) AS notary_registry_pct,
                TRY_CAST(NULLIF(CAST(legal_tech_eur AS VARCHAR), '') AS DOUBLE) AS legal_tech_eur,
                TRY_CAST(NULLIF(CAST(buyer_broker_typical_pct AS VARCHAR), '') AS DOUBLE) AS buyer_broker_typical_pct,
                CAST(eurostat_latest_period AS VARCHAR) AS eurostat_latest_period,
                TRY_CAST(NULLIF(CAST(eurostat_index_2015 AS VARCHAR), '') AS DOUBLE) AS eurostat_index_2015,
                TRY_CAST(NULLIF(CAST(eurostat_yoy_pct AS VARCHAR), '') AS DOUBLE) AS eurostat_yoy_pct,
                CAST(national_metric_label AS VARCHAR) AS national_metric_label,
                CAST(national_metric_value AS VARCHAR) AS national_metric_value,
                CAST(confidence_tier AS VARCHAR) AS confidence_tier,
                CAST(primary_source_url AS VARCHAR) AS primary_source_url,
                CAST(authority AS VARCHAR) AS authority,
                reference_kind, CAST(reference_eur_sqm AS DOUBLE) AS reference_eur_sqm,
                reference_method, reference_scope, CAST(sample_size AS INTEGER) AS sample_size,
                CAST(individual_title_verified AS BOOLEAN) AS individual_title_verified,
                transfer_payer, fee_source_url, series_period
            FROM read_csv('{csv_sql}', header=true, all_varchar=true)
        ) TO '{parquet_sql}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )

    row_count = con.execute(
        f"SELECT COUNT(*) FROM read_parquet('{parquet_sql}')"
    ).fetchone()[0]
    schema_rows = con.execute(
        f"DESCRIBE SELECT * FROM read_parquet('{parquet_sql}')"
    ).fetchall()
    schema = [{"column": r[0], "type": r[1]} for r in schema_rows]
    con.close()

    parquet_bytes = PARQUET_PATH.read_bytes()
    sha256 = hashlib.sha256(parquet_bytes).hexdigest()

    return {
        "parquetPath": str(PARQUET_PATH),
        "rowCount": row_count,
        "sizeBytes": len(parquet_bytes),
        "compression": "ZSTD",
        "sha256": sha256,
        "columnCount": len(schema),
        "schema": schema,
    }


if __name__ == "__main__":
    summary = export_parquet()
    print(json.dumps(summary, indent=2))
