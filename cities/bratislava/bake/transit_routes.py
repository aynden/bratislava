"""OSM-routed transit polylines for Living Bratislava (DPB trams/trolleybuses/buses + ŽSR Slovak Railways).

Usage:
  CITY=bratislava python transit_routes.py <G> <OUT>

Extracts three routing graphs from <G>/osm/region.osm.pbf (cached in <G>/misc/routing_graphs.pkl):
  - tram: OpenRailwayMap railway=tram tracks (with tunnel=yes flags for Tunel pod hradom)
  - rail: OpenRailwayMap railway=rail tracks (covering Bratislava + regional/border corridors)
  - road: drivable OSM highway=* network (honouring oneway & bus contraflow lanes)

Routes every unique consecutive stop pair in DPB GTFS (<G>/misc/gtfs_0.zip) and ŽSR Slovak Railways GTFS
(<G>/misc/gtfs_zsr.zip, CC-BY-1.0) along the real OSM tracks/streets using multi-candidate A* search.

Writes:
  - <OUT>/shapes.json and <OUT>/shapes.json.gz   (engine 3D track ribbons + vehicle snapping)
  - <OUT>/transit-paths.json.gz                  (compact per-stop-pair [lat, lon, ...] polylines for live adapters)
"""
from __future__ import annotations

import collections
import csv
import gzip
import heapq
import io
import json
import math
import os
import pickle
import re
import sys
import time
import urllib.request
import zipfile

import numpy as np
import osmium
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.geometry import LineString, box

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'bake'))
os.environ.setdefault('CITY', 'bratislava')
from geo import CELL, E, GH, GN0, GW, GX0, LAT0, LON0, M_LAT, M_LON, N, N0, N1, S, W, X0, X1, fwd, inv  # noqa: E402

log = lambda *a: print(time.strftime('%H:%M:%S'), '[transit_routes]', *a, flush=True)

ZSR_URLS = [
    'https://data.slovensko.sk/download?id=57827444-bb2e-4839-b1af-02241179a526',
    'https://api.transitous.org/gtfs/sk_zsr.gtfs.zip',
]

# Bounding boxes for OSM graph extraction
CITY_BBOX = (S - 0.05, W - 0.05, N + 0.05, E + 0.05)       # tram & road
RAIL_BBOX = (47.85, 16.70, 48.80, 18.25)                    # rail (Bratislava + western SK / border corridors)

ROAD_TIER1 = {
    'busway', 'bus_guideway', 'trunk', 'primary', 'secondary', 'tertiary',
    'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
}
ROAD_TIER2 = {'motorway', 'motorway_link', 'unclassified', 'residential'}
ROAD_TIER3 = {'living_street', 'service', 'road'}

GRAPH_CACHE_VERSION = 2


def ensure_zsr_gtfs(zsr_path: str) -> str | None:
    if os.path.exists(zsr_path) and os.path.getsize(zsr_path) > 10_000:
        return zsr_path
    os.makedirs(os.path.dirname(zsr_path), exist_ok=True)
    for url in ZSR_URLS:
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'LivingBratislava/1.0'})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if data[:2] == b'PK' and len(data) > 10_000:
                tmp = zsr_path + '.part'
                with open(tmp, 'wb') as f:
                    f.write(data)
                os.replace(tmp, zsr_path)
                log(f'downloaded ŽSR GTFS ({len(data) // 1024} KB) from {url}')
                return zsr_path
        except Exception as e:
            log(f'warn: ŽSR download from {url} failed: {e}')
    return None


def _in_bbox(lat: float, lon: float, bbox: tuple[float, float, float, float]) -> bool:
    return bbox[0] <= lat <= bbox[2] and bbox[1] <= lon <= bbox[3]


class _OsmGraphExtractor(osmium.SimpleHandler):
    """Single-pass OSM PBF extractor for tram, rail, and road routing graphs."""

    def __init__(self) -> None:
        super().__init__()
        # Each graph stores: nodes dict {osm_id: (x, n)}, edges list [(u, v, cost, dist, tunnel)]
        self.tram_nodes: dict[int, tuple[float, float]] = {}
        self.tram_edges: list[tuple[int, int, float, float, bool]] = []

        self.rail_nodes: dict[int, tuple[float, float]] = {}
        self.rail_edges: list[tuple[int, int, float, float, bool]] = []

        self.road_nodes: dict[int, tuple[float, float]] = {}
        self.road_edges: list[tuple[int, int, float, float, bool]] = []

    def way(self, w: osmium.osm.Way) -> None:
        if len(w.nodes) < 2:
            return
        tags = w.tags
        rw = tags.get('railway')
        hw = tags.get('highway')
        if rw not in ('tram', 'rail') and not hw:
            return

        # Quick check using first valid node before building full coordinate list
        pts: list[tuple[int, float, float]] = []
        any_city = False
        any_rail = False
        for nd in w.nodes:
            if not nd.location.valid():
                continue
            lat = nd.location.lat
            lon = nd.location.lon
            if _in_bbox(lat, lon, RAIL_BBOX):
                any_rail = True
                if _in_bbox(lat, lon, CITY_BBOX):
                    any_city = True
            pts.append((nd.ref, lon, lat))

        if len(pts) < 2:
            return

        tunnel = tags.get('tunnel', 'no') not in ('no', 'false', '0', '')

        # 1. Tram graph (OpenRailwayMap railway=tram)
        if rw == 'tram' and any_city:
            svc = tags.get('service', '')
            mult = 4.0 if svc in ('yard', 'siding', 'spur', 'crossover') else 1.0
            oneway = tags.get('oneway', '')
            rev_mult = 1.8 if oneway in ('yes', '1', 'true') else 1.0
            fwd_mult = 1.8 if oneway == '-1' else 1.0
            self._add_polyline(self.tram_nodes, self.tram_edges, pts, mult * fwd_mult, mult * rev_mult, tunnel)

        # 2. Rail graph (OpenRailwayMap railway=rail)
        if rw == 'rail' and any_rail:
            if tags.get('gauge') in ('600', '760', '1000'):
                return  # skip narrow-gauge heritage/park railways
            svc = tags.get('service', '')
            usage = tags.get('usage', '')
            if svc in ('yard', 'siding', 'spur', 'crossover'):
                mult = 5.0
            elif usage in ('industrial', 'military', 'tourism'):
                mult = 4.0
            else:
                mult = 1.0
            self._add_polyline(self.rail_nodes, self.rail_edges, pts, mult, mult, tunnel)

        # 3. Road graph (drivable highways for buses & trolleybuses)
        if hw and any_city:
            bus_ok = tags.get('bus') in ('yes', 'designated', 'official') or tags.get('psv') in ('yes', 'designated', 'official')
            if hw in ROAD_TIER1:
                tier = 1.0
            elif hw in ROAD_TIER2:
                tier = 1.05
            elif hw in ROAD_TIER3:
                svc = tags.get('service', '')
                if svc in ('parking_aisle', 'driveway', 'private') and not bus_ok:
                    return
                tier = 1.45 if bus_ok else 1.8
            elif hw in ('pedestrian', 'track') and bus_ok:
                tier = 1.15
            else:
                return

            if not bus_ok and (tags.get('access') in ('private', 'no') or tags.get('motor_vehicle') in ('private', 'no')):
                return

            oneway = tags.get('oneway', '')
            contra_bus = tags.get('oneway:bus') == 'no' or tags.get('oneway:psv') == 'no'
            is_oneway_fwd = (
                oneway in ('yes', '1', 'true')
                or tags.get('junction') == 'roundabout'
                or hw in ('motorway', 'motorway_link')
            ) and not contra_bus
            is_oneway_rev = oneway == '-1' and not contra_bus

            fwd_m = tier * (6.0 if is_oneway_rev else 1.0)
            rev_m = tier * (6.0 if is_oneway_fwd else 1.0)
            self._add_polyline(self.road_nodes, self.road_edges, pts, fwd_m, rev_m, tunnel)

    @staticmethod
    def _add_polyline(
        nodes: dict[int, tuple[float, float]],
        edges: list[tuple[int, int, float, float, bool]],
        pts: list[tuple[int, float, float]],
        fwd_mult: float,
        rev_mult: float,
        tunnel: bool,
    ) -> None:
        prev_id, prev_lon, prev_lat = pts[0]
        if prev_id not in nodes:
            nodes[prev_id] = ((prev_lon - LON0) * M_LON, (prev_lat - LAT0) * M_LAT)
        px, pn = nodes[prev_id]
        for nid, lon, lat in pts[1:]:
            if nid not in nodes:
                nodes[nid] = ((lon - LON0) * M_LON, (lat - LAT0) * M_LAT)
            nx, nn = nodes[nid]
            d = math.hypot(nx - px, nn - pn)
            if d > 0.01 and nid != prev_id:
                edges.append((prev_id, nid, d * fwd_mult, d, tunnel))
                edges.append((nid, prev_id, d * rev_mult, d, tunnel))
            prev_id, px, pn = nid, nx, nn


def _compact_graph(nodes_dict: dict[int, tuple[float, float]], edges: list[tuple[int, int, float, float, bool]]) -> dict:
    """Pack OSM node IDs into dense 0..N-1 indices for fast A* and KDTree queries."""
    osm_ids = list(nodes_dict.keys())
    id_to_idx = {oid: i for i, oid in enumerate(osm_ids)}
    coords = np.array([nodes_dict[oid] for oid in osm_ids], dtype=np.float32)
    adj: list[list[tuple[int, float, float, bool]]] = [[] for _ in range(len(osm_ids))]
    for u, v, cost, dist, tunnel in edges:
        ui = id_to_idx[u]
        vi = id_to_idx[v]
        adj[ui].append((vi, cost, dist, tunnel))
    return {'coords': coords, 'adj': adj}


def load_or_build_graphs(geo_dir: str) -> dict[str, dict]:
    cache_path = os.path.join(geo_dir, 'misc', 'routing_graphs.pkl')
    pbf_path = os.path.join(geo_dir, 'osm', 'region.osm.pbf')
    if os.path.exists(cache_path) and os.path.exists(pbf_path):
        if os.path.getmtime(cache_path) >= os.path.getmtime(pbf_path):
            try:
                with open(cache_path, 'rb') as f:
                    data = pickle.load(f)
                if data.get('version') == GRAPH_CACHE_VERSION:
                    log(
                        f"loaded cached routing graphs: tram={len(data['tram']['coords'])} "
                        f"rail={len(data['rail']['coords'])} road={len(data['road']['coords'])} nodes"
                    )
                    return data
            except Exception as e:
                log(f'cache load failed ({e}), rebuilding...')

    t0 = time.time()
    log(f'extracting tram/rail/road routing graphs from {pbf_path}...')
    handler = _OsmGraphExtractor()
    handler.apply_file(pbf_path, locations=True, idx='flex_mem')
    data = {
        'version': GRAPH_CACHE_VERSION,
        'tram': _compact_graph(handler.tram_nodes, handler.tram_edges),
        'rail': _compact_graph(handler.rail_nodes, handler.rail_edges),
        'road': _compact_graph(handler.road_nodes, handler.road_edges),
    }
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    tmp = cache_path + '.part'
    with open(tmp, 'wb') as f:
        pickle.dump(data, f, protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(tmp, cache_path)
    log(
        f"extracted & cached graphs in {time.time() - t0:.1f}s: "
        f"tram={len(data['tram']['coords'])} rail={len(data['rail']['coords'])} road={len(data['road']['coords'])} nodes"
    )
    return data


class Router:
    """Multi-candidate A* router over a compact planar OSM graph."""

    def __init__(self, graph: dict, name: str, max_snap_m: float, k_snap: int, max_detour: float, min_detour_m: float) -> None:
        self.name = name
        self.coords: np.ndarray = graph['coords']  # shape (N, 2) in local (x, n) metres
        self.adj: list[list[tuple[int, float, float, bool]]] = graph['adj']
        self.tree = cKDTree(self.coords)
        self.max_snap_m = max_snap_m
        self.k_snap = k_snap
        self.max_detour = max_detour
        self.min_detour_m = min_detour_m
        self._snap_cache: dict[tuple[float, float], list[tuple[int, float]]] = {}

    def snap(self, x: float, n: float) -> list[tuple[int, float]]:
        key = (round(x, 1), round(n, 1))
        cached = self._snap_cache.get(key)
        if cached is not None:
            return cached
        k = min(self.k_snap, len(self.coords))
        dists, idxs = self.tree.query([x, n], k=k, distance_upper_bound=self.max_snap_m)
        if k == 1:
            dists, idxs = [dists], [idxs]
        out = [(int(i), float(d)) for d, i in zip(dists, idxs) if np.isfinite(d) and i < len(self.coords)]
        self._snap_cache[key] = out
        return out

    def route(self, x0: float, n0: float, x1: float, n1: float) -> tuple[list[tuple[float, float]], list[bool]] | None:
        """Return ([(x, n), ...], [is_tunnel_vertex, ...]) or None if no valid OSM path exists."""
        starts = self.snap(x0, n0)
        goals = self.snap(x1, n1)
        if not starts or not goals:
            return None

        crow = math.hypot(x1 - x0, n1 - n0)
        if crow < 1.0:
            return [(x0, n0), (x1, n1)], [False, False]

        goal_map = {g: d * 1.5 for g, d in goals}
        max_cost = max(self.min_detour_m, crow * self.max_detour) * 2.5
        coords = self.coords
        adj = self.adj

        # Multi-source, multi-target A*
        pq: list[tuple[float, float, int]] = []
        best_g: dict[int, float] = {}
        parent: dict[int, tuple[int, bool]] = {}  # node -> (prev_node, edge_is_tunnel)

        for s, sd in starts:
            g0 = sd * 1.5
            h0 = math.hypot(float(coords[s, 0]) - x1, float(coords[s, 1]) - n1)
            best_g[s] = g0
            heapq.heappush(pq, (g0 + h0, g0, s))

        best_goal: int | None = None
        best_total = float('inf')

        while pq:
            f, g, u = heapq.heappop(pq)
            if f >= best_total or g > max_cost:
                break
            if g > best_g.get(u, float('inf')) + 1e-6:
                continue
            if u in goal_map:
                tot = g + goal_map[u]
                if tot < best_total:
                    best_total = tot
                    best_goal = u
                continue
            for v, cost, _dist, tun in adj[u]:
                ng = g + cost
                if ng < best_g.get(v, float('inf')) and ng <= max_cost:
                    best_g[v] = ng
                    parent[v] = (u, tun)
                    h = math.hypot(float(coords[v, 0]) - x1, float(coords[v, 1]) - n1)
                    heapq.heappush(pq, (ng + h, ng, v))

        if best_goal is None:
            return None

        # Reconstruct node sequence and edge tunnel flags
        path_nodes: list[int] = [best_goal]
        edge_tunnels: list[bool] = []
        cur = best_goal
        while cur in parent:
            prev, tun = parent[cur]
            edge_tunnels.append(tun)
            path_nodes.append(prev)
            cur = prev
        path_nodes.reverse()
        edge_tunnels.reverse()

        pts = [(float(coords[i, 0]), float(coords[i, 1])) for i in path_nodes]
        # Compute real Euclidean path length
        plen = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
        if plen > max(self.min_detour_m, crow * self.max_detour):
            return None

        # Vertex tunnel flag: True if either adjacent edge is a tunnel
        v_tun = [False] * len(pts)
        for i, tun in enumerate(edge_tunnels):
            if tun:
                v_tun[i] = True
                v_tun[i + 1] = True

        # Ensure at least 2 points even if start and goal snapped to the same node
        if len(pts) == 1:
            return [(x0, n0), pts[0], (x1, n1)], [False, False, False]

        return pts, v_tun


def simplify_xy_with_tunnel(
    pts: list[tuple[float, float]],
    tuns: list[bool],
    tol_m: float,
) -> tuple[list[tuple[float, float]], list[bool]]:
    """Simplify polyline while preserving every tunnel/surface portal vertex."""
    if len(pts) <= 2:
        return pts, tuns
    out_pts: list[tuple[float, float]] = []
    out_tuns: list[bool] = []
    i = 0
    while i < len(pts):
        flag = tuns[i]
        j = i + 1
        while j < len(pts) and tuns[j] == flag:
            j += 1
        seg = pts[i:j]
        if len(seg) > 2:
            ls = LineString(seg).simplify(tol_m, preserve_topology=False)
            simp = list(ls.coords)
        else:
            simp = seg
        for p in simp:
            out_pts.append((float(p[0]), float(p[1])))
            out_tuns.append(flag)
        i = j
    return out_pts, out_tuns


def load_height_grid(out_dir: str) -> np.ndarray:
    raw = gzip.open(os.path.join(out_dir, 'height.bin.gz')).read()
    if raw[:4] == b'LBH2':
        n = GH * GW
        z = np.frombuffer(raw, 'u1', n, 4).astype('i4') | (np.frombuffer(raw, 'u1', n, 4 + n).astype('i4') << 8)
        d = ((z >> 1) ^ -(z & 1)).astype('i2').astype('i4')
        return np.cumsum(np.cumsum(d).astype('i2').astype('i4').reshape(GH, GW), axis=1).astype('i2') / 16
    return np.frombuffer(raw, '<i2').reshape(GH, GW) / 16


def sample_height(hg: np.ndarray, x: np.ndarray, n: np.ndarray) -> np.ndarray:
    fx = np.clip((np.asarray(x) - GX0) / CELL, 0, GW - 1.001)
    fn = np.clip((np.asarray(n) - GN0) / CELL, 0, GH - 1.001)
    i, j = fx.astype(int), fn.astype(int)
    a, b = fx - i, fn - j
    return (hg[j, i] * (1 - a) + hg[j, i + 1] * a) * (1 - b) + (hg[j + 1, i] * (1 - a) + hg[j + 1, i + 1] * a) * b


def densify_rail_line(
    pts: list[tuple[float, float]],
    tuns: list[bool],
    hg: np.ndarray,
    limit_box: shapely.Geometry,
    step_m: float = 25.0,
) -> list[list[float]]:
    """Clip a routed rail/tram polyline to city bounds, densify for smooth terrain hugging, and encode [x, z, y, u, ...]."""
    if len(pts) < 2:
        return []
    # Densify BEFORE clipping while carrying each segment's exact tunnel flag
    dense_pts: list[tuple[float, float]] = [pts[0]]
    dense_tun: list[bool] = [tuns[0]]
    for i in range(len(pts) - 1):
        ax, an = pts[i]
        bx, bn = pts[i + 1]
        seg_tun = bool(tuns[i] and tuns[i + 1])
        d = math.hypot(bx - ax, bn - an)
        if d > step_m:
            k = max(2, int(math.ceil(d / step_m)))
            for m in range(1, k):
                t = m / k
                dense_pts.append((ax + (bx - ax) * t, an + (bn - an) * t))
                dense_tun.append(seg_tun)
        dense_pts.append((bx, bn))
        dense_tun.append(bool(tuns[i + 1]))

    # Keep contiguous runs inside limit_box
    minx, miny, maxx, maxy = limit_box.bounds
    runs: list[tuple[list[tuple[float, float]], list[bool]]] = []
    cur_p: list[tuple[float, float]] = []
    cur_t: list[bool] = []
    for p, tf in zip(dense_pts, dense_tun):
        inside = minx <= p[0] <= maxx and miny <= p[1] <= maxy
        if inside:
            cur_p.append(p)
            cur_t.append(tf)
        else:
            if len(cur_p) >= 2:
                runs.append((cur_p, cur_t))
            cur_p, cur_t = [], []
    if len(cur_p) >= 2:
        runs.append((cur_p, cur_t))

    encoded: list[list[float]] = []
    for rp, rt in runs:
        arr = np.asarray(rp, dtype=np.float64)
        if LineString(arr).length < 40:
            continue
        yy = ndimage.gaussian_filter1d(sample_height(hg, arr[:, 0], arr[:, 1]) + 0.4, 1.2, mode='nearest')
        uu = np.asarray(rt, dtype=int)
        flat = [
            round(float(val), 1)
            for row in zip(arr[:, 0], -arr[:, 1], yy, uu)
            for val in row
        ]
        encoded.append(flat)
    return encoded


def parse_gtfs_stop_sequences(zip_path: str) -> tuple[dict, dict, dict, dict]:
    """Read routes, stops, trips, and ordered stop_id sequences per trip from a GTFS zip."""
    with zipfile.ZipFile(zip_path) as z:
        def rd(name: str):
            return csv.DictReader(io.TextIOWrapper(z.open(name), 'utf-8-sig'))

        routes = {r['route_id']: r for r in rd('routes.txt')}
        stops: dict[str, tuple[str, float, float, float, float]] = {}
        for s in rd('stops.txt'):
            lat = float(s['stop_lat'])
            lon = float(s['stop_lon'])
            x, n = fwd(lon, lat)
            stops[s['stop_id']] = (s.get('stop_name', ''), lat, lon, float(x), float(n))
        trips = {t['trip_id']: t for t in rd('trips.txt')}

        # Fast line scan for stop_times.txt
        trip_seq: dict[str, list[tuple[int, str]]] = collections.defaultdict(list)
        with io.TextIOWrapper(z.open('stop_times.txt'), 'utf-8-sig') as f:
            header = f.readline().rstrip('\r\n').split(',')
            i_trip = header.index('trip_id')
            i_stop = header.index('stop_id')
            i_seq = header.index('stop_sequence')
            for line in f:
                parts = line.rstrip('\r\n').split(',')
                if len(parts) <= max(i_trip, i_stop, i_seq):
                    continue
                tid = parts[i_trip]
                if tid in trips:
                    trip_seq[tid].append((int(parts[i_seq]), parts[i_stop]))

        ordered: dict[str, list[str]] = {}
        for tid, seq in trip_seq.items():
            if len(seq) >= 2:
                seq.sort()
                ordered[tid] = [sid for _, sid in seq]

    return routes, stops, trips, ordered


def main() -> None:
    if len(sys.argv) < 3:
        sys.exit('usage: transit_routes.py <G> <OUT>')
    geo_dir, out_dir = sys.argv[1], sys.argv[2]
    t_start = time.time()

    graphs = load_or_build_graphs(geo_dir)
    tram_router = Router(graphs['tram'], 'tram', max_snap_m=120.0, k_snap=5, max_detour=3.5, min_detour_m=600.0)
    rail_router = Router(graphs['rail'], 'rail', max_snap_m=300.0, k_snap=6, max_detour=6.5, min_detour_m=2000.0)
    road_router = Router(graphs['road'], 'road', max_snap_m=120.0, k_snap=5, max_detour=3.8, min_detour_m=600.0)

    hg = load_height_grid(out_dir)
    limit_box = box(X0 - 2000, N0 - 2000, X1 + 2000, N1 + 2000)

    transit_paths: dict[str, dict[str, list[float]]] = {'tram': {}, 'road': {}, 'rail': {}}
    shapes_rail: dict[str, dict] = {}
    shapes_bus: dict[str, list[list[int]]] = {}

    # ------------------------------------------------------------------
    # 1. DPB GTFS (trams, trolleybuses, buses)
    # ------------------------------------------------------------------
    dpb_zip = os.path.join(geo_dir, 'misc', 'gtfs_0.zip')
    if not os.path.exists(dpb_zip):
        sys.exit(f'missing DPB GTFS zip: {dpb_zip}')
    dpb_routes, dpb_stops, dpb_trips, dpb_ordered = parse_gtfs_stop_sequences(dpb_zip)

    # Collect unique consecutive stop pairs by mode (tram vs road) + canonical stop patterns per route+dir
    dpb_pairs: dict[str, set[tuple[str, str]]] = {'tram': set(), 'road': set()}
    route_dir_patterns: dict[tuple[str, int], collections.Counter] = collections.defaultdict(collections.Counter)

    for tid, sids in dpb_ordered.items():
        tr = dpb_trips[tid]
        rid = tr['route_id']
        r = dpb_routes.get(rid)
        if not r:
            continue
        rtype = int(r.get('route_type') or 3)
        mode = 'tram' if rtype == 0 else 'road'
        d = int(tr.get('direction_id') or 0)
        route_dir_patterns[(rid, d)][tuple(sids)] += 1
        for a, b in zip(sids[:-1], sids[1:]):
            if a != b and a in dpb_stops and b in dpb_stops:
                dpb_pairs[mode].add((a, b))

    # Route all DPB tram and road consecutive stop pairs
    dpb_routed_xy: dict[tuple[str, str, str], tuple[list[tuple[float, float]], list[bool]]] = {}
    stats = {}
    for mode, router in [('tram', tram_router), ('road', road_router)]:
        pairs = sorted(dpb_pairs[mode])
        matched = 0
        tunnel_segs = 0
        for a, b in pairs:
            _, lat0, lon0, x0, n0 = dpb_stops[a]
            _, lat1, lon1, x1, n1 = dpb_stops[b]
            res = router.route(x0, n0, x1, n1)
            if res is not None:
                pts, tuns = res
                matched += 1
                if any(tuns):
                    tunnel_segs += 1
            else:
                pts, tuns = [(x0, n0), (x1, n1)], [False, False]
            dpb_routed_xy[(mode, a, b)] = (pts, tuns)
            # Store simplified [lat, lon, ...] in transit-paths.json.gz
            simp_pts, _ = simplify_xy_with_tunnel(pts, tuns, tol_m=1.8 if mode == 'tram' else 2.2)
            flat_ll: list[float] = []
            for px, pn in simp_pts:
                lo, la = inv(px, pn)
                flat_ll.append(round(float(la), 5))
                flat_ll.append(round(float(lo), 5))
            transit_paths[mode][f'{a}>{b}'] = flat_ll
        pct = 100.0 * matched / max(1, len(pairs))
        stats[mode] = (matched, len(pairs), pct)
        log(f'DPB {mode}: routed {matched}/{len(pairs)} stop pairs ({pct:.1f}% OSM match, {tunnel_segs} tunnel pairs)')

    # Build DPB shapes.json entries (trams in rail{}, buses/trolleybuses in bus{})
    bus_seen: dict[tuple[str, int], list[LineString]] = collections.defaultdict(list)
    tram_seen: dict[str, list[LineString]] = collections.defaultdict(list)

    for (rid, d), counter in sorted(route_dir_patterns.items()):
        r = dpb_routes[rid]
        rtype = int(r.get('route_type') or 3)
        mode = 'tram' if rtype == 0 else 'road'
        rname = r.get('route_short_name') or r.get('route_long_name') or rid

        # Top 2 most frequent patterns per route+direction (covers main branch + major variant)
        for pattern, _cnt in counter.most_common(2):
            full_pts: list[tuple[float, float]] = []
            full_tuns: list[bool] = []
            for a, b in zip(pattern[:-1], pattern[1:]):
                seg = dpb_routed_xy.get((mode, a, b))
                if not seg:
                    continue
                pts, tuns = seg
                if full_pts:
                    full_pts.extend(pts[1:])
                    full_tuns.extend(tuns[1:])
                else:
                    full_pts.extend(pts)
                    full_tuns.extend(tuns)
            if len(full_pts) < 2:
                continue

            if mode == 'tram':
                simp_pts, simp_tuns = simplify_xy_with_tunnel(full_pts, full_tuns, tol_m=1.5)
                ls = LineString(simp_pts)
                if any(ls.hausdorff_distance(o) < 35 for o in tram_seen[rid]):
                    continue
                tram_seen[rid].append(ls)
                col = '#' + r['route_color'] if re.fullmatch(r'[0-9A-Fa-f]{6}', r.get('route_color') or '') else '#E31E24'
                entry = shapes_rail.setdefault(
                    rid,
                    {'color': col, 'name': r.get('route_long_name') or rname, 'type': 'lightrail', 'lines': []},
                )
                entry['lines'].extend(densify_rail_line(simp_pts, simp_tuns, hg, limit_box, step_m=22.0))
            else:
                ls_raw = LineString(full_pts)
                clipped = shapely.intersection(ls_raw, limit_box)
                for p in shapely.get_parts(clipped):
                    if p.geom_type != 'LineString' or p.length < 80:
                        continue
                    g = p.simplify(2.5, preserve_topology=False)
                    if any(g.hausdorff_distance(o) < 40 for o in bus_seen[(rname, d)]) or len(bus_seen[(rname, d)]) >= 3:
                        continue
                    bus_seen[(rname, d)].append(g)
                    coords = shapely.get_coordinates(g)
                    flat_b: list[int] = [d]
                    for cx, cy in coords:
                        flat_b.extend([int(round(cx)), int(round(-cy)), -1])
                    shapes_bus.setdefault(rname, []).append(flat_b)

    # ------------------------------------------------------------------
    # 2. ŽSR Slovak Railways GTFS (commuter/regional/express trains)
    # ------------------------------------------------------------------
    zsr_zip = ensure_zsr_gtfs(os.path.join(geo_dir, 'misc', 'gtfs_zsr.zip'))
    if zsr_zip:
        _zsr_routes, zsr_stops, _zsr_trips, zsr_ordered = parse_gtfs_stop_sequences(zsr_zip)

        def in_ba(sid: str) -> bool:
            s = zsr_stops.get(sid)
            if not s:
                return False
            _, lat, lon, _, _ = s
            return S <= lat <= N and W <= lon <= E

        zsr_pairs: set[tuple[str, str]] = set()
        for sids in zsr_ordered.values():
            if not any(in_ba(s) for s in sids):
                continue
            for a, b in zip(sids[:-1], sids[1:]):
                if a != b and (in_ba(a) or in_ba(b)) and a in zsr_stops and b in zsr_stops:
                    zsr_pairs.add((a, b))

        # Route each ŽSR stop pair along OSM railway=rail.
        # For cross-border stops outside the Slovakia PBF (e.g. Wien Hbf, Bruck/Leitha, Břeclav),
        # route within the PBF to the nearest border rail node and append the tail outside city bounds.
        zsr_matched = 0
        zsr_tunnel = 0
        zsr_corridor_lines: list[tuple[list[tuple[float, float]], list[bool]]] = []

        for a, b in sorted(zsr_pairs):
            _, lat0, lon0, x0, n0 = zsr_stops[a]
            _, lat1, lon1, x1, n1 = zsr_stops[b]

            res = rail_router.route(x0, n0, x1, n1)
            if res is None:
                # If one endpoint is across the border outside the Slovakia PBF (e.g. Wien Hbf, Břeclav, Marchegg, Rajka),
                # route along real Slovak rail tracks to the nearest border rail node and append the tail outside city bounds.
                in0 = bool(rail_router.snap(x0, n0))
                in1 = bool(rail_router.snap(x1, n1))
                if in0 != in1:
                    ox, on = (x1, n1) if not in1 else (x0, n0)
                    ix, in_ = (x0, n0) if not in1 else (x1, n1)
                    # Query nearest rail node along the vector toward the cross-border station
                    best_sub = None
                    for frac in (0.85, 0.65, 0.45):
                        bx = ix + (ox - ix) * frac
                        bn = in_ + (on - in_) * frac
                        _, idx = rail_router.tree.query([bx, bn], k=1)
                        if idx < len(rail_router.coords):
                            rx, rn = float(rail_router.coords[idx, 0]), float(rail_router.coords[idx, 1])
                            sub = rail_router.route(ix, in_, rx, rn) if not in1 else rail_router.route(rx, rn, ix, in_)
                            if sub is not None:
                                best_sub = sub
                                break
                    if best_sub is not None:
                        spts, stuns = best_sub
                        if not in1:
                            res = (spts + [(ox, on)], stuns + [False])
                        else:
                            res = ([(ox, on)] + spts, [False] + stuns)

            if res is not None:
                pts, tuns = res
                zsr_matched += 1
                if any(tuns):
                    zsr_tunnel += 1
            else:
                pts, tuns = [(x0, n0), (x1, n1)], [False, False]

            zsr_corridor_lines.append((pts, tuns))

            simp_pts, _ = simplify_xy_with_tunnel(pts, tuns, tol_m=3.0)
            flat_ll = []
            for px, pn in simp_pts:
                lo, la = inv(px, pn)
                flat_ll.append(round(float(la), 5))
                flat_ll.append(round(float(lo), 5))
            transit_paths['rail'][f'{a}>{b}'] = flat_ll

        pct = 100.0 * zsr_matched / max(1, len(zsr_pairs))
        stats['rail'] = (zsr_matched, len(zsr_pairs), pct)
        log(f'ŽSR rail: routed {zsr_matched}/{len(zsr_pairs)} stop pairs ({pct:.1f}% OSM match, {zsr_tunnel} tunnel pairs)')

        # Deduplicate Bratislava rail corridor polylines for shapes.json['rail']['zsr']
        rail_entry = {'color': '#cc1f2f', 'name': 'Slovak Railways (ŽSR)', 'type': 'commuter', 'lines': []}
        covered_buf = shapely.GeometryCollection()
        clipped_candidates: list[tuple[float, list[tuple[float, float]], list[bool], LineString]] = []
        for pts, tuns in zsr_corridor_lines:
            simp_pts, simp_tuns = simplify_xy_with_tunnel(pts, tuns, tol_m=3.0)
            ls = LineString(simp_pts)
            if not ls.intersects(limit_box):
                continue
            clipped_candidates.append((ls.length, simp_pts, simp_tuns, ls))

        clipped_candidates.sort(key=lambda t: -t[0])
        for _length, simp_pts, simp_tuns, ls in clipped_candidates:
            clip = shapely.intersection(ls, limit_box)
            if clip.is_empty or clip.length < 80:
                continue
            if not covered_buf.is_empty:
                rem = shapely.difference(clip, covered_buf)
                if rem.length < 180:
                    continue
            covered_buf = shapely.union(covered_buf, clip.buffer(25.0, quad_segs=2))
            rail_entry['lines'].extend(densify_rail_line(simp_pts, simp_tuns, hg, limit_box, step_m=30.0))

        if rail_entry['lines']:
            shapes_rail['zsr'] = rail_entry
            log(f"ŽSR shapes: {len(rail_entry['lines'])} deduplicated railway corridor lines")

    # ------------------------------------------------------------------
    # 3. Write shapes.json, shapes.json.gz, and transit-paths.json.gz
    # ------------------------------------------------------------------
    shapes_obj = {'rail': shapes_rail, 'bus': shapes_bus}
    shapes_raw = json.dumps(shapes_obj, separators=(',', ':')).encode('utf-8')
    shapes_gz = gzip.compress(shapes_raw, compresslevel=9, mtime=0)
    with open(os.path.join(out_dir, 'shapes.json'), 'wb') as f:
        f.write(shapes_raw)
    with open(os.path.join(out_dir, 'shapes.json.gz'), 'wb') as f:
        f.write(shapes_gz)

    paths_raw = json.dumps(transit_paths, separators=(',', ':')).encode('utf-8')
    paths_gz = gzip.compress(paths_raw, compresslevel=9, mtime=0)
    with open(os.path.join(out_dir, 'transit-paths.json.gz'), 'wb') as f:
        f.write(paths_gz)

    # Count tunnel vertices in shapes.json to verify Tunel pod hradom & rail tunnels
    tram_tun_pts = sum(
        sum(1 for i in range(3, len(ln), 4) if ln[i] == 1)
        for rid, r in shapes_rail.items() if r['type'] == 'lightrail'
        for ln in r['lines']
    )
    rail_tun_pts = sum(
        sum(1 for i in range(3, len(ln), 4) if ln[i] == 1)
        for rid, r in shapes_rail.items() if r['type'] == 'commuter'
        for ln in r['lines']
    )

    log(
        f'wrote shapes.json.gz ({len(shapes_gz) / 1024:.1f} KB; {len(shapes_rail)} rail routes, {len(shapes_bus)} bus routes; '
        f'tunnel verts: tram={tram_tun_pts}, rail={rail_tun_pts}) and '
        f'transit-paths.json.gz ({len(paths_gz) / 1024:.1f} KB; '
        f"tram={len(transit_paths['tram'])}, road={len(transit_paths['road'])}, rail={len(transit_paths['rail'])} pairs) "
        f'in {time.time() - t_start:.1f}s'
    )


if __name__ == '__main__':
    main()
