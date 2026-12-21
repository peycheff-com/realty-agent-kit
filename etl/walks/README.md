# Two walks, one shared reference point

[Access Bulgaria](../../datasets/access-bulgaria.json) contains 32 foot routes for 16 district labels. Each pair starts at the same public district label on OpenStreetMap. In Burgas the targets are the pier and central railway station. In Varna they are South Beach and the railway station. The beach and pier use the first node of each mapped way. Stations use mapped nodes.

These reference points let a buyer compare two neighbourhoods before planning a visit. They cannot establish a walk from a specific home, an accessible route or the closest beach. Streets, crossings, weather, personal speed and opening hours can change the walk. A straight line is measured between the named source points. The route uses the nearest routable points. Each result includes both snap distances in metres. The largest displacement in the published file is 59 m.

## Reproduce locally

Download the [Bulgaria extract](https://download.geofabrik.de/europe/bulgaria.html) and check the provider digest. Compare its SHA-256 with `extractSha256`. The moving download can contain a newer network. Copy the file to `bg.osm.pbf` in a clean data directory. Start [GraphHopper 11.1](https://github.com/graphhopper/graphhopper/releases/tag/11.1) there with Java 25.

```sh
java -XX:ActiveProcessorCount=3 -Xmx2500m -jar graphhopper-web-11.1.jar server /path/to/etl/walks/local.yml
```

Both listeners bind to loopback. Use a fresh graph for each extract. In a separate shell, from this repository, run the following command and stop the local server after inspection.

```sh
uv run --python 3.12 --with osmium==4.4.0 python etl/walks/build.py /path/to/bg.osm.pbf
```

The point file uses `n` for nodes and `w` for ways. The output supplies public labels in latitude/longitude order and the computed foot geometry in longitude/latitude order. No residential coordinates or remote geocoding are involved.

## Reuse

The access database is separate from the software license. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), supplied through Geofabrik. The derived database is available under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Keep a visible attribution and a link to this database when using the routes.
