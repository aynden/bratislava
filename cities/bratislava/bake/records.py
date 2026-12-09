"""Build per-building public records and Wikipedia links for Living Bratislava.
  records.py <G> <OUT>     reads <OUT>/b/*.bin.gz, <G>/osm/region.osm.pbf, <G>/records/wikidata.json;
                           fetches Pamiatkový úrad SR NKP XML, Pamätihodnosti Bratislavy, and Census Era Grid (all CC BY 4.0);
                           writes <OUT>/r/<tx>_<ty>.json.gz, <OUT>/r/meta.json, and <OUT>/r/wiki.json.

Record keys follow web/src/live/records.ts (BuildingRecord):
  a  address
  y  year built (c: 1 when estimated from census construction-era grid or century range)
  u  use / category
  t  building type
  f  floors (building:levels)
  l  [name, status, year_designated, study_url]        Municipal Heritage (Pamätihodnosti Bratislavy, MÚOP)
  h  [name, year, style, architect, uzpf_id, listing]  National Cultural Monument (Pamiatkový úrad SR, CC BY 4.0)
  wk [qid, name, has_article, has_picture]             Wikidata / Wikipedia / Wikimedia Commons"""
import glob, gzip, hashlib, json, os, re, struct, sys, time, unicodedata, urllib.parse
import xml.etree.ElementTree as ET
import numpy as np, osmium, requests, shapely
from shapely import STRtree, wkb
from geo import fwd, S as SOUTH, W as WEST, N as NORTH, E as EAST, TILE

G, OUT = sys.argv[1], sys.argv[2]
SRC = f'{G}/records'
os.makedirs(SRC, exist_ok=True)
H = requests.Session()
H.headers['User-Agent'] = 'open-data-client/1.0'
log = lambda *a: print(time.strftime('%H:%M:%S'), *a, flush=True)


def norm_text(s: str) -> str:
    s = unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode('ascii')
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()


def norm_street(s: str) -> str:
    t = norm_text(s)
    t = re.sub(r'\b(ulica|ul|namestie|nam|nabrezie|nabr|cesta|tr|trieda)\b', '', t)
    return re.sub(r'\s+', ' ', t).strip()


def parse_year(raw: str):
    """Return (year, is_approx) from OSM start_date or Slovak heritage 'vznik' strings like '1786', '2.pol.18.st.', 'pred 1627'."""
    s = str(raw or '').strip()
    if not s:
        return None, False
    # Exact 4-digit year (e.g. 1786, 1913-05-01, ~1890, pred 1627)
    m = re.search(r'(?<!\d)(1[0-9]{3}|20[0-2][0-9])(?!\d)', s)
    if m:
        yr = int(m.group(1))
        if 1000 <= yr <= 2027:
            approx = bool(re.search(r'(~|c\.|cca|pred|po|okolo|asi|\?)', s, re.I))
            return yr, approx
    # Slovak century strings: '2.pol.18.st.', '1.tret.17.st.', '15.st.'
    mc = re.search(r'(\d{2})\.\s*st', s, re.I)
    if mc:
        cent = int(mc.group(1))
        if 11 <= cent <= 21:
            base = (cent - 1) * 100
            if re.search(r'1\.\s*pol|zac', s, re.I):
                return base + 25, True
            if re.search(r'2\.\s*pol|kon', s, re.I):
                return base + 75, True
            if re.search(r'1\.\s*tret', s, re.I):
                return base + 15, True
            if re.search(r'2\.\s*tret|pol\.', s, re.I):
                return base + 50, True
            if re.search(r'3\.\s*tret', s, re.I):
                return base + 85, True
            return base + 50, True
    return None, False


STYLE_MAP = [
    ('neogot', 'Neo-Gothic'), ('neorenes', 'Neo-Renaissance'), ('neobarok', 'Neo-Baroque'),
    ('gotik', 'Gothic'), ('románsk', 'Romanesque'), ('romansk', 'Romanesque'),
    ('renesanc', 'Renaissance'), ('barok', 'Baroque'), ('rokok', 'Rococo'),
    ('klasiciz', 'Neoclassical'), ('empír', 'Empire'), ('empir', 'Empire'),
    ('seces', 'Art Nouveau'), ('historiz', 'Historicist'), ('eklekt', 'Eclectic'),
    ('funkcional', 'Functionalist'), ('modern', 'Modernist'), ('kubiz', 'Cubist'),
    ('ľudov', 'Vernacular'), ('ludov', 'Vernacular'), ('technick', 'Industrial heritage'),
]
def translate_style(raw: str):
    s = str(raw or '').strip()
    if not s:
        return None
    sl = s.lower()
    for k, v in STYLE_MAP:
        if k in sl:
            return v
    return s[0].upper() + s[1:]


TYPE_MAP = {
    'apartments': ('Residential', 'Apartment building'),
    'residential': ('Residential', 'Residential building'),
    'house': ('Residential', 'House'),
    'detached': ('Residential', 'Detached house'),
    'semidetached_house': ('Residential', 'Semi-detached house'),
    'terrace': ('Residential', 'Row house'),
    'dormitory': ('Residential', 'Dormitory'),
    'office': ('Commercial', 'Office building'),
    'commercial': ('Commercial', 'Commercial building'),
    'retail': ('Commercial', 'Retail building'),
    'hotel': ('Hospitality', 'Hotel'),
    'industrial': ('Industrial', 'Industrial building'),
    'warehouse': ('Industrial', 'Warehouse'),
    'church': ('Religious', 'Church'),
    'cathedral': ('Religious', 'Cathedral'),
    'chapel': ('Religious', 'Chapel'),
    'synagogue': ('Religious', 'Synagogue'),
    'monastery': ('Religious', 'Monastery'),
    'castle': ('Historic', 'Castle'),
    'palace': ('Historic', 'Palace'),
    'school': ('Education', 'School'),
    'university': ('Education', 'University building'),
    'college': ('Education', 'College building'),
    'kindergarten': ('Education', 'Kindergarten'),
    'hospital': ('Healthcare', 'Hospital'),
    'civic': ('Civic', 'Civic building'),
    'public': ('Civic', 'Public building'),
    'government': ('Civic', 'Government building'),
    'museum': ('Cultural', 'Museum'),
    'theatre': ('Cultural', 'Theatre'),
    'train_station': ('Transit', 'Railway station'),
    'transportation': ('Transit', 'Transit terminal'),
    'sports_hall': ('Sports', 'Sports hall'),
    'stadium': ('Sports', 'Stadium'),
    'tower': ('Landmark', 'Tower'),
    'garage': ('Parking', 'Garage'),
    'garages': ('Parking', 'Garages'),
}


def fetch_arcgis_all(url: str, cache_name: str, fields: str = '*', page: int = 2000, max_feats: int = 12000):
    p = f'{SRC}/{cache_name}.json'
    if os.path.exists(p) and os.path.getsize(p):
        return json.load(open(p, encoding='utf8'))
    feats, offset = [], 0
    while len(feats) < max_feats:
        d = None
        for attempt in range(3):
            try:
                r = H.get(f'{url}/query', params={
                    'where': '1=1', 'outFields': fields, 'returnGeometry': 'true',
                    'outSR': '4326', 'f': 'geojson', 'resultOffset': offset, 'resultRecordCount': page,
                }, timeout=45)
                r.raise_for_status()
                d = r.json()
                break
            except Exception as e:
                if attempt == 2:
                    log(f'warn: {cache_name} offset={offset} failed: {e}')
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
        json.dump(feats, open(p + '.part', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
        os.replace(p + '.part', p)
    log(f'fetched {cache_name}: {len(feats)} features')
    return feats


# ---- 1. Baked buildings from LBT2 tiles
def read_info(path):
    b = gzip.open(path).read()
    assert b[:4] == b'LBT2', path
    n = struct.unpack_from('<I', b, 4)[0]
    o, c, _t, w = json.loads(b[8:8 + n])['s']['info']
    rows = c // w
    raw = np.frombuffer(b, 'u1', rows * w * 2, 8 + n + o).reshape(w, 2, rows)
    z = raw[:, 0].astype('i4') | (raw[:, 1].astype('i4') << 8)
    d = (z >> 1) ^ -(z & 1)
    return np.cumsum(d, axis=1).astype('i2').T  # [x0, n0, x1, n1, base, top, name] in 1/4 m from tile center


TILES = {}
for f in sorted(glob.glob(f'{OUT}/b/*.bin.gz')):
    tx, ty = map(int, os.path.basename(f)[:-7].split('_'))
    I = read_info(f)
    if len(I):
        cx = tx * TILE + 500 + (I[:, 0].astype('f8') + I[:, 2]) / 8.0
        cn = ty * TILE + 500 + (I[:, 1].astype('f8') + I[:, 3]) / 8.0
        TILES[(tx, ty)] = np.column_stack([cx, cn])
log('baked buildings:', sum(len(v) for v in TILES.values()), 'across', len(TILES), 'tiles')


# ---- 2. OSM per-building metadata (addresses, start_date, levels, type, wikidata, architect)
def load_osm_meta():
    cache = f'{SRC}/osm_meta.json'
    if os.path.exists(cache) and os.path.getsize(cache):
        return json.load(open(cache, encoding='utf8'))
    pbf = f'{G}/osm/region.osm.pbf'
    if not os.path.exists(pbf):
        log('warn: missing region.osm.pbf; skipping OSM metadata extraction')
        return []
    fab = osmium.geom.WKBFactory()
    rows = []
    fp = (
        osmium.FileProcessor(pbf)
        .with_locations()
        .with_areas(osmium.filter.KeyFilter('building'))
        .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
        .with_filter(osmium.filter.KeyFilter('building'))
    )
    for o in fp:
        t = o.tags
        btype = t.get('building')
        if not btype:
            continue
        street = t.get('addr:street', '')
        hnum = t.get('addr:housenumber', '') or t.get('addr:streetnumber', '')
        cnum = t.get('addr:conscriptionnumber', '')
        sdate = t.get('start_date', '')
        levels = t.get('building:levels', '')
        nm = t.get('name', '')
        wd = t.get('wikidata', '')
        arch = t.get('architect', '')
        if not any((street, hnum, cnum, sdate, levels, nm, wd, arch, btype != 'yes')):
            continue
        try:
            n0 = next(iter(next(iter(o.outer_rings()))))
            if n0.lon < WEST - 0.02 or n0.lon > EAST + 0.02 or n0.lat < SOUTH - 0.02 or n0.lat > NORTH + 0.02:
                continue
            g = wkb.loads(fab.create_multipolygon(o), hex=True)
        except Exception:
            continue
        b = g.bounds
        if b[2] < WEST or b[0] > EAST or b[3] < SOUTH or b[1] > NORTH:
            continue
        rp = g.representative_point()
        x, n = fwd(rp.x, rp.y)
        row = {'x': round(float(x), 1), 'n': round(float(n), 1)}
        if street or hnum:
            row['st'] = street
            row['hn'] = hnum
            if cnum:
                row['cn'] = cnum
        elif cnum:
            row['cn'] = cnum
        if btype != 'yes':
            row['bt'] = btype
        if sdate:
            yr, approx = parse_year(sdate)
            if yr:
                row['y'] = yr
                if approx:
                    row['c'] = 1
        if levels:
            ml = re.match(r'^(\d{1,2})', levels.strip())
            if ml and 1 <= int(ml.group(1)) <= 60:
                row['f'] = int(ml.group(1))
        if nm:
            row['nm'] = nm
        if wd and re.fullmatch(r'Q\d{1,12}', wd.strip()):
            row['wd'] = wd.strip()
        if arch:
            row['ar'] = arch[:100]
        rows.append(row)
    if rows:
        json.dump(rows, open(cache + '.part', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
        os.replace(cache + '.part', cache)
    log('extracted OSM building metadata:', len(rows))
    return rows


OSM_ROWS = load_osm_meta()
OSM_PTS = shapely.points(np.array([[r['x'], r['n']] for r in OSM_ROWS], 'f8')) if OSM_ROWS else shapely.points(np.zeros((0, 2)))
OSM_TREE = STRtree(OSM_PTS) if len(OSM_ROWS) else None


# ---- 3. Pamiatkový úrad SR National Cultural Monuments (CC BY 4.0)
def load_nkp():
    cache = f'{SRC}/nkp_ba.json'
    if os.path.exists(cache) and os.path.getsize(cache):
        return json.load(open(cache, encoding='utf8'))
    xml_path = f'{SRC}/pamiatkove-objekty.xml'
    if not (os.path.exists(xml_path) and os.path.getsize(xml_path) > 1000000):
        try:
            log('downloading Pamiatkový úrad SR pamiatkove-objekty.xml (CC BY 4.0)...')
            with H.get('https://www.pamiatky.sk/fileadmin/documents/opendata/pamiatkove-objekty.xml', stream=True, timeout=120) as r:
                r.raise_for_status()
                with open(xml_path + '.part', 'wb') as out_f:
                    for chunk in r.iter_content(1 << 18):
                        out_f.write(chunk)
            os.replace(xml_path + '.part', xml_path)
        except Exception as e:
            log('warn: could not fetch pamiatky.sk XML:', e)
            return {}
    by_addr = {}
    cnt = 0
    try:
        for _ev, elem in ET.iterparse(xml_path, events=('end',)):
            if elem.tag.rsplit('}', 1)[-1] != 'po':
                continue
            def child_text(name):
                for ch in elem:
                    if ch.tag.rsplit('}', 1)[-1] == name:
                        return (ch.text or '').strip()
                return ''
            def child_nazov(name):
                for ch in elem:
                    if ch.tag.rsplit('}', 1)[-1] == name:
                        for sub in ch.iter():
                            if sub.tag.rsplit('}', 1)[-1] == 'nazov' and sub.text:
                                return sub.text.strip()
                return ''
            def child_nazovy(name):
                vals = []
                for ch in elem:
                    if ch.tag.rsplit('}', 1)[-1] == name:
                        for sub in ch.iter():
                            if sub.tag.rsplit('}', 1)[-1] == 'nazov' and sub.text and sub.text.strip():
                                vals.append(sub.text.strip())
                        if not vals and ch.text and ch.text.strip():
                            vals.append(ch.text.strip())
                return vals
            okres = child_nazov('okres')
            if not okres.startswith('Bratislava'):
                elem.clear()
                continue
            ulice = child_nazovy('ulica')
            oc = child_text('orentacne_cislo')
            sc = child_text('supisne_cislo')
            uzpf = child_text('cislo_uzpf')
            name = child_text('zauzivany_nazov') or child_nazov('unifikovany_nazov_po').title()
            if name:
                name = name[0].upper() + name[1:]
            vznik = child_text('vznik') or child_nazov('obdobie')
            yr, approx = parse_year(vznik)
            style = translate_style(child_nazov('prevladajuci_sloh'))
            rec = {'n': name, 'y': yr, 'c': 1 if approx else 0, 's': style, 'id': uzpf}
            for ulica in ulice:
                st_norm = norm_street(ulica)
                if not st_norm:
                    continue
                for num in (oc, sc):
                    num_clean = re.sub(r'\s+', '', num).lower()
                    if num_clean:
                        key = f'{st_norm}|{num_clean}'
                        if key not in by_addr or (yr and not by_addr[key].get('y')):
                            by_addr[key] = rec
                        # Also match individual halves of slash/comma-separated house numbers
                        for part in re.split(r'[/,-]', num_clean):
                            if part and part != num_clean:
                                k2 = f'{st_norm}|{part}'
                                if k2 not in by_addr or (yr and not by_addr[k2].get('y')):
                                    by_addr[k2] = rec
            cnt += 1
            elem.clear()
    except Exception as e:
        log('warn: XML parse error on pamiatkove-objekty.xml:', e)
    if by_addr:
        json.dump(by_addr, open(cache + '.part', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
        os.replace(cache + '.part', cache)
    log('parsed PÚ SR Bratislava monuments:', cnt, 'objects,', len(by_addr), 'address keys')
    return by_addr


NKP = load_nkp()


# ---- 4. Municipal Heritage (Pamätihodnosti Bratislavy, CC BY 4.0)
GEO_BASE = 'https://geoportal.bratislava.sk/hSite/rest/services'
her_enc = urllib.parse.quote('Hosted/Pamätihodnosti_Bratislavy', safe='/')
PAM_POLYS = fetch_arcgis_all(f'{GEO_BASE}/{her_enc}/FeatureServer/2', 'pamatihodnosti_poly', 'nazov,adresa,kapitola,url_link,aktualizacia', max_feats=500)
PAM_PTS = fetch_arcgis_all(f'{GEO_BASE}/{her_enc}/FeatureServer/3', 'pamatihodnosti_pt', 'nazov,adresa,kapitola,url_link,aktualizacia', max_feats=500)

pam_poly_geoms, pam_poly_meta = [], []
for f in PAM_POLYS:
    try:
        g = shapely.geometry.shape(f['geometry'])
        g = shapely.transform(g, lambda c: np.column_stack(fwd(c[:, 0], c[:, 1])))
        if not g.is_valid:
            g = g.buffer(0)
        if not g.is_empty:
            pam_poly_geoms.append(g)
            pam_poly_meta.append(f['properties'] or {})
    except Exception:
        continue
PAM_POLY_TREE = STRtree(pam_poly_geoms) if pam_poly_geoms else None

pam_pt_coords, pam_pt_meta = [], []
for f in PAM_PTS:
    g = f.get('geometry') or {}
    c = g.get('coordinates')
    if g.get('type') == 'Point' and c and len(c) >= 2:
        x, n = fwd(c[0], c[1])
        pam_pt_coords.append([float(x), float(n)])
        pam_pt_meta.append(f['properties'] or {})
PAM_PT_TREE = STRtree(shapely.points(np.array(pam_pt_coords, 'f8'))) if pam_pt_coords else None
log('municipal heritage:', len(pam_poly_geoms), 'polygons,', len(pam_pt_coords), 'points')


# ---- 5. Census Construction Era Grid (Prevládajúce obdobie výstavby, CC BY 4.0)
era_enc = urllib.parse.quote('Hosted/Prevládajúce_obdobie_výstavby', safe='/')
ERA_FEATS = fetch_arcgis_all(
    f'{GEO_BASE}/{era_enc}/FeatureServer/16', 'era_grid',
    'sum_vystavba_pred_rokom_1919,sum_vystavba_1919_az_1945,sum_vystavba_1946_az_1960,sum_vystavba_1961_az_1980,sum_vystavba_1981_az_2000,sum_vystavba_2001_az_2010,sum_vystavba_2011_az_2015,sum_vystavba_2016_a_neskor',
    page=2000, max_feats=10000,
)
ERA_BINS = [
    ('sum_vystavba_pred_rokom_1919', 1900),
    ('sum_vystavba_1919_az_1945', 1932),
    ('sum_vystavba_1946_az_1960', 1953),
    ('sum_vystavba_1961_az_1980', 1970),
    ('sum_vystavba_1981_az_2000', 1990),
    ('sum_vystavba_2001_az_2010', 2005),
    ('sum_vystavba_2011_az_2015', 2013),
    ('sum_vystavba_2016_a_neskor', 2018),
]
era_geoms, era_years = [], []
for f in ERA_FEATS:
    p = f.get('properties') or {}
    best_yr, best_cnt = 0, 0
    for fld, yr in ERA_BINS:
        v = p.get(fld) or 0
        if v > best_cnt:
            best_cnt, best_yr = v, yr
    if not best_yr:
        continue
    try:
        g = shapely.geometry.shape(f['geometry'])
        g = shapely.transform(g, lambda c: np.column_stack(fwd(c[:, 0], c[:, 1])))
        if not g.is_valid:
            g = g.buffer(0)
        if not g.is_empty:
            era_geoms.append(g)
            era_years.append(best_yr)
    except Exception:
        continue
ERA_TREE = STRtree(era_geoms) if era_geoms else None
log('census era grid:', len(era_geoms), 'dated polygons')


# ---- 6. Wikidata structures (fetch_wiki.py)
WK_BY_QID = {}
WK_STRUCTS = []
try:
    for w in json.load(open(f'{SRC}/wikidata.json', encoding='utf8')):
        WK_BY_QID[w['q']] = w
        if w.get('b') and (w.get('a') or w.get('i')):
            WK_STRUCTS.append(w)
except OSError:
    log('no wikidata.json: run fetch_wiki.py for Wikipedia links')

WK_TREE = None
if WK_STRUCTS:
    wk_xy = np.column_stack(fwd(np.array([w['lon'] for w in WK_STRUCTS]), np.array([w['lat'] for w in WK_STRUCTS])))
    WK_TREE = STRtree(shapely.points(wk_xy))
log('wikidata structures:', len(WK_STRUCTS), 'spatial,', len(WK_BY_QID), 'indexed by QID')


# ---- 7. Join everything per building tile & emit r/
os.makedirs(f'{OUT}/r', exist_ok=True)
for old in glob.glob(f'{OUT}/r/*'):
    os.remove(old)

WIKI = {}
tot = got = withy = with_nkp = with_pam = with_wk = 0
H256 = hashlib.sha256()

for (tx, ty), c in sorted(TILES.items()):
    nb = len(c)
    pts = shapely.points(c)

    # Spatial lookups for this tile
    osm_idx = np.full(nb, -1, 'i4')
    if OSM_TREE is not None:
        qi, ti = OSM_TREE.query_nearest(pts, max_distance=16.0, all_matches=False)
        osm_idx[qi] = ti

    era_idx = np.full(nb, -1, 'i4')
    if ERA_TREE is not None:
        pi, gi = ERA_TREE.query(pts, predicate='within')
        era_idx[pi] = gi

    pam_poly_idx = np.full(nb, -1, 'i4')
    if PAM_POLY_TREE is not None:
        pi, gi = PAM_POLY_TREE.query(pts, predicate='within')
        pam_poly_idx[pi] = gi

    pam_pt_idx = np.full(nb, -1, 'i4')
    if PAM_PT_TREE is not None:
        qi, ti = PAM_PT_TREE.query_nearest(pts, max_distance=18.0, all_matches=False)
        pam_pt_idx[qi] = ti

    wk_idx = np.full(nb, -1, 'i4')
    if WK_TREE is not None:
        # Match each Wikidata structure to its single nearest building within 30 m
        b_tree = STRtree(pts)
        # Query only Wikidata items near this tile's 1 km box (+40 m pad)
        tx0, tn0 = tx * TILE - 40, ty * TILE - 40
        wk_hits = WK_TREE.query(shapely.box(tx0, tn0, tx0 + TILE + 80, tn0 + TILE + 80))
        if len(wk_hits):
            best_score = {}
            for wi in wk_hits:
                w = WK_STRUCTS[wi]
                wx, wn = fwd(w['lon'], w['lat'])
                bi = b_tree.nearest(shapely.Point(float(wx), float(wn)))
                if bi is None:
                    continue
                dist = float(np.hypot(c[bi, 0] - wx, c[bi, 1] - wn))
                if dist > 30.0:
                    continue
                score = ((2 if w.get('a') else 0) + (1 if w.get('i') else 0), -dist)
                if score > best_score.get(int(bi), (-1, -999)):
                    best_score[int(bi)] = score
                    wk_idx[int(bi)] = int(wi)

    recs, dedup, out = [], {}, []
    for i in range(nb):
        rec = {}

        # OSM metadata
        oi = int(osm_idx[i])
        orow = OSM_ROWS[oi] if oi >= 0 else None
        if orow:
            st = orow.get('st', '')
            hn = orow.get('hn', '')
            cn = orow.get('cn', '')
            if st and hn:
                rec['a'] = f'{st} {hn}'
            elif st and cn:
                rec['a'] = f'{st} {cn}'
            elif st:
                rec['a'] = st
            bt = orow.get('bt')
            if bt and bt in TYPE_MAP:
                rec['u'], rec['t'] = TYPE_MAP[bt]
            if orow.get('f'):
                rec['f'] = orow['f']
            if orow.get('y'):
                rec['y'] = orow['y']
                if orow.get('c'):
                    rec['c'] = 1

            # Match Pamiatkový úrad SR National Cultural Monument by normalized address
            if NKP and st:
                stn = norm_street(st)
                nkp_hit = None
                for cand in (hn, cn):
                    if not cand:
                        continue
                    nc = re.sub(r'\s+', '', cand).lower()
                    nkp_hit = NKP.get(f'{stn}|{nc}')
                    if not nkp_hit:
                        for part in re.split(r'[/,-]', nc):
                            if part:
                                nkp_hit = NKP.get(f'{stn}|{part}')
                                if nkp_hit:
                                    break
                    if nkp_hit:
                        break
                if nkp_hit:
                    rec['h'] = [
                        nkp_hit['n'] or None,
                        nkp_hit['y'],
                        nkp_hit['s'],
                        orow.get('ar') or None,
                        nkp_hit['id'] or 'NKP',
                        'National Cultural Monument (NKP)',
                    ]
                    if nkp_hit['y'] and ('y' not in rec or rec.get('c')):
                        rec['y'] = nkp_hit['y']
                        if nkp_hit['c']:
                            rec['c'] = 1
                        else:
                            rec.pop('c', None)
                    with_nkp += 1

        # Municipal Heritage (Pamätihodnosti Bratislavy)
        pm = None
        if pam_poly_idx[i] >= 0:
            pm = pam_poly_meta[int(pam_poly_idx[i])]
        elif pam_pt_idx[i] >= 0:
            pm = pam_pt_meta[int(pam_pt_idx[i])]
        if pm and pm.get('nazov'):
            url = pm.get('url_link')
            url = url if isinstance(url, str) and url.startswith('https://') else None
            yr_upd = None
            rec['l'] = [str(pm['nazov']).strip(), 'Municipal Heritage (Pamätihodnosť)', yr_upd, url]
            if 'a' not in rec and pm.get('adresa'):
                rec['a'] = str(pm['adresa']).strip()
            with_pam += 1

        # Wikidata / Wikipedia (exact OSM wikidata tag wins over spatial match)
        w = None
        if orow and orow.get('wd') and orow['wd'] in WK_BY_QID:
            cand = WK_BY_QID[orow['wd']]
            if cand.get('a') or cand.get('i'):
                w = cand
        if w is None and wk_idx[i] >= 0:
            w = WK_STRUCTS[int(wk_idx[i])]
        if w:
            rec['wk'] = [w['q'], w.get('n') or w.get('a') or '', 1 if w.get('a') else 0, 1 if w.get('i') else 0]
            WIKI[w['q']] = [w.get('a'), w.get('i')]
            if w.get('y') and ('y' not in rec or rec.get('c')):
                rec['y'] = w['y']
                rec.pop('c', None)
            with_wk += 1

        # Census construction era estimate fallback (honestly marked c: 1 -> "c. 1970")
        if 'y' not in rec and era_idx[i] >= 0:
            rec['y'] = era_years[int(era_idx[i])]
            rec['c'] = 1

        if not rec:
            out.append(-1)
            continue
        key = json.dumps(rec, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
        if key not in dedup:
            dedup[key] = len(recs)
            recs.append(rec)
        out.append(dedup[key])
        got += 1
        withy += 'y' in rec

    tot += nb
    if recs:
        body = gzip.compress(json.dumps({'p': recs, 'b': out}, separators=(',', ':'), ensure_ascii=False).encode(), 9, mtime=0)
        H256.update(body)
        open(f'{OUT}/r/{tx}_{ty}.json.gz', 'wb').write(body)

meta = {
    'v': H256.hexdigest()[:10],
    'built': time.strftime('%Y-%m-%d'),
    'sources': {
        'y': 'OpenStreetMap & Bratislava Census Construction Era Grid (CC BY 4.0)',
        'l': 'Bratislava Municipal Heritage Register (MÚOP, CC BY 4.0)',
        'h': 'Monuments Board of the Slovak Republic — NKP Register (Pamiatkový úrad SR, CC BY 4.0)',
    },
}
json.dump(meta, open(f'{OUT}/r/meta.json', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
json.dump(WIKI, open(f'{OUT}/r/wiki.json', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
kb = sum(os.path.getsize(f) for f in glob.glob(f'{OUT}/r/*')) >> 10
log(f'records for {got}/{tot} buildings | dated={withy} | NKP={with_nkp} | municipal={with_pam} | wiki={with_wk} ({len(WIKI)} unique) | {kb} kB | v={meta["v"]}')
