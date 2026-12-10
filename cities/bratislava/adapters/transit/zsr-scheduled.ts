import { defineAdapter, csv, localDate, localOffsetMs } from '../../../../server/src/core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import {
  activeServicesForDate,
  interpolateTrip,
  loadTransitPaths,
  parseGtfsTime,
  shiftIsoDate,
  unzipFiles,
} from './dpb-scheduled.ts';

const ZSR_GTFS_URLS = [
  'https://data.slovensko.sk/download?id=57827444-bb2e-4839-b1af-02241179a526',
  'https://api.transitous.org/gtfs/sk_zsr.gtfs.zip',
];

const ZSR_FILES = ['agency.txt', 'routes.txt', 'stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt'];

const STATION_NAME_MAP: Record<string, string> = {
  'Bratislava-N.Mesto': 'Bratislava-Nové Mesto',
  'Devínska N.Ves': 'Bratislava-Devínska Nová Ves',
  'Bratislava predm.': 'Bratislava predmestie',
};

export function normalizeZsrStationName(name: string): string {
  const trimmed = name.trim();
  return STATION_NAME_MAP[trimmed] ?? trimmed;
}

export function classifyZsrOperator(agencyName: string, shortName: string): { operator: string; color: string } {
  const ag = agencyName.trim();
  const sn = shortName.trim();
  if (/regiojet/i.test(ag) || /^RJ\b/.test(sn)) {
    return { operator: 'RegioJet', color: '#f5c400' };
  }
  if (/leo\s*express/i.test(ag) || /^LE\b/i.test(sn)) {
    return { operator: 'Leo Express', color: '#1f2429' };
  }
  if (/öbb|oebb/i.test(ag) || /^rjx?\b/.test(sn)) {
    return { operator: 'ÖBB', color: '#b71c1c' };
  }
  return { operator: 'ZSSK', color: '#cc1f2f' };
}

export function zsrTrainCategory(shortName: string): string {
  const prefix = shortName.trim().split(/\s+/)[0] ?? '';
  switch (prefix) {
    case 'rjx': return 'Railjet Xpress';
    case 'rj': return 'Railjet';
    case 'RJ': return 'RegioJet';
    case 'EC': return 'EuroCity';
    case 'IC': return 'InterCity';
    case 'EN': return 'EuroNight';
    case 'SC': return 'SuperCity';
    case 'Ex': return 'Express';
    case 'R': return 'Fast Train';
    case 'REX':
    case 'RRR': return 'Regional Express';
    case 'Zr': return 'Regional Fast';
    case 'Os': return 'Regional Train';
    case 'LE': return 'Leo Express';
    default: return 'Train';
  }
}

interface ZsrRoute {
  id: string;
  label: string;
  longName: string;
  operator: string;
  color: string;
  typeName: string;
}

interface ZsrStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  inCity: boolean;
}

interface ZsrTrip {
  tripId: string;
  routeId: string;
  headsign: string;
  dir: number;
  stops: number[];
  times: number[];
}

interface ZsrStationSummary {
  id: string;
  name: string;
  lat: number;
  lon: number;
  operators: string[];
  colors: string[];
}

export interface ZsrScheduleCache {
  dayKey: string;
  routes: Map<string, ZsrRoute>;
  stops: ZsrStop[];
  todayTrips: ZsrTrip[];
  prevTrips: ZsrTrip[];
  stations: ZsrStationSummary[];
}

let rawZipCache: { at: number; zip: Buffer } | undefined;
let schedCache: ZsrScheduleCache | undefined;

export function buildZsrSchedule(files: Record<string, string>, dayKey: string, prevKey: string): ZsrScheduleCache {
  const agencies = new Map<string, string>();
  for (const a of csv(files['agency.txt'] ?? '')) {
    agencies.set(a.agency_id, a.agency_name || 'ZSSK');
  }

  const routes = new Map<string, ZsrRoute>();
  for (const r of csv(files['routes.txt'] ?? '')) {
    const label = (r.route_short_name || r.route_long_name || r.route_id).trim();
    const agencyName = agencies.get(r.agency_id) ?? '';
    const { operator, color } = classifyZsrOperator(agencyName, label);
    routes.set(r.route_id, {
      id: r.route_id,
      label,
      longName: (r.route_long_name || '').trim(),
      operator,
      color,
      typeName: zsrTrainCategory(label),
    });
  }

  const stops: ZsrStop[] = [];
  const stopIndexById = new Map<string, number>();
  for (const s of csv(files['stops.txt'] ?? '')) {
    const lat = Number(s.stop_lat), lon = Number(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stopIndexById.set(s.stop_id, stops.length);
    stops.push({
      id: s.stop_id,
      name: normalizeZsrStationName(s.stop_name || s.stop_id),
      lat,
      lon,
      inCity: inBounds(lat, lon),
    });
  }

  const cal = csv(files['calendar.txt'] ?? '');
  const calDates = csv(files['calendar_dates.txt'] ?? '');
  const todaySvc = activeServicesForDate(cal, calDates, dayKey);
  const prevSvc = activeServicesForDate(cal, calDates, prevKey);

  const tripMeta = new Map<string, { routeId: string; headsign: string; dir: number; isToday: boolean; isPrev: boolean }>();
  for (const t of csv(files['trips.txt'] ?? '')) {
    const isToday = todaySvc.has(t.service_id);
    const isPrev = prevSvc.has(t.service_id);
    if (!isToday && !isPrev) continue;
    if (!routes.has(t.route_id)) continue;
    tripMeta.set(t.trip_id, {
      routeId: t.route_id,
      headsign: normalizeZsrStationName(t.trip_headsign || ''),
      dir: Number(t.direction_id || 0),
      isToday,
      isPrev,
    });
  }

  // Parse stop_times.txt and sort each trip by stop_sequence
  const stText = files['stop_times.txt'] ?? '';
  const firstNl = stText.indexOf('\n');
  const cols = (firstNl > 0 ? stText.slice(0, firstNl) : '').replace(/^\ufeff|\r/g, '').split(',');
  const iTrip = cols.indexOf('trip_id');
  const iArr = cols.indexOf('arrival_time');
  const iDep = cols.indexOf('departure_time');
  const iStop = cols.indexOf('stop_id');
  const iSeq = cols.indexOf('stop_sequence');

  const tripRows = new Map<string, { seq: number; sIdx: number; sec: number }[]>();
  if (firstNl > 0 && iTrip >= 0 && iStop >= 0 && (iDep >= 0 || iArr >= 0)) {
    let pos = firstNl + 1;
    while (pos < stText.length) {
      let end = stText.indexOf('\n', pos);
      if (end < 0) end = stText.length;
      const line = stText.slice(pos, stText[end - 1] === '\r' ? end - 1 : end);
      pos = end + 1;
      if (!line) continue;
      const parts = line.split(',');
      const tid = parts[iTrip];
      if (!tripMeta.has(tid)) continue;
      const sIdx = stopIndexById.get(parts[iStop]);
      if (sIdx === undefined) continue;
      const sec = parseGtfsTime((iDep >= 0 ? parts[iDep] : '') || (iArr >= 0 ? parts[iArr] : ''));
      if (sec < 0) continue;
      const seq = iSeq >= 0 ? Number(parts[iSeq]) || 0 : 0;
      let arr = tripRows.get(tid);
      if (!arr) { arr = []; tripRows.set(tid, arr); }
      arr.push({ seq, sIdx, sec });
    }
  }

  const todayTrips: ZsrTrip[] = [];
  const prevTrips: ZsrTrip[] = [];
  const stationOps = new Map<number, Map<string, string>>();

  for (const [tripId, meta] of tripMeta) {
    const rows = tripRows.get(tripId);
    if (!rows || rows.length < 2) continue;
    // Keep only trips that touch at least one station inside Bratislava bounds
    if (!rows.some((r) => stops[r.sIdx]?.inCity)) continue;
    rows.sort((a, b) => a.seq - b.seq);
    const stopIds = rows.map((r) => r.sIdx);
    const times = rows.map((r) => r.sec);
    const route = routes.get(meta.routeId)!;
    const headsign = meta.headsign || stops[stopIds[stopIds.length - 1]]?.name || '';
    const item: ZsrTrip = { tripId, routeId: meta.routeId, headsign, dir: meta.dir, stops: stopIds, times };
    if (meta.isToday) {
      todayTrips.push(item);
      for (const sIdx of stopIds) {
        if (!stops[sIdx]?.inCity) continue;
        let ops = stationOps.get(sIdx);
        if (!ops) { ops = new Map(); stationOps.set(sIdx, ops); }
        ops.set(route.operator, route.color);
      }
    }
    if (meta.isPrev && times[times.length - 1] >= 86400) prevTrips.push(item);
  }

  const stations: ZsrStationSummary[] = [];
  for (const [sIdx, ops] of stationOps) {
    const s = stops[sIdx];
    const entries = [...ops.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    stations.push({
      id: s.id,
      name: s.name,
      lat: s.lat,
      lon: s.lon,
      operators: entries.map(([op]) => op),
      colors: entries.map(([, col]) => col),
    });
  }

  return { dayKey, routes, stops, todayTrips, prevTrips, stations };
}

/**
 * ŽSR Slovak Railways trains (ZSSK, RegioJet, Leo Express, ÖBB Railjet) interpolated along OSM railway=rail tracks
 * from the official CC-BY-1.0 ŽSR static GTFS timetable. Strictly labelled `basis: 'scheduled'`.
 */
export default defineAdapter({
  id: 'zsr-scheduled',
  intervalMs: 15e3,
  staleAfterMs: 120e3,
  async poll(ctx) {
    const now = Date.now();
    if (!rawZipCache || now - rawZipCache.at > 24 * 3600e3) {
      let fetched: Buffer | undefined;
      let lastErr: unknown;
      for (const url of ZSR_GTFS_URLS) {
        try {
          const buf = await ctx.buffer(url, { timeoutMs: 30e3, maxBytes: 10e6 });
          if (buf.length > 1000 && buf[0] === 0x50 && buf[1] === 0x4b) {
            fetched = buf;
            break;
          }
        } catch (e) {
          lastErr = e;
        }
      }
      if (fetched) {
        rawZipCache = { at: now, zip: fetched };
        schedCache = undefined;
      } else if (!rawZipCache) {
        throw lastErr ?? new Error('ŽSR GTFS download failed');
      } else {
        rawZipCache.at = now - 23 * 3600e3;
      }
    }

    const dayKey = localDate(now);
    const prevKey = shiftIsoDate(dayKey, -1);
    if (!schedCache || schedCache.dayKey !== dayKey) {
      const files = unzipFiles(rawZipCache.zip, ZSR_FILES);
      schedCache = buildZsrSchedule(files, dayKey, prevKey);
      const stationEntities: Entity[] = schedCache.stations.map((s) => ({
        id: `zsr-scheduled:station-${s.id}`,
        kind: 'station',
        source: 'zsr-scheduled',
        basis: 'scheduled',
        label: s.name,
        lat: s.lat,
        lon: s.lon,
        t: now,
        props: {
          stopId: s.id,
          lines: s.operators,
          colors: s.colors,
          color: '#cc1f2f',
          modes: ['commuter'],
          agency: 'ŽSR',
        },
      }));
      ctx.setEntities(stationEntities, 'stations');
    }

    const paths = loadTransitPaths();
    const off = localOffsetMs(now);
    const secNow = Math.floor(((now + off) % 86400e3) / 1000);
    const trains: Entity[] = [];

    const emitActive = (trips: ZsrTrip[], sec: number, prefix: string) => {
      for (const tr of trips) {
        const pos = interpolateTrip(schedCache!.stops, tr.stops, tr.times, sec, paths?.rail, 45);
        if (!pos || !inBounds(pos.lat, pos.lon, 0.02)) continue;
        const r = schedCache!.routes.get(tr.routeId);
        if (!r) continue;
        trains.push({
          id: `zsr-scheduled:${prefix}${tr.tripId}`,
          kind: 'commuter',
          source: 'zsr-scheduled',
          basis: 'scheduled',
          label: r.label,
          lat: pos.lat,
          lon: pos.lon,
          heading: pos.heading,
          speed: pos.speed,
          t: now,
          expires: now + 90e3,
          props: {
            route: 'zsr',
            routeName: r.longName ? `${r.label} ${r.longName}` : r.label,
            typeName: r.typeName,
            operator: r.operator,
            agency: r.operator,
            color: r.color,
            to: tr.headsign || undefined,
            stop: pos.nextStop,
            prevStop: pos.prevStop,
            dir: tr.dir,
          },
        });
      }
    };

    emitActive(schedCache.todayTrips, secNow, '');
    if (secNow < 4 * 3600) emitActive(schedCache.prevTrips, secNow + 86400, 'p-');

    ctx.setEntities(trains, 'trains');
  },
});
