import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';

type StationInfo = [id: string, name: string, lat: number, lon: number, capacity: number | undefined];

// ---- 1. nextbike Bratislava (GBFS v2.3, CC0-1.0) ----------------------------------------
const NB_BASE = 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bi/sk';
let nbInfo: StationInfo[] | undefined, nbInfoAt = 0;

const nextbike = defineAdapter({
  id: 'nextbike-bratislava',
  intervalMs: 60e3,
  async poll(ctx) {
    const now = Date.now();
    if (!nbInfo || now - nbInfoAt > 6 * 3600e3) {
      const d = await ctx.json<any>(`${NB_BASE}/station_information.json`, { timeoutMs: 15e3 });
      nbInfo = (d?.data?.stations ?? []).map((s: any): StationInfo => [
        String(s.station_id), String(s.name ?? s.station_id), Number(s.lat), Number(s.lon),
        typeof s.capacity === 'number' ? s.capacity : undefined,
      ]);
      nbInfoAt = now;
    }
    const st = await ctx.json<any>(`${NB_BASE}/station_status.json`, { timeoutMs: 15e3 });
    const by = new Map<string, any>((st?.data?.stations ?? []).map((x: any) => [String(x.station_id), x]));
    const feedT = ts(st?.last_updated) ?? now;
    const out: Entity[] = [];
    for (const [id, name, lat, lon, cap] of nbInfo!) {
      const x = by.get(id);
      if (!x || x.is_installed === false || !Number.isFinite(lat) || !inBounds(lat, lon)) continue;
      const bikes = Number(x.num_bikes_available ?? 0);
      const docks = typeof x.num_docks_available === 'number' ? x.num_docks_available : undefined;
      const t = x.last_reported > 1e9 ? ts(x.last_reported) ?? feedT : feedT;
      const closed = x.is_renting === false && x.is_returning === false;
      out.push({
        id: `nextbike-bratislava:${id}`,
        kind: 'bikeshare',
        source: 'nextbike-bratislava',
        basis: 'observed',
        label: name,
        lat,
        lon,
        t,
        expires: now + 15 * 60e3,
        props: {
          bikes,
          ebikes: 0,
          docks,
          capacity: cap,
          operator: 'nextbike Bratislava',
          status: closed ? 'Out of service' : x.is_renting === false ? 'Returns only' : undefined,
          url: 'https://nextbikeslovakia.com/',
        },
      });
    }
    if (!out.length) throw new Error('no nextbike Bratislava stations in feed');
    ctx.setEntities(out);
  },
});

// ---- 2. WhiteBikes Bratislava (GBFS v2.3, Open Source Bike Share) ------------------------
const WB_ROOT = 'https://whitebikes.info/gbfs.json';
let wbUrls: { info: string; status: string } | undefined;
let wbInfo: StationInfo[] | undefined, wbInfoAt = 0;

const whitebikes = defineAdapter({
  id: 'whitebikes-bratislava',
  intervalMs: 90e3,
  async poll(ctx) {
    const now = Date.now();
    if (!wbUrls) {
      const disc = await ctx.json<any>(WB_ROOT, { timeoutMs: 15e3 });
      const langObj = disc?.data?.en ?? disc?.data?.sk ?? Object.values(disc?.data ?? {})[0];
      const feeds: any[] = langObj?.feeds ?? [];
      const info = feeds.find((f) => f.name === 'station_information')?.url;
      const status = feeds.find((f) => f.name === 'station_status')?.url;
      if (!info || !status) throw new Error('WhiteBikes GBFS missing station feeds');
      wbUrls = { info, status };
    }
    if (!wbInfo || now - wbInfoAt > 6 * 3600e3) {
      const d = await ctx.json<any>(wbUrls.info, { timeoutMs: 15e3 });
      wbInfo = (d?.data?.stations ?? []).map((s: any): StationInfo => [
        String(s.station_id), String(s.name ?? s.station_id), Number(s.lat), Number(s.lon),
        typeof s.capacity === 'number' ? s.capacity : undefined,
      ]);
      wbInfoAt = now;
    }
    const st = await ctx.json<any>(wbUrls.status, { timeoutMs: 15e3 });
    const by = new Map<string, any>((st?.data?.stations ?? []).map((x: any) => [String(x.station_id), x]));
    const feedT = ts(st?.last_updated) ?? now;
    const out: Entity[] = [];
    for (const [id, name, lat, lon, cap] of wbInfo!) {
      const x = by.get(id);
      if (!x || x.is_installed === false || !Number.isFinite(lat) || !inBounds(lat, lon)) continue;
      const t = x.last_reported > 1e9 ? ts(x.last_reported) ?? feedT : feedT;
      out.push({
        id: `whitebikes-bratislava:${id}`,
        kind: 'bikeshare',
        source: 'whitebikes-bratislava',
        basis: 'observed',
        label: name,
        lat,
        lon,
        t,
        expires: now + 15 * 60e3,
        props: {
          bikes: Number(x.num_bikes_available ?? 0),
          ebikes: 0,
          docks: typeof x.num_docks_available === 'number' ? x.num_docks_available : undefined,
          capacity: cap,
          operator: 'WhiteBikes',
          url: 'https://whitebikes.info/',
        },
      });
    }
    if (!out.length) throw new Error('no WhiteBikes stations in feed');
    ctx.setEntities(out);
  },
});

// ---- 3. Slovnaft BAjk (CityBikes v2 public API) ------------------------------------------
const BAJK_URL = 'https://api.citybik.es/v2/networks/slovnaft-bajk';

const slovnaft = defineAdapter({
  id: 'slovnaft-bajk',
  intervalMs: 90e3,
  async poll(ctx) {
    const now = Date.now();
    const d = await ctx.json<any>(BAJK_URL, { timeoutMs: 15e3 });
    const stations: any[] = d?.network?.stations ?? [];
    const out: Entity[] = [];
    for (const s of stations) {
      const lat = Number(s?.latitude), lon = Number(s?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inBounds(lat, lon)) continue;
      const bikes = Number(s.free_bikes ?? 0);
      const docks = typeof s.empty_slots === 'number' ? s.empty_slots : undefined;
      const ebikes = Number(s.extra?.ebikes ?? 0);
      const capacity = docks !== undefined ? bikes + docks : undefined;
      const t = ts(s.timestamp) ?? now;
      out.push({
        id: `slovnaft-bajk:${String(s.extra?.uid ?? s.id)}`,
        kind: 'bikeshare',
        source: 'slovnaft-bajk',
        basis: 'observed',
        label: String(s.name ?? 'Slovnaft BAjk'),
        lat,
        lon,
        t,
        expires: now + 15 * 60e3,
        props: {
          bikes,
          ebikes,
          docks,
          capacity,
          operator: 'Slovnaft BAjk',
          status: s.extra?.online === false ? 'Offline' : undefined,
          url: 'https://slovnaftbajk.sk/',
        },
      });
    }
    if (!out.length) throw new Error('no Slovnaft BAjk stations in CityBikes feed');
    ctx.setEntities(out);
  },
});

export default [nextbike, whitebikes, slovnaft];
