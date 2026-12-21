"""Build the aggregate regional table and its provenance in a private scratch area."""
import argparse
import json
from pathlib import Path
import tempfile

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

import milan
import sales
import sources
import validate

COLUMNS = pa.schema([
    ("country",pa.string()), ("code",pa.string()), ("place",pa.string()),
    ("segment",pa.string()), ("period",pa.string()), ("kind",pa.string()),
    ("currency",pa.string()), ("unit",pa.string()), ("observations",pa.int32()),
    ("p25",pa.int64()), ("median",pa.int64()), ("p75",pa.int64()),
    ("median_area",pa.float64()), ("midpoint",pa.float64()), ("source",pa.string()),
])


def extract(folder, db):
    metadata = {"schema":1, "sources":sources.inspect(folder), "publication_minimum":sales.MIN_REPORT,
        "publications":[sources.DVF,sources.HMLR,sources.OMI,sources.AREAS],
        "periods":"Annual base and first half comparisons. The more recent half is provisional. OMI uses the second half of the base year.",
        "attribution":[
            "DGFiP DVF and Etalab, Licence Ouverte 2.0. Aggregates only. Excludes Bas-Rhin, Haut-Rhin, Moselle and Mayotte.",
            "Contains HM Land Registry data © Crown copyright and database right 2026. This data is licensed under the Open Government Licence v3.0.",
            "Agenzia delle Entrate, Osservatorio del Mercato Immobiliare via Comune di Milano. Derived midpoints of quotation intervals.",
        ]}
    coverage, data = {}, []
    for key,load in (("GB",sales.england_wales),("FR",sales.france)):
        meta = load(db,folder)
        rows = sales.groups(db,key,meta)
        records = validate.british(folder) if key=="GB" else validate.french(folder, meta["conflicting_codes"])
        meta["reconciled"] = validate.reconcile(rows, records)
        print(key,meta["reconciled"],"cohorts reconciled",flush=True)
        coverage[key] = meta
        data.extend(rows)
    coverage["IT"], rows = milan.areas(folder)
    coverage["IT"]["reconciled"] = validate.verify_milan(rows,folder)
    print("IT",len(rows),"midpoints reconciled",flush=True)
    data.extend(rows)
    table = pa.Table.from_pylist(data,schema=COLUMNS)
    validate.published_rows(table.to_pylist())
    metadata["coverage"] = coverage
    metadata["cohort_rule"] = "At least 30 sales with strictly less than half on any single day."
    return table,metadata


def publish(table, metadata, destination):
    destination.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as folder:
        parquet = Path(folder)/"regional-prices.parquet"
        report = Path(folder)/"regional-prices.json"
        pq.write_table(table, parquet, compression="zstd",compression_level=12)
        restored = pq.read_table(parquet)
        if not table.equals(restored):
            raise ValueError("Export changed one or more figures")
        metadata.update({"rows":table.num_rows, "sha256":sources.fingerprint(parquet)})
        report.write_text(json.dumps(metadata,ensure_ascii=False,indent=2,sort_keys=True)+"\n")
        parquet.replace(destination/parquet.name)
        report.replace(destination/report.name)
        print("Export verified",table.num_rows,metadata["sha256"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs",type=Path,required=True,help="A private folder outside any checkout")
    parser.add_argument("--fetch",action="store_true",help="Fetch the six source files into a new private folder")
    parser.add_argument("--publish",type=Path,required=True,help="Destination for verified aggregates")
    args = parser.parse_args()
    folder = args.inputs.resolve()
    target = args.publish.resolve()
    if target==folder or target in folder.parents or folder in target.parents:
        parser.error("Keep source files separate from the published aggregates")
    if args.fetch:
        sources.fetch(folder)
    with tempfile.TemporaryDirectory(dir=folder) as temp, duckdb.connect(
            config={"threads":3,"memory_limit":"2304MB","temp_directory":temp}) as db:
        data, manifest = extract(folder,db)
    publish(data,manifest,target)


if __name__=="__main__":
    main()
