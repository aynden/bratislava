import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { CENTER, inBounds, type Entity } from '../../../../shared/model.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';

const SC_URL = 'https://data.sensor.community/airrohr/v1/filter/box=48.00,16.93,48.27,17.30';
const OM_AQ_URL = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${CENTER.lat}&longitude=${CENTER.lon}&current=european_aqi,pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone,dust,uv_index&timeformat=unixtime`;

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const eaqiLabel = (aqi?: number) => {
  if (aqi === undefined) return 'CAMS air quality model';
  if (aqi <= 20) return 'Good';
  if (aqi <= 40) return 'Fair';
  if (aqi <= 60) return 'Moderate';
  if (aqi <= 80) return 'Poor';
  if (aqi <= 100) return 'Very poor';
  return 'Extremely poor';
};

/** Citizen air quality & microclimate sensors across Bratislava (Sensor.Community, ODbL 1.0 / CC BY 4.0). */
const sensorCommunity = defineAdapter({
  id: 'sensor-community-ba',
  intervalMs: 5 * 60e3,
  staleAfterMs: 30 * 60e3,
  async poll(ctx) {
    const rows = await ctx.json<any[]>(SC_URL, { timeoutMs: 20e3 });
    if (!Array.isArray(rows)) throw new Error('bad Sensor.Community response');
    const now = Date.now();
    const byLoc = new Map<string, { lat: number; lon: number; t: number; alt?: number; pm25?: number; pm10?: number; temp?: number; rh?: number; hpa?: number }>();

    for (const r of rows) {
      const loc = r?.location;
      if (!loc || loc.indoor === 1) continue;
      const lat = num(loc.latitude), lon = num(loc.longitude);
      if (lat === undefined || lon === undefined || !inBounds(lat, lon)) continue;
      const rawT = typeof r.timestamp === 'string' ? r.timestamp.replace(' ', 'T') + 'Z' : r.timestamp;
      const t = ts(rawT) ?? now;
      if (now - t > 2 * 3600e3) continue;

      const key = String(loc.id ?? `${lat.toFixed(4)},${lon.toFixed(4)}`);
      let s = byLoc.get(key);
      if (!s) { s = { lat, lon, t, alt: num(loc.altitude) }; byLoc.set(key, s); }
      s.t = Math.max(s.t, t);

      for (const v of r.sensordatavalues ?? []) {
        const val = num(v?.value);
        if (val === undefined) continue;
        const vt = String(v.value_type ?? '');
        if (vt === 'P2' && val >= 0 && val < 1000) s.pm25 = val;
        else if (vt === 'P1' && val >= 0 && val < 1500) s.pm10 = val;
        else if (vt === 'temperature' && val > -45 && val < 55) s.temp = val;
        else if (vt === 'humidity' && val >= 0 && val <= 100) s.rh = val;
        else if (vt === 'pressure_at_sealevel' && val > 85000 && val < 110000) s.hpa = val / 100;
        else if (vt === 'pressure' && s.hpa === undefined && val > 85000 && val < 110000) s.hpa = val / 100;
      }
    }

    const out: Entity[] = [];
    const pm25s: number[] = [], pm10s: number[] = [];
    for (const [locId, s] of byLoc) {
      const rd = readings([
        ['PM2.5', s.pm25, 'µg/m³'],
        ['PM10', s.pm10, 'µg/m³'],
        ['Temperature', s.temp, '°C'],
        ['Humidity', s.rh, '%'],
        ['Pressure', s.hpa, 'hPa'],
      ]);
      if (!rd.length) continue;
      if (s.pm25 !== undefined) pm25s.push(s.pm25);
      if (s.pm10 !== undefined) pm10s.push(s.pm10);
      out.push({
        id: `sensor-community-ba:${locId}`,
        kind: 'sensor',
        source: 'sensor-community-ba',
        basis: 'observed',
        label: s.pm25 !== undefined ? `Air sensor #${locId}` : `Weather sensor #${locId}`,
        lat: s.lat,
        lon: s.lon,
        alt: s.alt,
        t: s.t,
        expires: now + 30 * 60e3,
        props: {
          readings: rd,
          status: s.pm25 !== undefined ? `PM2.5 ${s.pm25.toFixed(1)} µg/m³` : 'Citizen microclimate sensor',
          url: 'https://maps.sensor.community/#12/48.1486/17.1077',
        },
      });
    }
    if (!out.length) throw new Error('no outdoor Sensor.Community readings in Bratislava');

    const med = (arr: number[]) => {
      if (!arr.length) return undefined;
      const s = [...arr].sort((a, b) => a - b);
      return Math.round(s[Math.floor(s.length / 2)] * 10) / 10;
    };
    const newest = Math.max(...out.map((e) => e.t));
    ctx.env('airQuality', {
      pm25Median: med(pm25s),
      pm10Median: med(pm10s),
      pmStations: pm25s.length,
      totalStations: out.length,
    }, newest, 'observed');
    ctx.setEntities(out);
  },
});

/** Hourly European AQI and pollutant model for Bratislava (Open-Meteo CAMS, CC BY 4.0 non-commercial). */
const openMeteoAq = defineAdapter({
  id: 'open-meteo-aq',
  intervalMs: 15 * 60e3,
  staleAfterMs: 2 * 3600e3,
  async poll(ctx) {
    const d = await ctx.json<any>(OM_AQ_URL, { timeoutMs: 15e3 });
    const c = d?.current, t = ts(c?.time);
    if (!c || !t) throw new Error('no current Open-Meteo air quality');
    const aqi = num(c.european_aqi), pm25 = num(c.pm2_5), pm10 = num(c.pm10);
    const no2 = num(c.nitrogen_dioxide), o3 = num(c.ozone), so2 = num(c.sulphur_dioxide), co = num(c.carbon_monoxide), uv = num(c.uv_index);
    const status = eaqiLabel(aqi);

    ctx.env('airQualityModel', {
      europeanAqi: aqi,
      status,
      pm25,
      pm10,
      no2,
      o3,
      so2,
      co,
      uvIndex: uv,
    }, t, 'estimated');

    ctx.setEntities([{
      id: 'open-meteo-aq:center',
      kind: 'sensor',
      source: 'open-meteo-aq',
      basis: 'estimated',
      label: 'Bratislava air quality (CAMS model)',
      lat: CENTER.lat,
      lon: CENTER.lon,
      t,
      expires: Date.now() + 2 * 3600e3,
      props: {
        readings: readings([
          ['European AQI', aqi, 'EAQI'],
          ['PM2.5', pm25, 'µg/m³'],
          ['PM10', pm10, 'µg/m³'],
          ['NO₂', no2, 'µg/m³'],
          ['Ozone (O₃)', o3, 'µg/m³'],
          ['UV index', uv, ''],
        ]),
        status,
        url: 'https://open-meteo.com/en/docs/air-quality-api',
      },
    }]);
  },
});

export default [sensorCommunity, openMeteoAq];
