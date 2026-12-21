"""Produce independent, attributed geometry files for small district diagrams.

A diagram omits tiny islands and uses projected, simplified coordinates. It
cannot determine which side of a boundary an address lies on. Keep the
separate geographic databases out of the public sale aggregates.
"""
from argparse import ArgumentParser
import base64
import gzip
from hashlib import sha256
import json
from pathlib import Path
import re
import unicodedata

import pyarrow.parquet as pq

from outline import simplify

DATA = Path(__file__).resolve().parents[2] / "datasets"
ONS = "https://geoportal.statistics.gov.uk/datasets/54b2a8f849f743aea669488cab415c8f_0/about"
INSEE = "https://www.insee.fr/fr/information/7929495"
ROOT = "https://www.data.gouv.fr/datasets/contours-administratifs"
CITY = "https://dati.comune.milano.it/dataset/ds3023-zone-e-perimetri-omi-2025-2"
PARTS = {
    "GB": ("gb.geojson", "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/Local_Authority_Districts_DEC_2025_Boundaries_UK_BGC/FeatureServer/0/query?where=LAD25CD%20LIKE%20%27E%25%27%20OR%20LAD25CD%20LIKE%20%27W%25%27&outFields=LAD25CD%2CLAD25NM%2CLAD25NMW&returnGeometry=true&outSR=4326&geometryPrecision=6&orderByFields=LAD25CD&f=geojson",
           "855c046fa45364565582bc27b7f7ca68b93502765451ac979a3423cdc4ad50b3", ONS,
           "Source: Office for National Statistics licensed under the Open Government Licence v.3.0. "
           "Contains OS data © Crown copyright and database right 2025.",
           "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"),
    "FR": ("fr.geojson.gz", "https://contours-administratifs-files.data.gouv.fr/2025/geojson/communes-100m.geojson.gz",
           "0eb1a722ce042a35dc64b0fd33526f58442917e20234525944c6d0daa40fd58c", ROOT,
           "Contours administratifs, Etalab, IGN Admin Express, © OpenStreetMap contributors (Saint-Martin). This adapted boundary database is available under ODbL 1.0.",
           "https://opendatacommons.org/licenses/odbl/1-0/"),
    "IT": ("it.geojson", "https://dati.comune.milano.it/dataset/02d8344e-9d79-4048-99bc-a5fbbd68e846/resource/ad93f018-fa80-4b6f-844f-e07936db1b94/download/zone_omi_2025_2.geojson",
           "656a1e1112ac08345bfa4c166ad27654c2721f9ee4ab2764658b0f153841edc5", CITY,
           "Comune di Milano. Zone e perimetri OMI 2025/2, CC BY. Projected and simplified.",
           "https://dati.comune.milano.it/dataset/ds3023-zone-e-perimetri-omi-2025-2"),
}

# Price Paid district names and the ONS names use different conventions.
# Reject every other unmatched name. Never join by approximate distance.
CROSSWALK = {
    "City of Westminster": "Westminster", "Wrekin": "Telford and Wrekin",
    "City of Kingston Upon Hull": "Kingston upon Hull, City of",
    "City of Derby": "Derby", "The Vale of Glamorgan": "Vale of Glamorgan",
    "City of Plymouth": "Plymouth", "Rhondda Cynon Taff": "Rhondda Cynon Taf",
    "Herefordshire": "Herefordshire, County of", "City of Peterborough": "Peterborough",
    "City of Nottingham": "Nottingham", "City of Bristol": "Bristol, City of",
}


def name_key(text):
    return re.sub("[^a-z]", "", unicodedata.normalize("NFD", text.lower().replace("&", "and")))


def lookup(region, code, place):
    if region == "GB":
        return name_key(CROSSWALK.get(place, place))
    if region == "FR" and code == "97127":
        if name_key(place) != "saintmartin":
            raise ValueError(f"Unexpected overseas name. See {INSEE}")
        return "97801"
    return code


def key_for(region, properties):
    if region == "GB":
        return name_key(properties["LAD25NM"])
    return properties["code" if region == "FR" else "Zona"]


def official(region, properties, place):
    if region == "GB":
        name = properties["LAD25NM"]
        if ", City of" in name:
            name = name.split(",")[0]
        if name == "Herefordshire, County of":
            name = "Herefordshire"
        return properties["LAD25CD"], name, (properties.get("LAD25NMW") or "").strip()
    if region == "FR":
        return properties["code"], properties["nom"], ""
    if properties["Comune_amm"] != "F205":
        raise ValueError("Unexpected city")
    return properties["LinkZona"], place.replace("`", "’").replace("Universita ", "Università "), ""


def index(folder, region):
    path, source, digest, page, attribution, license_url = PARTS[region]
    raw = (folder / path).read_bytes()
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f"Review changes to the boundary file at {source}")
    content = json.loads(gzip.decompress(raw) if path.endswith(".gz") else raw)
    features = {key_for(region, f["properties"]): f for f in content["features"]}
    if len(features) != len(content["features"]) or content.get("exceededTransferLimit"):
        raise ValueError("Ambiguous names or incomplete download")
    return features, dict(country=region, source=source, source_sha256=digest, publication=page,
                          license=license_url, attribution=attribution,
                          method="Simplified diagram in a square. North up. Not a parcel boundary.")


def make_collection(folder, region, names):
    features, metadata = index(folder, region)
    records, used = {}, set()
    for code, place in sorted(names.items()):
        raw = features[lookup(region, code, place)]
        id_, label, alternate = official(region, raw["properties"], place)
        if id_ in used or raw["geometry"] is None:
            raise ValueError(f"Conflicting geometry for {code}")
        used.add(id_)
        center, rings, loss = simplify(raw["geometry"])
        records[code] = dict(id=id_, name=label, alternate=alternate,
                             center=center, difference=round(loss, 5),
                             contours=[base64.b64encode(r).decode() for r in rings])
    return dict(**metadata, districts=records)


def build(folder):
    source = DATA / "regional-prices.parquet"
    if sha256(source.read_bytes()).hexdigest() != json.loads(source.with_suffix(".json").read_bytes())["sha256"]:
        raise ValueError("Update the price manifest first")
    names = {code: {} for code in PARTS}
    for r in pq.read_table(source, columns=["country", "code", "place"]).to_pylist():
        one = names[r["country"]]
        if one.setdefault(r["code"], r["place"]) != r["place"]:
            raise ValueError("Ambiguous price district")
    results = [make_collection(folder, key, areas) for key, areas in names.items()]
    output = DATA / "district-boundaries"
    output.mkdir(exist_ok=True)
    for result in results:
        values = list(result["districts"].values())
        print(result["country"], len(values), sum(len(x) for r in values for x in r["contours"]),
              "worst difference", max(r["difference"] for r in values))
        file = output / (result["country"].lower() + ".json")
        file.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("geometry", type=Path)
    build(parser.parse_args().geometry)
