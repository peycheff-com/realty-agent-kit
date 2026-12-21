"""Estimate a reference walk between public OpenStreetMap features. No address input."""
import argparse
from hashlib import file_digest
import json
from math import asin, cos, radians, sin, sqrt
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

import osmium as osm

HERE = Path(__file__).parent
LOCATIONS = json.loads((HERE / "places.json").read_text())
TARGET = HERE.parent.parent / "datasets" / "access-bulgaria.json"
ENGINE = "http://127.0.0.1:39889"
LOCAL = build_opener(ProxyHandler({}))


def landmarks(source):
    wanted = {r[2] for v in LOCATIONS["origins"].values() for r in v}
    wanted.update(k for v in LOCATIONS["destinations"].values() for k in v)
    elements = osm.osm.NODE | osm.osm.WAY
    reader = osm.FileProcessor(source).with_locations().with_filter(osm.filter.EntityFilter(elements))
    reader = reader.with_filter(osm.filter.KeyFilter("place", "railway", "natural", "man_made"))
    places = {}
    for item in reader:
        key = item.type_str() + str(item.id)
        if key in wanted:
            pt = item.location if item.is_node() else item.nodes[0].location
            if not (27.33 < pt.lon < 28.1 and 42.37 < pt.lat < 43.30):
                raise ValueError(f"{key} outside the two study areas")
            places[key] = {"id": key, "name": item.tags["name"], "latLon": [pt.lat, pt.lon]}
    if wanted != set(places):
        raise ValueError(f"Missing landmarks {wanted - set(places)}")
    return places


def distance(a, b):
    lat1, lon1 = map(radians, a)
    lat2, lon2 = map(radians, b)
    h = sin((lat1-lat2)/2)**2 + cos(lat1)*cos(lat2)*sin((lon1-lon2)/2)**2
    return 12742000 * asin(sqrt(h))


def request(path):
    with LOCAL.open(ENGINE + path, timeout=7) as reply:
        return json.load(reply)


def route(a, b):
    points = [a["latLon"], b["latLon"]]
    params = [("point", ",".join(map(str, pt))) for pt in points]
    params += [("profile", "foot"), ("points_encoded", "false"), ("instructions", "false")]
    r = request("/route?" + urlencode(params))["paths"][0]
    line = distance(*points)
    pts = r["points"]["coordinates"]
    snap = [distance(pts[i][::-1], points[i]) for i in [0, -1]]
    if max(snap) > 85 or line - sum(snap) > r["distance"] or not 1 < r["time"]/60000 < 360:
        raise ValueError("Check endpoint snapping, network length or duration")
    return {"to": b["id"], "directM": round(line), "walkM": round(r["distance"]),
            "minutes": round(r["time"]/60000), "snapM": list(map(round, snap)),
            "lonLat": [[round(lon, 5), round(lat, 5)] for lon, lat in pts]}


def build(pbf):
    info = request("/info")
    if info["profiles"] != [{"name": "foot"}] or info["version"] != "11.1":
        raise ValueError("Use the foot-only GraphHopper 11.1 setup")
    pts = landmarks(pbf)
    rows = []
    for city, origins in LOCATIONS["origins"].items():
        for label, english, start in origins:
            rows.append({"city": city, "district": label, "name": english, "from": start,
                         "trips": [route(pts[start], pts[key]) for key in LOCATIONS["destinations"][city]]})
    with open(pbf, "rb") as f:
        digest = file_digest(f, "sha256").hexdigest()
    data = {"source": "https://download.geofabrik.de/europe/bulgaria.html",
            "attribution": "© OpenStreetMap contributors",
            "license": "https://opendatacommons.org/licenses/odbl/1-0/",
            "extractSha256": digest, "profile": "GraphHopper 11.1 foot",
            "networkTimestamp": info.get("data_date"), "points": pts, "rows": rows}
    return data


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--out", type=Path, default=TARGET)
    args = cli.parse_args()
    result = build(args.pbf)
    args.out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":"))+"\n")
    print(f'{len(result["rows"])} districts and {len(result["points"])} named features')
