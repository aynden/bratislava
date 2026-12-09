"""Historic maps of Pressburg and Bratislava (1742-1940) from the Bratislava City Archives (Archív mesta Bratislavy).
  pastmaps.py <G> <OUT>     writes <OUT>/past/maps.json
Tiles stay with the City of Bratislava geoportal and are relayed on demand by the server (/city/past/<id>/<z>/<x>/<y>.png).
All 14 sheets below are live-verified direct HTTP 200 EPSG:3857 Web Mercator ArcGIS tiled MapServers (no redirects) from
the publicly georeferenced City Archives collection (https://data.bratislava.sk/pages/archiv-mesta-bratislava).
Commercial orthophotos (1949-2025, © EUROSENSE / GEODIS / SURVEYE) are deliberately excluded as restricted."""
import hashlib, json, os, re, sys
from geo import S as SOUTH, W as WEST, N as NORTH, E as EAST

G, OUT = sys.argv[1], sys.argv[2]
os.makedirs(f'{OUT}/past', exist_ok=True)

BASE = 'https://geoportal.bratislava.sk/hSite/rest/services/historicke'
CREDIT = 'Archív mesta Bratislavy (Bratislava City Archives)'

# (id, year, name, service_path_encoded, [W, S, E, N], [minZ, maxZ], is_jpg)
SHEETS = [
    (
        'pressburg-1742-mikoviny', 1742,
        'Danube Meanders around Pressburg (Samuel Mikoviny, 1742)',
        'Bratislava_1742',
        [16.86574, 47.53695, 17.81377, 48.30881], [10, 14], False,
    ),
    (
        'pressburg-1765-marquart', 1765,
        'Plan of Pressburg with City Walls & Gates (Michal Marquart, 1765)',
        'Bratislava_1765',
        [17.0864, 48.13032, 17.12713, 48.15487], [14, 19], False,
    ),
    (
        'pressburg-1766-walls', 1766,
        'Old Town Fortifications & City Walls (Andreas Eric Frics, 1766)',
        'Bratislava_1766',
        [17.10161, 48.14019, 17.114, 48.14728], [15, 19], False,
    ),
    (
        'pressburg-1809-napoleon', 1809,
        'Siege of Pressburg — French & Austrian Positions (Fr. Mayer von Schönnerberg, 1809)',
        'Bratislava_1809',
        [17.03845, 48.08688, 17.15332, 48.16879], [12, 18], False,
    ),
    (
        'pressburg-1820-neyder', 1820,
        'Plan of Pressburg and Castle Hill (Ján Leopold Neyder, 1820)',
        'Bratislava_1820',
        [17.09032, 48.12845, 17.1378, 48.16399], [13, 19], False,
    ),
    (
        'pressburg-1848-wigand', 1848,
        'Plan von Pressburg — Revolution Year (L. Pörster & C. F. Wigand, 1848)',
        'Bratislava_1848',
        [17.07814, 48.12849, 17.15305, 48.16485], [13, 19], False,
    ),
    (
        'pressburg-1850-rakssanyi', 1850,
        'Plan von Pressburg (Július Rakssanyi, 1850)',
        'Bratislava_1850_Plan_von_Pressburg',
        [17.08084, 48.13366, 17.13944, 48.16242], [13, 19], False,
    ),
    (
        'pozsony-1882-laubner', 1882,
        'Free Royal City of Pozsony (Július Laubner & Anton Sendlein, 1882)',
        'Bratislava_1882',
        [17.08477, 48.13125, 17.15093, 48.16627], [13, 19], False,
    ),
    (
        'pozsony-1894-karoly', 1894,
        'Overview Map of Bratislava / Pozsony (Károly Peter & Rezső, 1894)',
        'Bratislava_1894',
        [17.05145, 48.12479, 17.18745, 48.19162], [12, 18], False,
    ),
    (
        'pozsony-1900-maza', 1900,
        'Fin-de-Siècle Colour City Plan (Ján Maza, 1900)',
        'Bratislava_1900_Color',
        [17.05342, 48.11805, 17.15474, 48.17032], [12, 18], False,
    ),
    (
        'bratislava-1912-forests', 1912,
        'Little Carpathians & Bratislava Forest Roads (Sendlein & Stampfel, 1912)',
        'Bratislava_1912',
        [17.05302, 48.1467, 17.15414, 48.23391], [12, 18], False,
    ),
    (
        'bratislava-1925-petrzalka', 1925,
        'First Republic Plan of Bratislava & Petržalka (Bednarovič & Chmelár, 1925)',
        'Bratislava_1925_Pl%C3%A1n_Bratislavy_s_Petr%C5%BEalkou',
        [17.07661, 48.12044, 17.16541, 48.17848], [13, 18], False,
    ),
    (
        'bratislava-1931-mesaros', 1931,
        'Interwar Plan of Bratislava & Petržalka (V. Mésároš, 1931)',
        'Bratislava_1931',
        [17.07414, 48.11565, 17.14948, 48.18073], [13, 18], False,
    ),
    (
        'bratislava-1940-meszaros', 1940,
        'City Plan of Bratislava (Vojtech Mészáros, 1940)',
        'Bratislava_1940',
        [17.04814, 48.12461, 17.17621, 48.19721], [12, 18], False,
    ),
]

maps = []
for mid, year, name, svc, b, z, photo in SHEETS:
    assert re.fullmatch(r'[a-z0-9-]{3,40}', mid), f'bad map id: {mid}'
    if b[2] < WEST or b[0] > EAST or b[3] < SOUTH or b[1] > NORTH:
        continue
    url = f'{BASE}/{svc}/MapServer/tile/{{z}}/{{y}}/{{x}}'
    maps.append({
        'id': mid,
        'year': year,
        'name': name,
        'credit': CREDIT,
        'url': url,
        'b': [round(v, 5) for v in b],
        'z': z,
        'photo': photo,
    })

maps.sort(key=lambda m: (m['year'], m['id']))
v = hashlib.sha256(json.dumps(maps, sort_keys=True).encode()).hexdigest()[:10]
out_path = f'{OUT}/past/maps.json'
json.dump({'v': v, 'maps': maps}, open(out_path, 'w', encoding='utf8'), separators=(',', ':'), ensure_ascii=False)
print(f'{len(maps)} historic maps, {maps[0]["year"]} to {maps[-1]["year"]} | {os.path.getsize(out_path)} B | version {v}')
