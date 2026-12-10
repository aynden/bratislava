import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { defineAdapter, bearing, csv, distM, localDate, localOffsetMs } from '../../../../server/src/core/adapter.ts';
import { tilesDir } from '../../../../server/src/core/load.ts';
import { inBounds, type Basis, type Entity, type EntityKind } from '../../../../shared/model.ts';

const GTFS_URL = 'https://www.arcgis.com/sharing/rest/content/items/aba12fd2cbac4843bc7406151bc66106/data';
const MAX_VEHICLES = 320;

export interface TransitPaths {
  tram: Record<string, number[]>;
  road: Record<string, number[]>;
  rail: Record<string, number[]>;
}

let transitPathsLoaded = false;
let transitPathsCache: TransitPaths | null = null;

/** Load baked OSM-routed per-stop-pair polylines from `<tilesDir>/transit-paths.json.gz` (cached; null if absent). */
export function loadTransitPaths(): TransitPaths | null {
  if (transitPathsLoaded) return transitPathsCache;
  transitPathsLoaded = true;
  try {
    const p = join(tilesDir(), 'transit-paths.json.gz');
    if (!existsSync(p)) return null;
    const raw = gunzipSync(readFileSync(p)).toString('utf8');
    transitPathsCache = JSON.parse(raw) as TransitPaths;
  } catch {
    transitPathsCache = null;
  }
  return transitPathsCache;
}

interface RouteInfo { id: string; short: string; type: number; color: string }
interface StopInfo { id: string; code: string; name: string; lat: number; lon: number }
interface ActiveTrip {
  tripId: string;
  routeId: string;
  headsign: string;
  dir: number;
  stops: number[]; // indices into StopInfo[]
  times: number[]; // seconds since service-day 00:00
}
interface HubStation {
  code: string;
  name: string;
  lat: number;
  lon: number;
  stopIndices: number[];
  lines: string[];
  colors: string[];
  modes: string[];
  hasTram: boolean;
}
interface ScheduleCache {
  fetchedAt: number;
  dayKey: string;
  routes: Map<string, RouteInfo>;
  stops: StopInfo[];
  stopIndexById: Map<string, number>;
  todayTrips: ActiveTrip[];
  prevTrips: ActiveTrip[];
  hubs: Map<string, HubStation>;
}

let rawZipCache: { at: number; zip: Buffer } | undefined;
let schedCache: ScheduleCache | undefined;

const GTFS_FILES = ['routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt'];

/** Shift a YYYY-MM-DD calendar date by `days` using UTC calendar math (DST-safe). */
export function shiftIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Deduplicate routes by short name and return parallel sorted `lines` and `colors` arrays (1-to-1 indexed). */
export function stationLineBadges(
  routes: { short: string; color: string; type?: number }[],
  max = 14,
): { lines: string[]; colors: string[] } {
  const byShort = new Map<string, { short: string; color: string; type: number }>();
  for (const r of routes) {
    const prev = byShort.get(r.short);
    const type = r.type ?? 3;
    if (!prev || (prev.type !== 0 && type === 0)) byShort.set(r.short, { short: r.short, color: r.color, type });
  }
  const sorted = [...byShort.values()]
    .sort((a, b) => a.short.localeCompare(b.short, 'sk', { numeric: true }))
    .slice(0, max);
  return { lines: sorted.map((r) => r.short), colors: sorted.map((r) => r.color) };
}

/** Format vehicle display label so search ("Tram 4", "Trolleybus 40") and ambient captions include the mode. */
export function vehicleLabel(type: number, short: string): string {
  const modeName = type === 0 ? 'Tram' : type === 11 ? 'Trolleybus' : 'Bus';
  return `${modeName} ${short}`;
}

/** Format departure row headsign so station boards show the line number alongside destination. */
export function formatDepartureHeadsign(short: string, headsign?: string, fallbackStop?: string): string {
  const dest = (headsign || fallbackStop || '').trim();
  return dest ? `${short} · ${dest}` : short;
}

/** Read selected files from a GTFS zip with a generous buffer cap for DPB's ~38 MB stop_times.txt. */
export function unzipFiles(buf: Buffer, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('GTFS response is not a zip file');
  let p = buf.readUInt32LE(e + 16);
  const n = buf.readUInt16LE(e + 10);
  for (let k = 0; k < n && buf.readUInt32LE(p) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    if (names.includes(name)) {
      const data = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const body = buf.subarray(data, data + size);
      out[name] = (method === 8 ? inflateRawSync(body, { maxOutputLength: 100e6 }) : body).toString('utf8');
    }
    p += 46 + nl + xl + cl;
  }
  return out;
}

/** Parse GTFS HH:MM:SS (supports >= 24:00:00 overnight times) to seconds since service midnight. */
export function parseGtfsTime(s: string): number {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  return m ? +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0) : -1;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

/** Determine active GTFS service_ids for a YYYY-MM-DD calendar date. */
export function activeServicesForDate(
  calendarRows: Record<string, string>[],
  exceptionRows: Record<string, string>[],
  isoDate: string,
): Set<string> {
  const ymd = isoDate.replace(/-/g, '');
  const [y, m, d] = isoDate.split('-').map(Number);
  const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const active = new Set<string>();
  for (const r of calendarRows) {
    if (r[dow] === '1' && ymd >= r.start_date && ymd <= r.end_date) active.add(r.service_id);
  }
  for (const r of exceptionRows) {
    if (r.date !== ymd) continue;
    if (r.exception_type === '1') active.add(r.service_id);
    else if (r.exception_type === '2') active.delete(r.service_id);
  }
  return active;
}

/** Interpolate position, tangent heading and speed along a flat `[lat0, lon0, lat1, lon1, ...]` polyline at fraction `f` in [0, 1]. */
export function interpolatePolyline(
  coords: number[],
  f: number,
  spanSec: number,
  maxSpeedMps = 22,
): { lat: number; lon: number; heading: number; speed: number } {
  const n = coords.length >> 1;
  if (n < 2) {
    return { lat: coords[0] ?? 0, lon: coords[1] ?? 0, heading: 0, speed: 0 };
  }
  let total = 0;
  const segLens = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const d = distM(coords[i * 2], coords[i * 2 + 1], coords[(i + 1) * 2], coords[(i + 1) * 2 + 1]);
    segLens[i] = d;
    total += d;
  }
  const clamped = Math.min(1, Math.max(0, f));
  const target = clamped * total;
  let acc = 0;
  let k = 0;
  while (k < n - 2 && acc + segLens[k] < target) {
    acc += segLens[k];
    k++;
  }
  const segLen = segLens[k];
  const u = segLen > 0.01 ? Math.min(1, Math.max(0, (target - acc) / segLen)) : 0;
  const lat0 = coords[k * 2], lon0 = coords[k * 2 + 1];
  const lat1 = coords[(k + 1) * 2], lon1 = coords[(k + 1) * 2 + 1];
  const lat = lat0 + (lat1 - lat0) * u;
  const lon = lon0 + (lon1 - lon0) * u;
  const hdg = segLen > 0.5
    ? bearing(lat0, lon0, lat1, lon1)
    : total > 2
      ? bearing(coords[0], coords[1], coords[(n - 1) * 2], coords[(n - 1) * 2 + 1])
      : 0;
  const speed = Math.min(maxSpeedMps, total / Math.max(1, spanSec));
  return { lat, lon, heading: Math.round(hdg), speed: Math.round(speed * 10) / 10 };
}

/** Interpolate one scheduled trip at `secOfDay` seconds since its service midnight, snapping to OSM polylines when available. */
export function interpolateTrip(
  stops: { id?: string; lat: number; lon: number; name: string }[],
  stopIndices: number[],
  times: number[],
  secOfDay: number,
  pathLookup?: Record<string, number[]>,
  maxSpeedMps = 22,
): { lat: number; lon: number; heading: number; speed: number; nextStop: string; prevStop: string } | null {
  const n = times.length;
  if (n < 2 || secOfDay < times[0] || secOfDay > times[n - 1]) return null;
  let lo = 0, hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= secOfDay) lo = mid; else hi = mid - 1;
  }
  const t0 = times[lo], t1 = times[lo + 1];
  const a = stops[stopIndices[lo]], b = stops[stopIndices[lo + 1]];
  if (!a || !b) return null;
  const span = Math.max(1, t1 - t0);
  const f = Math.min(1, Math.max(0, (secOfDay - t0) / span));

  const poly = pathLookup && a.id && b.id ? pathLookup[`${a.id}>${b.id}`] : undefined;
  if (poly && poly.length >= 4) {
    const p = interpolatePolyline(poly, f, span, maxSpeedMps);
    return { ...p, nextStop: b.name, prevStop: a.name };
  }

  const lat = a.lat + (b.lat - a.lat) * f;
  const lon = a.lon + (b.lon - a.lon) * f;
  const d = distM(a.lat, a.lon, b.lat, b.lon);
  const hdg = d > 2 ? bearing(a.lat, a.lon, b.lat, b.lon) : 0;
  const speed = Math.min(maxSpeedMps, d / span);
  return { lat, lon, heading: Math.round(hdg), speed: Math.round(speed * 10) / 10, nextStop: b.name, prevStop: a.name };
}

export function buildSchedule(files: Record<string, string>, dayKey: string, prevKey: string): ScheduleCache {
  const routes = new Map<string, RouteInfo>();
  for (const r of csv(files['routes.txt'] ?? '')) {
    const type = Number(r.route_type ?? 3);
    const defaultColor = type === 0 ? '#E31E24' : type === 11 ? '#2E7D32' : '#D98A2B';
    routes.set(r.route_id, {
      id: r.route_id,
      short: r.route_short_name || r.route_id,
      type,
      color: /^[0-9a-f]{6}$/i.test(r.route_color) ? '#' + r.route_color : defaultColor,
    });
  }

  const stops: StopInfo[] = [];
  const stopIndexById = new Map<string, number>();
  for (const s of csv(files['stops.txt'] ?? '')) {
    const lat = Number(s.stop_lat), lon = Number(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stopIndexById.set(s.stop_id, stops.length);
    stops.push({ id: s.stop_id, code: s.stop_code || s.stop_id, name: s.stop_name || s.stop_id, lat, lon });
  }

  const cal = csv(files['calendar.txt'] ?? '');
  const calDates = csv(files['calendar_dates.txt'] ?? '');
  const todaySvc = activeServicesForDate(cal, calDates, dayKey);
  const prevSvc = activeServicesForDate(cal, calDates, prevKey);

  // Keep only trips active today or yesterday
  const tripMeta = new Map<string, { routeId: string; headsign: string; dir: number; isToday: boolean; isPrev: boolean }>();
  for (const t of csv(files['trips.txt'] ?? '')) {
    const isToday = todaySvc.has(t.service_id), isPrev = prevSvc.has(t.service_id);
    if (!isToday && !isPrev) continue;
    if (!routes.has(t.route_id)) continue;
    tripMeta.set(t.trip_id, { routeId: t.route_id, headsign: t.trip_headsign || '', dir: Number(t.direction_id || 0), isToday, isPrev });
  }

  // Stream-scan stop_times.txt line-by-line (avoids allocating 700k CSV objects)
  const stText = files['stop_times.txt'] ?? '';
  const firstNl = stText.indexOf('\n');
  const cols = (firstNl > 0 ? stText.slice(0, firstNl) : '').replace(/^\ufeff|\r/g, '').split(',');
  const iTrip = cols.indexOf('trip_id'), iArr = cols.indexOf('arrival_time'), iDep = cols.indexOf('departure_time'), iStop = cols.indexOf('stop_id');

  const tripStops = new Map<string, { stops: number[]; times: number[] }>();
  const stopRoutes = new Map<number, Set<string>>();

  if (firstNl > 0 && iTrip >= 0 && iDep >= 0 && iStop >= 0) {
    let pos = firstNl + 1;
    while (pos < stText.length) {
      let end = stText.indexOf('\n', pos);
      if (end < 0) end = stText.length;
      const line = stText.slice(pos, stText[end - 1] === '\r' ? end - 1 : end);
      pos = end + 1;
      if (!line) continue;
      // Fast comma split (DPB stop_times fields contain no quoted commas)
      const parts = line.split(',');
      const tid = parts[iTrip];
      const meta = tripMeta.get(tid);
      if (!meta) continue;
      const sIdx = stopIndexById.get(parts[iStop]);
      if (sIdx === undefined) continue;
      const sec = parseGtfsTime(parts[iDep] || parts[iArr]);
      if (sec < 0) continue;

      let bucket = tripStops.get(tid);
      if (!bucket) { bucket = { stops: [], times: [] }; tripStops.set(tid, bucket); }
      bucket.stops.push(sIdx);
      bucket.times.push(sec);

      if (meta.isToday) {
        let sr = stopRoutes.get(sIdx);
        if (!sr) { sr = new Set(); stopRoutes.set(sIdx, sr); }
        sr.add(meta.routeId);
      }
    }
  }

  const todayTrips: ActiveTrip[] = [];
  const prevTrips: ActiveTrip[] = [];
  for (const [tripId, meta] of tripMeta) {
    const b = tripStops.get(tripId);
    if (!b || b.stops.length < 2) continue;
    const item: ActiveTrip = { tripId, routeId: meta.routeId, headsign: meta.headsign, dir: meta.dir, stops: b.stops, times: b.times };
    if (meta.isToday) todayTrips.push(item);
    // Only keep overnight previous-day trips extending past midnight
    if (meta.isPrev && b.times[b.times.length - 1] >= 86400) prevTrips.push(item);
  }

  // Group platforms by stop_code to build major tram & interchange hubs
  const hubBuild = new Map<string, { name: string; lats: number[]; lons: number[]; stopIndices: number[]; routeIds: Set<string> }>();
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    const rids = stopRoutes.get(i);
    if (!rids?.size) continue;
    let h = hubBuild.get(s.code);
    if (!h) { h = { name: s.name, lats: [], lons: [], stopIndices: [], routeIds: new Set() }; hubBuild.set(s.code, h); }
    h.lats.push(s.lat); h.lons.push(s.lon); h.stopIndices.push(i);
    for (const rid of rids) h.routeIds.add(rid);
  }

  const hubs = new Map<string, HubStation>();
  for (const [code, h] of hubBuild) {
    const lat = h.lats.reduce((a, b) => a + b, 0) / h.lats.length;
    const lon = h.lons.reduce((a, b) => a + b, 0) / h.lons.length;
    if (!inBounds(lat, lon)) continue;
    const rs = [...h.routeIds].map((id) => routes.get(id)!).filter(Boolean);
    const hasTram = rs.some((r) => r.type === 0);
    const { lines, colors } = stationLineBadges(rs, 14);
    if (!hasTram && lines.length < 4) continue; // all tram stops + major multi-line interchanges
    const modes = [...new Set(rs.map((r) => (r.type === 0 ? 'tram' : r.type === 11 ? 'trolleybus' : 'bus')))];
    hubs.set(code, { code, name: h.name, lat, lon, stopIndices: h.stopIndices, lines, colors, modes, hasTram });
  }

  return { fetchedAt: Date.now(), dayKey, routes, stops, stopIndexById, todayTrips, prevTrips, hubs };
}

export interface DpbPrediction {
  route: string; name: string; color: string; headsign: string; dir: number;
  minutes: number; t: number; status: string; basis: Basis;
}

/** Upcoming scheduled departures for a DPB stop_code (or stop_id), called on demand by /api/predictions. */
export function scheduledDepartures(stopKey: string, limit = 20, now = Date.now(), cache = schedCache): DpbPrediction[] {
  if (!cache) return [];
  const off = localOffsetMs(now);
  const localMs = now + off;
  const secNow = Math.floor((localMs % 86400e3) / 1000);
  const midnightUtc = now - secNow * 1000;

  const targetIndices = new Set<number>();
  const hub = cache.hubs.get(stopKey);
  if (hub) {
    for (const i of hub.stopIndices) targetIndices.add(i);
  } else {
    const single = cache.stopIndexById.get(stopKey);
    if (single !== undefined) targetIndices.add(single);
    else {
      for (let i = 0; i < cache.stops.length; i++) {
        if (cache.stops[i].code === stopKey) targetIndices.add(i);
      }
    }
  }
  if (!targetIndices.size) return [];

  const out: DpbPrediction[] = [];
  const scan = (trips: ActiveTrip[], baseSec: number, baseUtc: number) => {
    for (const tr of trips) {
      const r = cache.routes.get(tr.routeId);
      if (!r) continue;
      for (let i = 0; i < tr.stops.length - 1; i++) { // skip final arrival-only stop
        if (!targetIndices.has(tr.stops[i])) continue;
        const dep = tr.times[i];
        const delta = dep - baseSec;
        if (delta < -30 || delta > 90 * 60) continue;
        const t = baseUtc + dep * 1000;
        const terminal = cache.stops[tr.stops[tr.stops.length - 1]]?.name;
        out.push({
          route: r.type === 0 ? r.id : r.short,
          name: r.short,
          color: r.color,
          headsign: formatDepartureHeadsign(r.short, tr.headsign, terminal),
          dir: tr.dir,
          minutes: Math.max(0, Math.round(delta / 60)),
          t,
          status: '',
          basis: 'scheduled',
        });
      }
    }
  };
  scan(cache.todayTrips, secNow, midnightUtc);
  if (secNow < 4 * 3600) scan(cache.prevTrips, secNow + 86400, midnightUtc - 86400e3);
  return out.sort((a, b) => a.t - b.t).slice(0, limit);
}

/**
 * Bratislava MHD (DPB) trams, trolleybuses and buses interpolated from the official CC BY 4.0 static GTFS schedule.
 * Strictly labelled `basis: 'scheduled'` because DPB/IDS BK does not publish an open GTFS-RT feed.
 */
export default defineAdapter({
  id: 'dpb-scheduled',
  intervalMs: 15e3,
  staleAfterMs: 120e3,
  async poll(ctx) {
    const now = Date.now();
    if (!rawZipCache || now - rawZipCache.at > 24 * 3600e3) {
      try {
        const zip = await ctx.buffer(GTFS_URL, { timeoutMs: 60e3, maxBytes: 40e6 });
        rawZipCache = { at: now, zip };
        schedCache = undefined;
      } catch (e) {
        if (!rawZipCache) throw e;
        rawZipCache.at = now - 23 * 3600e3; // retry in 1 hour while keeping yesterday's schedule
      }
    }

    const dayKey = localDate(now);
    const prevKey = shiftIsoDate(dayKey, -1);
    if (!schedCache || schedCache.dayKey !== dayKey) {
      // Inflate on demand so the ~38 MB stop_times.txt string is released immediately after indexing
      const files = unzipFiles(rawZipCache.zip, GTFS_FILES);
      schedCache = buildSchedule(files, dayKey, prevKey);
      // Emit major tram and interchange hubs in a dedicated scope so they persist cleanly
      const stationEntities: Entity[] = [...schedCache.hubs.values()].map((h) => ({
        id: `dpb-scheduled:stop-${h.code}`,
        kind: 'station',
        source: 'dpb-scheduled',
        basis: 'scheduled',
        label: h.name,
        lat: h.lat,
        lon: h.lon,
        t: now,
        props: {
          stopId: h.code,
          lines: h.lines,
          colors: h.colors,
          color: h.hasTram ? '#E31E24' : h.colors[0],
          modes: h.modes,
          agency: 'DPB',
        },
      }));
      ctx.setEntities(stationEntities, 'stations');
    }

    const paths = loadTransitPaths();
    const off = localOffsetMs(now);
    const secNow = Math.floor(((now + off) % 86400e3) / 1000);
    const trams: Entity[] = [], trolleys: Entity[] = [], buses: Entity[] = [];

    const emitActive = (trips: ActiveTrip[], sec: number, prefix: string) => {
      for (const tr of trips) {
        const r = schedCache!.routes.get(tr.routeId);
        if (!r) continue;
        const pathLookup = r.type === 0 ? paths?.tram : paths?.road;
        const pos = interpolateTrip(schedCache!.stops, tr.stops, tr.times, sec, pathLookup);
        if (!pos || !inBounds(pos.lat, pos.lon, 0.02)) continue;
        const kind: EntityKind = r.type === 0 ? 'lightrail' : 'bus';
        const modeName = r.type === 0 ? 'Tram' : r.type === 11 ? 'Trolleybus' : 'Bus';
        const label = vehicleLabel(r.type, r.short);
        const entity: Entity = {
          id: `dpb-scheduled:${prefix}${tr.tripId}`,
          kind,
          source: 'dpb-scheduled',
          basis: 'scheduled',
          label,
          lat: pos.lat,
          lon: pos.lon,
          heading: pos.heading,
          speed: pos.speed,
          t: now,
          expires: now + 90e3,
          props: {
            route: r.type === 0 ? r.id : r.short,
            routeName: label,
            typeName: modeName,
            to: tr.headsign || undefined,
            stop: pos.nextStop,
            color: r.color,
            dir: tr.dir,
            agency: 'DPB',
          },
        };
        if (r.type === 0) trams.push(entity);
        else if (r.type === 11) trolleys.push(entity);
        else buses.push(entity);
      }
    };

    emitActive(schedCache.todayTrips, secNow, '');
    if (secNow < 4 * 3600) emitActive(schedCache.prevTrips, secNow + 86400, 'p-');

    // Prioritize all trams, then trolleybuses, then buses within bounded payload
    const vehicles = [...trams, ...trolleys, ...buses].slice(0, MAX_VEHICLES);
    ctx.setEntities(vehicles, 'vehicles');
  },
});
