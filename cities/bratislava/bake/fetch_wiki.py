"""Fetch georeferenced Bratislava structures with Wikipedia articles or Wikimedia Commons pictures from Wikidata (CC0).
  fetch_wiki.py <G>/records      writes <G>/records/wikidata.json, once; delete it to refresh
Adapted from Boston's fetch_wiki.py for Bratislava's compact 27.5 x 30 km bounds (3x3 query grid), also capturing
inception year (P571) and Slovak fallback labels so architectural landmarks without an English label still match."""
import json, os, re, sys, time, requests
from geo import S as SOUTH, W as WEST, N as NORTH, E as EAST

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)
P = f'{OUT}/wikidata.json'
if os.path.exists(P) and os.path.getsize(P):
    sys.exit(0)

H = requests.Session()
H.headers['User-Agent'] = 'open-data-client/1.0'
Q = """SELECT ?item ?enName ?skName ?loc ?article ?image ?type ?inception WHERE {
  SERVICE wikibase:box {
    ?item wdt:P625 ?loc .
    bd:serviceParam wikibase:cornerSouthWest "Point(%f %f)"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(%f %f)"^^geo:wktLiteral .
  }
  OPTIONAL { ?item rdfs:label ?enName . FILTER(LANG(?enName) = "en") }
  OPTIONAL { ?item rdfs:label ?skName . FILTER(LANG(?skName) = "sk") }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL { ?item wdt:P31 ?type }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
}"""

items = {}
def square(w, s, e, n, depth=0):
    ok = False
    try:
        r = H.get('https://query.wikidata.org/sparql', params={'query': Q % (w, s, e, n), 'format': 'json'}, timeout=60)
        ok = r.status_code == 200
    except requests.RequestException:
        ok = False
    time.sleep(1.2)
    if not ok:
        if depth >= 3:
            print(f'warn: wikidata skipped {w:.4f},{s:.4f}..{e:.4f},{n:.4f}', flush=True)
            return
        mx, my = (w + e) / 2, (s + n) / 2
        time.sleep(3)
        for q in ((w, s, mx, my), (mx, s, e, my), (w, my, mx, n), (mx, my, e, n)):
            square(*q, depth + 1)
        return
    for b in r.json()['results']['bindings']:
        q = b['item']['value'].rsplit('/', 1)[-1]
        try:
            lon, lat = (float(v) for v in b['loc']['value'][6:-1].split())
        except Exception:
            continue
        it = items.setdefault(q, {'q': q, 'n': '', 'lat': lat, 'lon': lon})
        if 'enName' in b:
            it['n'] = b['enName']['value']
        elif 'skName' in b and not it['n']:
            it['n'] = b['skName']['value']
        if 'article' in b:
            it['a'] = requests.utils.unquote(b['article']['value'].rsplit('/wiki/', 1)[-1]).replace('_', ' ')
        if 'image' in b and 'i' not in it:
            it['i'] = requests.utils.unquote(b['image']['value'].rsplit('/Special:FilePath/', 1)[-1])
        if 'inception' in b and 'y' not in it:
            m = re.match(r'^(\d{4})', b['inception']['value'])
            if m and 800 <= int(m.group(1)) <= 2027:
                it['y'] = int(m.group(1))
        if 'type' in b:
            it.setdefault('t', set()).add(b['type']['value'].rsplit('/', 1)[-1])

K = 3
for i in range(K):
    for j in range(K):
        square(
            WEST + (EAST - WEST) * i / K, SOUTH + (NORTH - SOUTH) * j / K,
            WEST + (EAST - WEST) * (i + 1) / K, SOUTH + (NORTH - SOUTH) * (j + 1) / K,
        )
        print(f'square {i},{j}: {len(items)} items so far', flush=True)

kinds = sorted({t for v in items.values() for t in v.get('t', ())})
built = set()
for k in range(0, len(kinds), 120):
    q = 'SELECT ?t WHERE { VALUES ?t { %s } ?t wdt:P279* wd:Q811979 }' % ' '.join('wd:' + t for t in kinds[k:k + 120])
    for attempt in range(4):
        try:
            r = H.get('https://query.wikidata.org/sparql', params={'query': q, 'format': 'json'}, timeout=60)
            if r.status_code == 200:
                built |= {b['t']['value'].rsplit('/', 1)[-1] for b in r.json()['results']['bindings']}
                break
        except requests.RequestException:
            pass
        time.sleep(5 * (attempt + 1))
    time.sleep(1.0)

for v in items.values():
    v['b'] = 1 if built & v.pop('t', set()) else 0

out = [v for v in items.values() if v.get('a') or v.get('i') or v.get('y')]
if out:
    json.dump(out, open(P + '.part', 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
    os.replace(P + '.part', P)
print(
    len(kinds), 'kinds,', len(built), 'structures;',
    sum(v['b'] for v in out), 'kept structures |',
    sum(1 for v in out if v.get('a')), 'enwiki,',
    sum(1 for v in out if v.get('i')), 'images,',
    sum(1 for v in out if v.get('y')), 'inception years',
)
