"""Lines and dots under and across Bratislava: underground utilities, heritage zones, flood hotspots, lost sites, and tunnels.
  overlays.py <G> <OUT>     writes <OUT>/o/<id>.json.gz and <OUT>/o/meta.json
All municipal GIS datasets come from OpenData Bratislava / Geoportal Bratislava under CC BY 4.0; tunnels come from OSM.
Each layer is simplified and bounded so the browser renders smoothly at 60 fps."""
import gzip, hashlib, json, os, pickle, sys, time, urllib.parse, requests
import numpy as np, shapely
from shapely.geometry import box
from geo import fwd, X0, N0, X1, N1

G, OUT = sys.argv[1], sys.argv[2]
SRC = f'{G}/overlays'
os.makedirs(SRC, exist_ok=True)
os.makedirs(f'{OUT}/o', exist_ok=True)
AREA = box(X0, N0, X1, N1)
H = requests.Session()
H.headers['User-Agent'] = 'open-data-client/1.0'
log = lambda *a: print(time.strftime('%H:%M:%S'), *a, flush=True)


def fetch_arcgis(url: str, name: str, fields: str = 'OBJECTID', where: str = '1=1', page: int = 2000, max_feats: int = 12000):
    """Fetch paginated GeoJSON from an ArcGIS MapServer/FeatureServer layer, cached under <G>/overlays/."""
    cache = f'{SRC}/{name}.json'
    if os.path.exists(cache) and os.path.getsize(cache):
        return json.load(open(cache, encoding='utf8'))
    feats, offset = [], 0
    while len(feats) < max_feats:
        params = {
            'where': where,
            'outFields': fields,
            'returnGeometry': 'true',
            'outSR': '4326',
            'f': 'geojson',
            'resultOffset': offset,
            'resultRecordCount': page,
        }
        d = None
        for attempt in range(3):
            try:
                r = H.get(f'{url}/query', params=params, timeout=45)
                r.raise_for_status()
                d = r.json()
                break
            except Exception as e:
                if attempt == 2:
                    log(f'warn: {name} page offset={offset} failed: {e}')
                else:
                    time.sleep(2 * (attempt + 1))
        if d is None:
            break
        batch = d.get('features') or []
        if not batch:
            break
        feats.extend(batch)
        if len(batch) < page and not d.get('exceededTransferLimit'):
            break
        offset += len(batch)
        time.sleep(0.15)
    if feats:
        json.dump(feats, open(cache + '.part', 'w', encoding='utf8'), separators=(',', ':'))
        os.replace(cache + '.part', cache)
    log(f'fetched {name}: {len(feats)} features')
    return feats


def extract_lines(feats, tol: float = 3.0, min_len: float = 20.0, max_lines: int = 8000):
    """GeoJSON LineString / MultiLineString / Polygon rings -> thinned local [x, n, ...] arrays."""
    out = []
    for f in feats:
        g = f.get('geometry') or {}
        gt, coords = g.get('type'), g.get('coordinates')
        if not coords:
            continue
        parts = []
        if gt == 'LineString':
            parts = [coords]
        elif gt == 'MultiLineString':
            parts = coords
        elif gt == 'Polygon':
            parts = coords
        elif gt == 'MultiPolygon':
            parts = [ring for poly in coords for ring in poly]
        for part in parts:
            if len(part) < 2:
                continue
            a = np.asarray(part, dtype='f8')
            if a.ndim != 2 or a.shape[1] < 2:
                continue
            ln = shapely.linestrings(np.column_stack(fwd(a[:, 0], a[:, 1])))
            if not ln.intersects(AREA):
                continue
            ln = ln.simplify(tol)
            if ln.length >= min_len:
                out.append((ln.length, [round(float(v), 1) for v in np.asarray(ln.coords).ravel()]))
    # Keep the longest segments first so major trunk mains dominate when capped
    if len(out) > max_lines:
        out.sort(key=lambda t: -t[0])
        out = out[:max_lines]
    return [c for _, c in out]


def extract_points(feats):
    """GeoJSON Point / MultiPoint / Polygon centroids -> flat [x, n, ...] in local metres."""
    out = []
    for f in feats:
        g = f.get('geometry') or {}
        gt, coords = g.get('type'), g.get('coordinates')
        if not coords:
            continue
        pts = []
        if gt == 'Point' and len(coords) >= 2:
            pts = [coords[:2]]
        elif gt == 'MultiPoint':
            pts = [c[:2] for c in coords if len(c) >= 2]
        elif gt in ('Polygon', 'MultiPolygon'):
            try:
                rp = shapely.geometry.shape(g).representative_point()
                pts = [[rp.x, rp.y]]
            except Exception:
                continue
        for lon, lat in pts:
            x, n = fwd(lon, lat)
            if X0 <= x <= X1 and N0 <= n <= N1:
                out += [round(float(x), 1), round(float(n), 1)]
    return out


LAYERS = []
def add(oid: str, name: str, color: str, note: str = '', ln=None, pt=None):
    if not ln and not pt:
        log('skipped, empty:', oid)
        return
    body = gzip.compress(json.dumps({'lines': ln or [], 'points': pt or []}, separators=(',', ':')).encode(), 9, mtime=0)
    open(f'{OUT}/o/{oid}.json.gz', 'wb').write(body)
    LAYERS.append({'id': oid, 'name': name, 'color': color, 'note': note})
    log(oid, len(ln or []), 'lines,', len(pt or []) // 2, 'points,', len(body) >> 10, 'kB')


GEO_BASE = 'https://geoportal.bratislava.sk/hSite/rest/services'
SVC8 = 'https://services8.arcgis.com/pRlN1m0su5BYaFAS/arcgis/rest/services'

# 1. Road & rail/tram tunnels from local OSM extract (Sitina motorway tunnel, Tunel pod hradom, Kamzík rail tunnels)
osm_pkl = f'{G}/osm/layers.pkl'
if os.path.exists(osm_pkl):
    L = pickle.load(open(osm_pkl, 'rb'))
    tun = []
    for g, cls, link, br, tn, *_ in L.get('road', []):
        if tn and cls <= 5 and g.length >= 35 and g.intersects(AREA):
            tun.append([round(float(v), 1) for v in np.asarray(g.simplify(1.5).coords).ravel()])
    for g, rw, br, tn, *_ in L.get('rail', []):
        if tn and g.length >= 35 and g.intersects(AREA):
            tun.append([round(float(v), 1) for v in np.asarray(g.simplify(1.5).coords).ravel()])
    add('tunnels', 'Road, tram & rail tunnels', '#ff7f6e', 'Sitina & Castle Hill tunnels', ln=tun)

# 2. Underground utility tunnels (Kolektory, CC BY 4.0)
add(
    'kolektory', 'Utility tunnels (Kolektory)', '#f4a261', 'CC BY 4.0 DTM BA',
    ln=extract_lines(fetch_arcgis(f'{GEO_BASE}/inzinierske_siete/Kolektory/MapServer/0', 'kolektory', 'OBJECTID', max_feats=25000), tol=3.5, min_len=25, max_lines=4500),
)

# 3. District heating pipelines (Teplovody, CC BY 4.0)
add(
    'teplovody', 'District heating (Teplovody)', '#e76f51', 'CC BY 4.0 DTM BA',
    ln=extract_lines(fetch_arcgis(f'{GEO_BASE}/inzinierske_siete/Teplovody/MapServer/0', 'teplovody', 'OBJECTID', max_feats=5000), tol=3.0, min_len=20, max_lines=3000),
)

# 4. Major water mains (Vodovody, CC BY 4.0 — trunk lines >= 45 m to keep overlay crisp)
add(
    'vodovody', 'Water mains (Vodovody)', '#4ea8de', 'CC BY 4.0 DTM BA',
    ln=extract_lines(fetch_arcgis(f'{GEO_BASE}/inzinierske_siete/Vodovody/MapServer/0', 'vodovody', 'OBJECTID', where='Shape_Length >= 45', max_feats=12000), tol=4.0, min_len=45, max_lines=4500),
)

# 5. Major gas mains (Plynovody, CC BY 4.0 — trunk lines >= 45 m)
add(
    'plynovody', 'Gas mains (Plynovody)', '#f6bd60', 'CC BY 4.0 DTM BA',
    ln=extract_lines(fetch_arcgis(f'{GEO_BASE}/inzinierske_siete/Plynovody/MapServer/0', 'plynovody', 'OBJECTID', where='Shape_Length >= 45', max_feats=10000), tol=4.0, min_len=45, max_lines=4000),
)

# 6. Monument Reserve & Heritage Protection Zones (Pamiatková rezervácia & zóny, CC BY 4.0)
her_enc = urllib.parse.quote('Hosted/Pamätihodnosti_Bratislavy', safe='/')
her_feats = (
    fetch_arcgis(f'{GEO_BASE}/{her_enc}/FeatureServer/5', 'heritage_reserve', 'nazov', max_feats=50)
    + fetch_arcgis(f'{GEO_BASE}/{her_enc}/FeatureServer/6', 'heritage_zones', 'nazov_pz', max_feats=50)
)
add(
    'heritage', 'Monument reserve & heritage zones', '#e9c46a', 'PÚ SR / Bratislava',
    ln=extract_lines(her_feats, tol=3.0, min_len=30, max_lines=500),
)

# 7. Critical flood hotspots (CC BY 4.0)
flood_pts = fetch_arcgis(f'{SVC8}/kriticke_zaplavove_useky_ba/FeatureServer/0', 'flood_hotspots', 'Ulica,Usek', max_feats=500)
add(
    'flood', 'Critical flood hotspots', '#38b6ff', 'CC BY 4.0 Bratislava',
    pt=extract_points(flood_pts),
)

# 8. Lost & Forgotten Bratislava demolished historic sites (CC BY 4.0)
lost_pts = fetch_arcgis(f'{GEO_BASE}/Hosted/Stratena/FeatureServer/0', 'lost_bratislava', 'popis,lokalita,roky', max_feats=500)
add(
    'lost', 'Lost & forgotten Bratislava', '#c77dff', 'historical',
    pt=extract_points(lost_pts),
)

H256 = hashlib.sha256()
for layer in LAYERS:
    H256.update(open(f'{OUT}/o/{layer["id"]}.json.gz', 'rb').read())
meta = {'v': H256.hexdigest()[:10], 'built': time.strftime('%Y-%m-%d'), 'overlays': LAYERS}
json.dump(meta, open(f'{OUT}/o/meta.json', 'w', encoding='utf8'), separators=(',', ':'))
tot_kb = sum(os.path.getsize(f'{OUT}/o/{f}') for f in os.listdir(f'{OUT}/o')) >> 10
log('overlays', [l['id'] for l in LAYERS], tot_kb, 'kB, version', meta['v'])
