import { defineAdapter, ts, localDate, MPS_PER_KNOT, type AdapterContext } from '../../../../server/src/core/adapter.ts';
import { CENTER, inBounds, type Entity } from '../../../../shared/model.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';

const AWC = 'https://aviationweather.gov/api/data/metar?ids=LZIB&format=json';
const SHMU_BASE = 'https://opendata.shmu.sk/meteorology/climate/now/data';
const SHMU_META = 'https://arcgis.shmu.sk/arcgis/rest/services/public/SietKlimatologickychStanic/MapServer/0/query?where=1%3D1&outFields=meteo_id,monobj_nm,latitude,longitude,altitude&f=geojson';
const OM = `https://api.open-meteo.com/v1/forecast?latitude=${CENTER.lat}&longitude=${CENTER.lon}&wind_speed_unit=ms&timeformat=unixtime&timezone=Europe%2FBratislava`;

type Wx = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'sleet' | 'thunder';
const OKTA: Record<string, number> = { CLR: 0, SKC: 0, NSC: 0, CAVOK: 0, FEW: 0.19, SCT: 0.44, BKN: 0.75, OVC: 1, VV: 1 };
const WORDS: Record<Wx, string> = { clear: 'Clear', cloudy: 'Cloudy', fog: 'Fog', rain: 'Rain', snow: 'Snow', sleet: 'Sleet', thunder: 'Thunderstorm' };
const BA_IDS = new Set([11810, 11812, 11813, 11815, 11816]);

export interface MetarObs {
  t: number; tempC?: number; dewC?: number; windMps?: number; windDir?: number; gustMps?: number;
  pressureHpa?: number; visibilityM?: number; wx?: Wx; layers: { amount: number; baseM?: number }[];
}
interface ShmuStationMeta { id: number; name: string; lat: number; lon: number; alt?: number }

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const r = (v: number | undefined, n = 1) => (v === undefined ? undefined : Math.round(v * 10 ** n) / 10 ** n);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;

export function wmoCondition(code: number, cloud: number): Wx {
  if (code >= 95) return 'thunder';
  if ([56, 57, 66, 67].includes(code)) return 'sleet';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) return 'rain';
  if (code === 45 || code === 48) return 'fog';
  return code >= 3 || cloud >= 0.55 ? 'cloudy' : 'clear';
}

export function parseMetar(m: any): MetarObs | undefined {
  const t = ts(m?.obsTime ?? m?.reportTime); if (!t) return undefined;
  const toks = String(m.wxString ?? '').split(/\s+/).filter((x) => x && !x.startsWith('VC'));
  const has = (re: RegExp) => toks.some((x) => re.test(x));
  const wx: Wx | undefined = has(/TS/) ? 'thunder'
    : has(/PL|FZRA|FZDZ|GS|GR/) || (has(/RA/) && has(/SN/)) ? 'sleet'
      : has(/SN|SG/) ? 'snow' : has(/RA|DZ|UP/) ? 'rain' : has(/FG|BR/) ? 'fog' : undefined;
  const vis = /^([\d.]+)/.exec(String(m.visib ?? ''));
  return {
    t, tempC: num(m.temp), dewC: num(m.dewp),
    windMps: num(m.wspd) !== undefined ? m.wspd * MPS_PER_KNOT : undefined,
    windDir: num(m.wdir),
    gustMps: num(m.wgst) !== undefined ? m.wgst * MPS_PER_KNOT : undefined,
    pressureHpa: num(m.slp) ?? num(m.altim),
    visibilityM: vis ? Math.round(+vis[1] * 1609.344) : undefined,
    wx,
    layers: (m.clouds ?? []).map((l: any) => ({ amount: OKTA[l.cover] ?? 0, baseM: num(l.base) !== undefined ? l.base * 0.3048 : undefined })),
  };
}

const rh = (t?: number, d?: number) => (t === undefined || d === undefined ? undefined
  : Math.min(100, 100 * Math.exp((17.625 * d) / (243.04 + d) - (17.625 * t) / (243.04 + t))));

const feelsLike = (tempC?: number, windMps?: number) => {
  if (tempC === undefined) return undefined;
  const kmh = (windMps ?? 0) * 3.6;
  if (tempC <= 10 && kmh > 4.8) return 13.12 + 0.6215 * tempC - 11.37 * kmh ** 0.16 + 0.3965 * tempC * kmh ** 0.16;
  return tempC;
};

/** Validate SHMÚ ultrasonic snow-depth reading (cm) against sensor spike bounds and implausible warm temperatures. */
export function validShmuSnowCm(raw: unknown, tempC?: number): number | undefined {
  const cm = num(raw);
  if (cm === undefined || cm < 0 || cm > 100) return undefined;
  if (cm > 0 && tempC !== undefined && tempC > 8) return undefined;
  return cm;
}

/** Parse SHMU minute timestamp (UTC in the JSON feed despite header note; verified against METAR). */
const shmuTime = (s: unknown): number | undefined => {
  if (typeof s !== 'string' || !s) return undefined;
  const iso = /[Z+-]\d\d:?(\d\d)?$/.test(s) ? s : s + 'Z';
  return ts(iso);
};

async function fetchLatestShmu(ctx: AdapterContext): Promise<Map<number, any>> {
  const today = localDate(Date.now());
  const [y, m, d] = today.split('-').map(Number);
  const yest = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  const days = [today, yest].map((x) => x.replace(/-/g, ''));
  let fileUrl = '';
  for (const day of days) {
    const html = await ctx.text(`${SHMU_BASE}/${day}/`, { timeoutMs: 12e3 }).catch(() => '');
    const files = [...html.matchAll(/href="(aws1min[^"]+\.json)"/g)].map((m) => m[1]);
    if (files.length) { fileUrl = `${SHMU_BASE}/${day}/${files[files.length - 1]}`; break; }
  }
  if (!fileUrl) return new Map();
  const payload = await ctx.json<any>(fileUrl, { timeoutMs: 15e3 });
  const latest = new Map<number, any>();
  for (const row of payload?.data ?? []) {
    const id = Number(row?.ind_kli); if (!BA_IDS.has(id)) continue;
    const prev = latest.get(id);
    if (!prev || String(row.minuta ?? '') > String(prev.minuta ?? '')) latest.set(id, row);
  }
  return latest;
}

async function loadShmuStations(ctx: AdapterContext): Promise<Map<number, ShmuStationMeta>> {
  let cached = ctx.cacheGet<ShmuStationMeta[]>('shmu-stations');
  if (!cached) {
    const gj = await ctx.json<any>(SHMU_META, { timeoutMs: 15e3 }).catch(() => null);
    const list: ShmuStationMeta[] = [];
    for (const f of gj?.features ?? []) {
      const p = f?.properties ?? {}, id = Number(p.meteo_id), lat = Number(p.latitude ?? f?.geometry?.coordinates?.[1]), lon = Number(p.longitude ?? f?.geometry?.coordinates?.[0]);
      if (BA_IDS.has(id) && Number.isFinite(lat) && Number.isFinite(lon)) {
        list.push({ id, name: String(p.monobj_nm ?? `SHMU ${id}`), lat, lon, alt: num(p.altitude) });
      }
    }
    if (list.length) { cached = list; ctx.cacheSet('shmu-stations', list, 7 * 86400e3); }
  }
  return new Map((cached ?? []).map((s: ShmuStationMeta) => [s.id, s]));
}

/**
 * Current weather for Bratislava, overriding the engine's model-only adapter with real station observations:
 * NOAA Aviation Weather METAR (LZIB), SHMÚ OpenData 1-minute AWS stations (CC BY 4.0), and Open-Meteo for
 * upper cloud layers, precipitation rates and fallback.
 */
export default defineAdapter({
  id: 'weather-now',
  intervalMs: 5 * 60e3,
  staleAfterMs: 40 * 60e3,
  async poll(ctx) {
    const [mRes, shmuRes, metaRes, omRes] = await Promise.allSettled([
      ctx.json<any[]>(AWC, { timeoutMs: 12e3 }),
      fetchLatestShmu(ctx),
      loadShmuStations(ctx),
      ctx.json<any>(OM + '&current=temperature_2m,apparent_temperature,dew_point_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,visibility,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,rain,snowfall,snow_depth,weather_code,is_day', { timeoutMs: 12e3 }),
    ]);

    const now = Date.now();
    const rawMetar = mRes.status === 'fulfilled' ? parseMetar(mRes.value?.[0]) : undefined;
    const metar = rawMetar && now - rawMetar.t < 100 * 60e3 ? rawMetar : undefined;
    const shmuMap = shmuRes.status === 'fulfilled' ? shmuRes.value : new Map<number, any>();
    const metaMap = metaRes.status === 'fulfilled' ? metaRes.value : new Map<number, ShmuStationMeta>();
    const om = omRes.status === 'fulfilled' ? omRes.value?.current : undefined;

    // Pick freshest Bratislava SHMU observation (prefer Airport 11816, then Koliba 11813, then Mlynska dolina 11810)
    const shmuPrimary = [11816, 11813, 11810].map((id) => shmuMap.get(id)).find((x) => {
      const t = shmuTime(x?.minuta); return t != null && now - t < 90 * 60e3;
    });
    const shmuT = shmuPrimary ? shmuTime(shmuPrimary.minuta) : undefined;

    if (!metar && !shmuPrimary && !om) throw new Error('no Bratislava weather from METAR, SHMU or Open-Meteo');

    const per = om ? 3600 / (om.interval || 900) : 0;
    const pct = (v: unknown) => (num(v) !== undefined ? (v as number) / 100 : undefined);
    const band = (lo: number, hi: number) => {
      const l = metar?.layers.filter((x) => x.baseM !== undefined && x.baseM >= lo && x.baseM < hi);
      return l?.length ? Math.max(...l.map((x) => x.amount)) : undefined;
    };
    const sky = !!metar?.layers.length;
    const low = band(0, 2000) ?? (sky ? 0 : pct(om?.cloud_cover_low));
    const mid = band(2000, 6000) ?? pct(om?.cloud_cover_mid);
    const high = band(6000, 2e4) ?? pct(om?.cloud_cover_high);
    const cloud = sky ? Math.max(...metar!.layers.map((l) => l.amount), mid ?? 0, high ?? 0) : pct(om?.cloud_cover);

    const tempC = num(shmuPrimary?.t) ?? metar?.tempC ?? num(om?.temperature_2m);
    const dewC = metar?.dewC ?? num(om?.dew_point_2m);
    const windMps = num(shmuPrimary?.vie_pr_rych) ?? metar?.windMps ?? num(om?.wind_speed_10m);
    const windDir = num(shmuPrimary?.vie_pr_smer) ?? metar?.windDir ?? num(om?.wind_direction_10m);
    const gustMps = num(shmuPrimary?.vie_max_rych) ?? metar?.gustMps ?? num(om?.wind_gusts_10m);
    const humidity = num(shmuPrimary?.vlh_rel) ?? rh(tempC, dewC) ?? num(om?.relative_humidity_2m);
    const pressureHpa = metar?.pressureHpa ?? num(om?.pressure_msl);
    const wx: Wx = metar?.wx ?? (om ? wmoCondition(num(om.weather_code) ?? 0, cloud ?? 0) : (cloud ?? 0) >= 0.55 ? 'cloudy' : 'clear');
    const sn = num(om?.snowfall);
    const shmuSnowCm = validShmuSnowCm(shmuPrimary?.sneh_pokr, tempC);
    const depthM = shmuSnowCm !== undefined ? shmuSnowCm / 100 : num(om?.snow_depth);
    const shmuPrecipMmH = num(shmuPrimary?.zra_uhrn) !== undefined ? shmuPrimary.zra_uhrn * 60 : undefined;
    const obsT = Math.max(metar?.t ?? 0, shmuT ?? 0) || ts(om?.time) || now;
    const observed = Boolean(metar || shmuPrimary);

    const sources = [
      metar ? 'LZIB METAR (aviationweather.gov)' : undefined,
      shmuPrimary ? `SHMU AWS ${shmuPrimary.ind_kli} (CC BY 4.0)` : undefined,
      om ? `Open-Meteo${observed ? ' (upper cloud, precip rate, gaps)' : ' (model)'}` : undefined,
    ].filter(Boolean);

    ctx.env('weather', clean({
      tempC: r(tempC),
      feelsC: r(observed ? feelsLike(tempC, windMps) : num(om?.apparent_temperature)),
      dewC: r(dewC),
      humidity: r(humidity, 0),
      windMps: r(windMps),
      windDir: r(windDir, 0),
      gustMps: r(gustMps),
      pressureHpa: r(pressureHpa),
      visibilityM: r(metar?.visibilityM ?? num(om?.visibility), 0),
      cloud: r(cloud, 2),
      cloudLow: r(low, 2),
      cloudMid: r(mid, 2),
      cloudHigh: r(high, 2),
      precipMmH: r(shmuPrecipMmH ?? (num(om?.precipitation) !== undefined ? om.precipitation * per : undefined), 2),
      rainMmH: r(num(om?.rain) !== undefined ? om.rain * per : undefined, 2),
      snowMmH: r(sn !== undefined ? sn * 10 * per : undefined, 2),
      snowDepthM: r(depthM, 3),
      text: WORDS[wx],
      isDay: om ? om.is_day === 1 : undefined,
      wx,
      sources,
    }), obsT, observed ? 'observed' : 'estimated');

    // Emit Bratislava-area SHMU automatic weather stations as live sensor entities
    const sensors: Entity[] = [];
    for (const [id, row] of shmuMap) {
      const st = metaMap.get(id); if (!st || !inBounds(st.lat, st.lon, 0.02)) continue;
      const t = shmuTime(row.minuta); if (!t || now - t > 2 * 3600e3) continue;
      const snowCm = validShmuSnowCm(row.sneh_pokr, num(row.t));
      const rd = readings([
        ['Temperature', num(row.t), '°C'],
        ['Wind', num(row.vie_pr_rych) !== undefined ? row.vie_pr_rych * 3.6 : undefined, 'km/h'],
        ['Wind gust', num(row.vie_max_rych) !== undefined ? row.vie_max_rych * 3.6 : undefined, 'km/h'],
        ['Humidity', num(row.vlh_rel), '%'],
        ['Station pressure', num(row.tlak), 'hPa'],
        ['Precipitation (1m)', num(row.zra_uhrn), 'mm'],
        ['Snow depth', snowCm, 'cm'],
      ]);
      if (!rd.length) continue;
      sensors.push({
        id: `weather-now:shmu-${id}`, kind: 'sensor', source: 'weather-now', basis: 'observed',
        label: `${st.name} weather station`, lat: st.lat, lon: st.lon, alt: st.alt, t, expires: now + 45 * 60e3,
        props: { readings: rd, status: 'SHMÚ automatic station', url: 'https://opendata.shmu.sk/' },
      });
    }
    ctx.setEntities(sensors);
  },
});
