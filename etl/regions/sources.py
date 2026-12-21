"""Read the public files for one reproducible edition. Keep all input rows private."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
from urllib.request import urlopen

DVF = "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees"
HMLR = "https://www.gov.uk/government/statistical-data-sets/price-paid-data-yearly-file"
OMI = "https://dati.comune.milano.it/dataset/ds1996-quotazioni-immobiliari-omi-compravendita-e-locazione-riepilogo"
AREAS = "https://dati.comune.milano.it/dataset/ds3023-zone-e-perimetri-omi-2025-2"

FR = "https://static.data.gouv.fr/resources/demandes-de-valeurs-foncieres-geolocalisees/"
GB = "https://price-paid-data.publicdata.landregistry.gov.uk/"
IT = "https://dati.comune.milano.it/dataset/"
FILES = {
    "fr25.csv.gz": FR + "20261020-114721/full-2025.csv.gz",
    "fr26.csv.gz": FR + "20261020-114825/full-2026-s1.csv.gz",
    "gb25.csv": GB + "pp-2025.csv",
    "gb26.csv": GB + "pp-2026.csv",
    "it.csv": IT + "1ad8ecfd-5d4a-487d-b2e3-7d45fe9e1274/resource/90df91fa-9bc9-4100-9192-cb3a2f46fd44/download/ds1996_quotazioni_omi_compravendita_e_locazione_riepilogo.csv",
    "zones.csv": IT + "02d8344e-9d79-4048-99bc-a5fbbd68e846/resource/11045f0a-37ba-42ef-8be7-674355b5155a/download/zone_omi_2025_2.csv",
}
# The two national releases have an upstream size and checksum. HMLR
# revises yearly files, so retain SHA-256 digests of the actual input.
PINNED = {
    "fr25.csv.gz": (116267867, "3f01863b4913bf2d45e5331959e935e1a224b107"),
    "fr26.csv.gz": (51711646, "7cf0773e4df06028ab22a569425402739974d6a3"),
}


def fingerprint(source: Path):
    with source.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect(folder: Path):
    manifest = {}
    for name, url in FILES.items():
        f = folder / name
        size = f.stat().st_size
        if not (1024 < size <= 480 * 1024**2):
            raise ValueError(f"Unexpected size for {name}")
        if name in PINNED:
            with f.open("rb") as file:
                if (size, hashlib.file_digest(file, "sha1").hexdigest()) != PINNED[name]:
                    raise ValueError(f"Different edition of {name}")
        opener = gzip.open if f.suffix == ".gz" else open
        with opener(f, "rb") as stream:
            if b"<html" in stream.read(1024).lower():
                raise ValueError(f"HTML instead of records in {name}")
        manifest[name] = {"url": url, "bytes": size, "sha256": fingerprint(f)}
    return manifest


def fetch(folder: Path):
    if folder.exists():
        raise FileExistsError("Use a fresh private directory for input files")
    folder.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    scratch = Path(tempfile.mkdtemp(dir=folder.parent))
    try:
        for name, url in FILES.items():
            with urlopen(url, timeout=100) as response, (scratch / name).open("xb") as output:
                if response.status != 200 or not response.geturl().startswith("https://"):
                    raise ValueError(f"Unexpected response for {name}")
                while chunk := response.read(262144):
                    output.write(chunk)
                    if output.tell() > 480 * 1024**2:
                        raise ValueError(f"Excessive size for {name}")
                if response.headers.get("Content-Length") and int(response.headers["Content-Length"]) != output.tell():
                    raise ValueError(f"Incomplete response for {name}")
        inspect(scratch)
        os.rename(scratch, folder)
    finally:
        if scratch.exists():
            shutil.rmtree(scratch)
