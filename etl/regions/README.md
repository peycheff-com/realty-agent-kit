# Area prices and boundaries

[Read a report](https://realty.peycheff.com/en/prices/) or query a district by its public name. The API accepts [Westminster](https://realty.peycheff.com/api/benchmarks?country=GB&district=Westminster), [Paris 11](https://realty.peycheff.com/api/benchmarks?country=FR&district=75111) and [Milan B12](https://realty.peycheff.com/api/benchmarks?country=IT&district=B12). An ambiguous name produces a choice. There is no address search.

The [Parquet file](../../datasets/regional-prices.parquet) contains 4,444 aggregate rows. The [manifest](../../datasets/regional-prices.json) records source editions, checksums, attribution, omissions and population counts. Read the `kind`, `unit`, `segment` and `period` columns together.

| Source | Published | A row represents |
|---|---:|---|
| [HM Land Registry](https://www.gov.uk/government/statistical-data-sets/price-paid-data-yearly-file) | 3,637 groups in 317 districts | Price of a whole resale in GBP for one dwelling type. England and Wales, category A, existing homes. No price per square metre. |
| [DGFiP DVF via Etalab](https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees) | 725 groups in 358 areas | EUR per square metre of recorded built area for apartment sales with one row and one lot. A sale with multiple rows is excluded even when only one row says apartment. |
| [Agenzia delle Entrate OMI via Milan](https://dati.comune.milano.it/dataset/ds1996-quotazioni-immobiliari-omi-compravendita-e-locazione-riepilogo) | 82 figures for 42 zones | Midpoint of an official published range in EUR per gross square metre for ordinary dwellings, grouped by condition. No sale count or median. |

**Sample limits.** UK coverage excludes Scotland and Northern Ireland. French coverage excludes Bas-Rhin, Haut-Rhin, Moselle and Mayotte, plus several ambiguous geographic codes listed in the manifest. Italy covers Milan alone. These samples do not price a specific home.

**Periods.** The annual base and its first half overlap. Do not sum those counts. The newer first half is provisional. Compare halves for the same property segment. Changes in the mix of properties can move the median. OMI uses one semester.

**Checks.** Require at least 30 sales per cohort. Exclude groups with half or more of their sales on one day. The latter rule withholds two French groups, 34 of 35 observations in Picherande and 62 of 68 in Guidel. These are concentration warnings. The data do not establish the reason. Interpolate each quartile along the ordered values before rounding to the nearest whole unit, with halves up. The SQL result must match an independent CSV reader with rational arithmetic. The OMI check independently rebuilds each interval midpoint, checks the gross area basis and rejects duplicate zone and condition pairs. Finally the typed table must survive a Zstandard Parquet round trip unchanged.

## Reproduce locally

With Python 3.12 and the packages pinned in [requirements.txt](requirements.txt), run from this repository's root. Set `INPUTS` to a new private directory outside the checkout. The six publisher files include individual records. Keep them out of source control, search indexes and model inputs.

```sh
python etl/regions/build.py --fetch --inputs "$INPUTS" --publish datasets
python -m unittest discover -s etl/regions
```

Omit `--fetch` to recheck a private copy. HMLR revises annual files. Reconcile any input digest change with the publisher before distributing a new result. Validate the matching manifest hash before importing Parquet.

## Area diagrams

[boundaries.py](boundaries.py) lists the separate geometry sources and their pinned digests. Save the named files in a private folder and run `python etl/regions/boundaries.py "$GEOMETRY"` after updating prices. Rerun the tests. A join requires the administrative code or an explicit name mapping. Each diagram has its own scale, north up. Simplification checks the symmetric difference in projected area against the actual even-odd paths drawn by the client. The largest observed difference was under 8%. Never use the outlines to infer a legal boundary, building location or walking distance.

## Credits and publication limits

- Contains HM Land Registry data © Crown copyright and database right 2026. This data is licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Address and postcode fields are excluded. [GB outlines](../../datasets/district-boundaries/gb.json) use [Office for National Statistics](https://geoportal.statistics.gov.uk/datasets/54b2a8f849f743aea669488cab415c8f_0/about) data under the Open Government Licence v3.0. Contains OS data © Crown copyright and database right 2025.
- DGFiP DVF and Etalab, Licence Ouverte 2.0. Respect the [publisher's restrictions](https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres) on identification and indexing. Only aggregated results are distributed. The service excludes French price reports from search engine indexes and sitemaps. The separate [French outlines](../../datasets/district-boundaries/fr.json) adapt [Etalab](https://www.data.gouv.fr/datasets/contours-administratifs), IGN Admin Express and © OpenStreetMap contributors for Saint-Martin under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- The [Milan outlines](../../datasets/district-boundaries/it.json) are a simplified CC BY adaptation of [Comune di Milano zone e perimetri OMI](https://dati.comune.milano.it/dataset/ds3023-zone-e-perimetri-omi-2025-2). Credit the municipality and OMI when reusing the derived midpoints. The raw OMI table is excluded.
