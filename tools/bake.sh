#!/bin/sh
# Rebuild the city from public sources. Needs: uv (or python3.12 + pip), curl, ~3 GB disk, ~10 GB RAM, ~15 min.
set -e
cd "$(dirname "$0")/.."; ROOT=$(pwd); G=$ROOT/.geo; OUT=$ROOT/web/public/city
mkdir -p "$G/osm" "$G/overture" "$G/i3s" "$G/hag" "$G/ras" "$G/misc" "$OUT" "$ROOT/data"
[ -x "$G/venv/bin/python" ] || { uv venv -q --python 3.12 "$G/venv"; uv pip install -q --python "$G/venv/bin/python" -r tools/bake/requirements.txt; }
PY=$G/venv/bin/python
get() { [ -s "$2" ] || curl -fsSL --retry 3 -o "$2" "$1"; }
get https://download.geofabrik.de/north-america/us/massachusetts-latest.osm.pbf "$G/osm/ma.osm.pbf"
get https://raw.githubusercontent.com/cambridgegis/cambridgegis_data/main/Basemap/Buildings/BASEMAP_Buildings.geojson "$G/misc/cambridge_buildings.geojson"
get https://data.boston.gov/dataset/52b0fdad-4037-460c-9c92-290f5774ab2b/resource/c2fcc1e3-c38f-44ad-a0cf-e5ea2a6585b5/download/streetlight-locations.csv "$G/misc/streetlights.csv"
get https://data.boston.gov/dataset/bf1a7b50-4c72-4637-b0fa-11d632e3aff1/resource/e5849875-a6f6-4c9c-9d8a-5048b0fbd03e/download/boston_neighborhood_boundaries.geojson "$G/misc/hoods.geojson"
get https://cdn.mbta.com/MBTA_GTFS.zip "$G/misc/gtfs.zip"
[ -s "$G/overture/water.parquet" ] || "$PY" tools/bake/fetch_overture.py "$G/overture"
[ -s "$G/i3s/nodes.json" ] || "$PY" tools/bake/fetch_i3s.py "$G/i3s"
[ -n "$(ls "$G/hag" 2>/dev/null)" ] || "$PY" tools/bake/fetch_hag.py "$G/hag"
[ -s "$G/osm/layers.pkl" ] || "$PY" tools/bake/osm_extract.py "$G/osm/ma.osm.pbf" "$G/osm/layers.pkl"
[ -s "$G/i3s_tiles.pkl" ] || "$PY" tools/bake/i3s_split.py "$G/i3s" "$G/i3s_tiles.pkl"
[ -s "$G/ras/dtm10f.npy" ] || { "$PY" tools/bake/rasters.py "$G/hag" "$G/ras"; "$PY" tools/bake/fill_dtm.py "$G/ras"; }
"$PY" tools/bake/bake.py "$G" "$OUT"
"$PY" tools/bake/shore.py "$G" "$OUT"
[ -s data/transit-shapes.json ] || npx tsx server/src/adapters/transit/_shapes.ts
"$PY" tools/bake/shapes.py "$G" data/transit-shapes.json "$OUT"
"$PY" tools/bake/codec.py "$OUT"
echo "City baked into $OUT"
