"""Architectural 3D models for Bratislava monuments that lack OSM building:part detail.

Loaded optionally by tools/bake/bake.py when present for the active city.
Coordinate frame: (x east, y north, z elevation in metres).
"""
import math
import re
import numpy as np
import shapely
import mapbox_earcut as earcut


def _prism_frustum(c0, r0, z0, c1, r1, z1, sides=16, rot=0.0, cap_bot=True, cap_top=True):
    """Build a tapered prism/cylinder/frustum from (c0, r0, z0) to (c1, r1, z1).
    r0/r1 may be a scalar radius or a (rx, ry) tuple."""
    rx0, ry0 = (r0, r0) if isinstance(r0, (int, float)) else r0
    rx1, ry1 = (r1, r1) if isinstance(r1, (int, float)) else r1
    ang = np.linspace(0, 2 * math.pi, sides, endpoint=False) + rot
    ca, sa = np.cos(ang), np.sin(ang)
    bot = np.column_stack([c0[0] + rx0 * ca, c0[1] + ry0 * sa, np.full(sides, z0)])
    top = np.column_stack([c1[0] + rx1 * ca, c1[1] + ry1 * sa, np.full(sides, z1)])
    V = [bot, top]
    I = []
    j = (np.arange(sides) + 1) % sides
    a = np.arange(sides)
    I.append(np.column_stack([a, j, sides + a, j, sides + j, sides + a]))
    n = 2 * sides
    if cap_top and max(rx1, ry1) > 0.05:
        V.append(np.array([[c1[0], c1[1], z1]]))
        V.append(top)
        c_idx = n
        ring = n + 1 + a
        ring_j = n + 1 + j
        I.append(np.column_stack([np.full(sides, c_idx), ring, ring_j]))
        n += 1 + sides
    if cap_bot and max(rx0, ry0) > 0.05:
        V.append(np.array([[c0[0], c0[1], z0]]))
        V.append(bot)
        c_idx = n
        ring = n + 1 + a
        ring_j = n + 1 + j
        I.append(np.column_stack([np.full(sides, c_idx), ring_j, ring]))
        n += 1 + sides
    return np.concatenate(V), np.concatenate([x.reshape(-1) for x in I])


def _box_beam(p0, p1, w, d):
    """Build a rectangular tilted structural strut from 3D point p0 to p1 with cross-section (w, d)."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    axis = p1 - p0
    L = np.linalg.norm(axis)
    if L < 1e-3:
        return None
    u = axis / L
    # horizontal perpendiculars
    ref = np.array([1.0, 0.0, 0.0]) if abs(u[0]) < 0.8 else np.array([0.0, 1.0, 0.0])
    s1 = np.cross(u, ref)
    s1 /= np.linalg.norm(s1)
    s2 = np.cross(u, s1)
    hw, hd = w * 0.5, d * 0.5
    offs = [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]
    bot = np.array([p0 + ox * s1 + oy * s2 for ox, oy in offs])
    top = np.array([p1 + ox * s1 + oy * s2 for ox, oy in offs])
    V = np.vstack([bot, top])
    I = []
    for k in range(4):
        j = (k + 1) % 4
        I += [k, j, 4 + k, j, 4 + j, 4 + k]
    I += [4, 5, 6, 4, 6, 7, 0, 2, 1, 0, 3, 2]
    return V, np.array(I)


def _extrude_poly(p, z0, z1, below=3.0):
    ext = [np.asarray(shapely.geometry.polygon.orient(p).exterior.coords)[:-1, :2]]
    V, I, n = [], [], 0
    for r in ext:
        k = len(r)
        V.append(np.column_stack([r, np.full(k, z0 - below)]))
        V.append(np.column_stack([r, np.full(k, z1)]))
        j = (np.arange(k) + 1) % k
        a = np.arange(k)
        I.append(np.column_stack([n + a, n + j, n + k + a, n + j, n + k + j, n + k + a]))
        n += 2 * k
    v = np.concatenate(ext)
    t = earcut.triangulate_float64(v, np.cumsum([len(r) for r in ext]).astype('u4')).reshape(-1, 3)
    if len(t):
        A = v[t]
        cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0])
        t = np.where((cr < 0)[:, None], t[:, ::-1], t)
        V.append(np.column_stack([v, np.full(len(v), z1)]))
        I.append(t + n)
    return np.concatenate(V), np.concatenate([x.reshape(-1) for x in I])


def _emit_ufo(emit, x, n, z0, STY):
    """Most SNP / UFO observation tower: leaning A-frame pylon + saucer restaurant + lookout deck."""
    lean_y = -24.0  # leans south over Petrzalka
    top_xy = (x, n + lean_y)
    # Two inclined A-frame legs from east/west abutments up to the saucer underside
    for dx in (-14.5, 14.5):
        res = _box_beam((x + dx, n, z0 - 4.0), (x + dx * 0.24, n + lean_y, z0 + 82.0), 3.6, 5.2)
        if res is not None:
            emit(res[0], res[1], z0, z0 + 82.0, STY['structure'], 9, 0.4)
    # Cross-brace near bridge deck level
    res = _box_beam((x - 13.0, n - 3.5, z0 + 13.0), (x + 13.0, n - 3.5, z0 + 13.0), 2.4, 3.0)
    if res is not None:
        emit(res[0], res[1], z0, z0 + 16.0, STY['structure'], 9, 0.4)
    # Saucer lower cone (80m -> 84.5m, r=6 -> 16m)
    v, i = _prism_frustum(top_xy, 6.0, z0 + 79.5, top_xy, 16.0, z0 + 84.5, sides=24)
    emit(v, i, z0, z0 + 85.0, STY['structure'], 9, 0.5)
    # Glass restaurant ring (84.5m -> 87.5m, r=16m)
    v, i = _prism_frustum(top_xy, 16.0, z0 + 84.5, top_xy, 15.8, z0 + 87.5, sides=24)
    emit(v, i, z0, z0 + 88.0, STY['glass'], 2, 0.5)
    # Saucer upper dome/roof (87.5m -> 90.5m, r=15.8 -> 9m)
    v, i = _prism_frustum(top_xy, 15.8, z0 + 87.5, top_xy, 9.0, z0 + 90.5, sides=24)
    emit(v, i, z0, z0 + 91.0, STY['structure'], 9, 0.5)
    # Open observation deck & central elevator cap (90.5m -> 95m)
    v, i = _prism_frustum(top_xy, 9.2, z0 + 90.5, top_xy, 7.5, z0 + 92.2, sides=20)
    emit(v, i, z0, z0 + 92.5, STY['structure'], 9, 0.5)
    v, i = _prism_frustum(top_xy, 2.2, z0 + 92.0, top_xy, 0.3, z0 + 95.5, sides=12)
    emit(v, i, z0, z0 + 95.5, STY['structure'], 9, 0.5)


def _emit_kamzik(emit, x, n, z0, STY):
    """Kamzik TV Tower (194m): concrete shaft, iconic double-pyramid pod, and red/white antenna mast."""
    c = (x, n)
    rot = math.pi / 4.0
    # Base plinth (0 -> 10m)
    v, i = _prism_frustum(c, 11.0, z0 - 4.0, c, 9.5, z0 + 10.0, sides=4, rot=rot)
    emit(v, i, z0, z0 + 10.0, STY['concrete'], 9, 0.3)
    # Tapered square concrete shaft (10 -> 62m)
    v, i = _prism_frustum(c, 7.2, z0 + 10.0, c, 5.8, z0 + 62.0, sides=4, rot=rot)
    emit(v, i, z0, z0 + 62.0, STY['structure'], 9, 0.3)
    # Lower flaring pyramid of the observation pod (62 -> 75m)
    v, i = _prism_frustum(c, 5.8, z0 + 62.0, c, 15.0, z0 + 75.0, sides=4, rot=rot)
    emit(v, i, z0, z0 + 75.0, STY['structure'], 9, 0.4)
    # Glass observation & restaurant band (75 -> 81m)
    v, i = _prism_frustum(c, 15.0, z0 + 75.0, c, 15.0, z0 + 81.0, sides=4, rot=rot)
    emit(v, i, z0, z0 + 81.0, STY['glass'], 2, 0.5)
    # Upper tapering pyramid of the pod (81 -> 95m)
    v, i = _prism_frustum(c, 15.0, z0 + 81.0, c, 5.5, z0 + 95.0, sides=4, rot=rot)
    emit(v, i, z0, z0 + 95.0, STY['structure'], 9, 0.4)
    # Upper technical cabin (95 -> 108m)
    v, i = _prism_frustum(c, 5.5, z0 + 95.0, c, 4.2, z0 + 108.0, sides=8, rot=0.0)
    emit(v, i, z0, z0 + 108.0, STY['structure'], 9, 0.4)
    # Tall broadcast antenna mast (108 -> 194m, aviation glow tint=6)
    v, i = _prism_frustum(c, 2.2, z0 + 108.0, c, 1.4, z0 + 152.0, sides=10)
    emit(v, i, z0, z0 + 194.0, STY['structure'], 6, 0.5)
    v, i = _prism_frustum(c, 1.3, z0 + 152.0, c, 0.35, z0 + 194.0, sides=8)
    emit(v, i, z0, z0 + 194.0, STY['structure'], 6, 0.5)


def _emit_blue_church(emit, x, n, z0, g, STY):
    """Church of St. Elizabeth (Blue Church): Art Nouveau nave + 36.8m cylindrical bell tower."""
    # Main nave extruded to 11.5m + pitched/barrel crown to 16m
    p = max(shapely.get_parts(g), key=lambda q: q.area)
    v, i = _extrude_poly(p, z0, z0 + 11.5, below=3.5)
    emit(v, i, z0, z0 + 16.0, STY['civic'], 2, 0.3)
    # Steep Art Nouveau roof crown along OBB
    r = shapely.minimum_rotated_rectangle(p)
    if r.geom_type == 'Polygon':
        c = np.asarray(shapely.geometry.polygon.orient(r).exterior.coords)[:4, :2]
        a, b = np.hypot(*(c[1] - c[0])), np.hypot(*(c[2] - c[1]))
        if a < b:
            c = np.roll(c, -1, axis=0)
        m1, m2 = (c[1] + c[2]) / 2, (c[3] + c[0]) / 2
        d = m2 - m1
        m1, m2 = m1 + d * 0.14, m2 - d * 0.14
        V = np.array([[*q, z0 + 11.3] for q in c] + [[*m1, z0 + 16.2], [*m2, z0 + 16.2]])
        I = np.array([0, 1, 4, 0, 4, 5, 2, 3, 5, 2, 5, 4, 1, 2, 4, 3, 0, 5])
        emit(V, I, z0, z0 + 16.2, STY['civic'], 2, 0.6)
    # Cylindrical bell tower on the west/northwest end (36.8m total height)
    tx, ty = x - 9.0, n + 3.0
    v, i = _prism_frustum((tx, ty), 3.6, z0 - 3.0, (tx, ty), 3.4, z0 + 27.0, sides=16)
    emit(v, i, z0, z0 + 36.8, STY['civic'], 2, 0.3)
    # Domed spire + lantern (27 -> 36.8m)
    v, i = _prism_frustum((tx, ty), 3.6, z0 + 27.0, (tx, ty), 2.1, z0 + 31.5, sides=16)
    emit(v, i, z0, z0 + 36.8, STY['civic'], 2, 0.5)
    v, i = _prism_frustum((tx, ty), 2.1, z0 + 31.5, (tx, ty), 0.25, z0 + 36.8, sides=12)
    emit(v, i, z0, z0 + 36.8, STY['civic'], 2, 0.5)


def _emit_michalska(emit, x, n, z0, g, STY):
    """Michael's Gate Tower (Michalska veza, 51m): square medieval base, octagonal belfry, green copper baroque spire."""
    c = (x, n)
    # Square base (0 -> 28m)
    p = max(shapely.get_parts(g), key=lambda q: q.area)
    v, i = _extrude_poly(p, z0, z0 + 28.0, below=3.5)
    emit(v, i, z0, z0 + 51.0, STY['stone'], 9, 0.4)
    # Octagonal upper gallery/belfry (28 -> 38m)
    v, i = _prism_frustum(c, 4.4, z0 + 28.0, c, 4.2, z0 + 38.0, sides=8, rot=math.pi / 8)
    emit(v, i, z0, z0 + 51.0, STY['stone'], 9, 0.4)
    # Baroque copper-patina onion dome & tiered spire (38 -> 51m, tint=5 green patina)
    v, i = _prism_frustum(c, 4.5, z0 + 38.0, c, 2.2, z0 + 42.5, sides=8, rot=math.pi / 8)
    emit(v, i, z0, z0 + 51.0, STY['civic'], 5, 0.5)
    v, i = _prism_frustum(c, 2.6, z0 + 42.5, c, 1.4, z0 + 46.0, sides=8, rot=math.pi / 8)
    emit(v, i, z0, z0 + 51.0, STY['civic'], 5, 0.5)
    v, i = _prism_frustum(c, 1.4, z0 + 46.0, c, 0.15, z0 + 51.0, sides=8, rot=math.pi / 8)
    emit(v, i, z0, z0 + 51.0, STY['civic'], 5, 0.5)


def handle_monument(emit, nm, x, n, z0, h, area, g, STY):
    """If this building is one of Bratislava's custom procedural monuments, emit its geometry and return True.
    Return 'skip' to suppress auxiliary flat footprints (like UFO's separate leg boxes). Otherwise return False."""
    nm_l = (nm or '').lower()
    # Most SNP / UFO main footprint and its two flanking flat pylon leg boxes
    if math.hypot(x - (-366.0), n - (-771.0)) < 35.0 and h > 55.0:
        if 'ufo' in nm_l or area > 200:
            _emit_ufo(emit, -366.0, -771.0, z0, STY)
            return True
        return 'skip'
    # Kamzik TV Tower
    if re.search(r'kamz[ií]k', nm_l) and h > 100.0:
        _emit_kamzik(emit, x, n, z0, STY)
        return True
    # Blue Church (Kostol svatej Alzbety, Bezrucova St, near (539, -50))
    if math.hypot(x - 539.0, n - (-50.0)) < 25.0 and area > 200:
        _emit_blue_church(emit, x, n, z0, g, STY)
        return True
    # Michalska veza (51m tower)
    if ('michalsk' in nm_l and h > 35.0) or (math.hypot(x - (-204.0), n - 148.0) < 15.0 and h > 35.0):
        _emit_michalska(emit, x, n, z0, g, STY)
        return True
    return False
