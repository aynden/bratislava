#!/bin/sh
# Living Bratislava bake recipe: worldwide OSM + Overture + elevation core tiles, followed by Bratislava's side layers
# (historic Pressburg/Bratislava maps 1742-1940, guided tours, CC BY 4.0 underground utilities/overlays, heritage &
# Wikipedia building records, and construction-era timeline).
# Run through `CITY=bratislava npm run bake` (tools/bake.sh sets CITY, ROOT, G, OUT, PYTHONPATH).
set -e
: "${ROOT:?run this with: CITY=bratislava npm run bake}"
cd "$ROOT"

# 1. Core 3D tiles (terrain, Danube/lakes, roads, buildings, trees, street lamps, DPB GTFS routes)
sh tools/bake/world.sh

PY=$ROOT/.geo/venv-world/bin/python
B=cities/bratislava/bake

# 1b. Upgrade transit shapes & per-stop-pair paths to real OSM tram/rail/road networks (DPB + ŽSR)
"$PY" "$B/transit_routes.py" "$G" "$OUT" || echo "warning: transit_routes failed; keeping raw GTFS shapes"

# 2. Historic City Archive maps (1742-1940)
"$PY" "$B/pastmaps.py" "$G" "$OUT" || echo "warning: pastmaps failed; continuing without historic maps"

# 3. Guided tours (Royal Coronation Path, Socialist Modernism to New Skyline, Danube Frontier & Hills)
"$PY" "$B/tours.py" "$G" "$OUT" || echo "warning: tours failed; continuing without guided tours"

# 4. Under-the-city & heritage overlays (CC BY 4.0 DTM utilities, heritage zones, flood hotspots, lost sites, OSM tunnels)
"$PY" "$B/overlays.py" "$G" "$OUT" || echo "warning: overlays failed; continuing without overlays"

# 5. Building records (Wikidata/Wikipedia, Pamiatkový úrad SR NKP, Pamätihodnosti Bratislavy, OSM tags, Census Era Grid)
"$PY" "$B/fetch_wiki.py" "$G/records" || echo "warning: fetch_wiki failed; continuing without Wikipedia links"
"$PY" "$B/records.py" "$G" "$OUT" || echo "warning: records failed; continuing without building records"

# 6. Per-vertex construction years for the time slider
npx tsx "$B/years.ts" "$OUT" || echo "warning: years failed; continuing without year timeline"

echo "Living Bratislava baked into $OUT"
