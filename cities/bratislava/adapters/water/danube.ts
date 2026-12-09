import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { inBounds, type CityEvent, type Entity } from '../../../../shared/model.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';

const NOEL_MAPLIST = 'https://www.noel.gv.at/wasserstand/kidata/maplist/MapList.json';
/** GloFAS 5 km grid cell on the Danube mainstem entering Bratislava (city center snaps off-channel to 0.05 m³/s). */
const GLOFAS = 'https://flood-api.open-meteo.com/v1/flood?latitude=48.150&longitude=16.940&daily=river_discharge,river_discharge_mean,river_discharge_max,river_discharge_min&past_days=2&forecast_days=7';

const STATIONS: Record<string, { label: string; river: string; primary?: boolean }> = {
  '207407': { label: 'Danube — Devín (Thebnerstraßl)', river: 'Danube', primary: true },
  '207274': { label: 'Danube — Hainburg', river: 'Danube' },
  '207373': { label: 'Danube — Wildungsmauer', river: 'Danube' },
  '207332': { label: 'Morava — Marchegg', river: 'Morava' },
  '207324': { label: 'Morava — Angern', river: 'Morava' },
};

export interface GaugeSnapshot {
  id: string;
  label: string;
  river: string;
  lat: number;
  lon: number;
  t: number;
  levelCm?: number;
  dischargeM3s?: number;
  waterTempC?: number;
  forecastLevelCm?: number;
  forecastDischargeM3s?: number;
  forecastAt?: number;
}

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function parseNoelGauges(list: any[], now = Date.now()): GaugeSnapshot[] {
  const by = new Map<string, GaugeSnapshot>();
  for (const item of Array.isArray(list) ? list : []) {
    const id = String(item?.Stationnumber ?? '');
    const meta = STATIONS[id];
    if (!meta) continue;
    const val = num(item.Value);
    const t = ts(item.Timestamp);
    const lat = num(item.Lat), lon = num(item.Long);
    if (val === undefined || !t || lat === undefined || lon === undefined) continue;

    let g = by.get(id);
    if (!g) {
      g = { id, label: meta.label, river: meta.river, lat, lon, t: 0 };
      by.set(id, g);
    }
    const p = String(item.Parameter ?? '');
    if (p === 'Wasserstand' && now - t < 12 * 3600e3) { g.levelCm = val; g.t = Math.max(g.t, t); }
    else if (p === 'Durchfluss' && now - t < 12 * 3600e3) { g.dischargeM3s = val; g.t = Math.max(g.t, t); }
    else if (p === 'Wassertemperatur' && now - t < 12 * 3600e3) { g.waterTempC = val; g.t = Math.max(g.t, t); }
    else if (p === 'WasserstandPrognose' && t > now - 3600e3) { g.forecastLevelCm = val; g.forecastAt = t; }
    else if (p === 'DurchflussPrognose' && t > now - 3600e3) { g.forecastDischargeM3s = val; g.forecastAt = g.forecastAt ?? t; }
  }
  return [...by.values()].filter((g) => g.t > 0);
}

/**
 * Live 5-minute observed Danube & Morava river gauges from Land Niederösterreich (CC BY 4.0),
 * anchored by Devín / Thebnerstraßl right at Bratislava's western border, supplemented by
 * Open-Meteo GloFAS 7-day Danube discharge forecast.
 */
export default defineAdapter({
  id: 'danube-hydro',
  intervalMs: 5 * 60e3,
  staleAfterMs: 40 * 60e3,
  async poll(ctx) {
    const now = Date.now();
    const list = await ctx.json<any[]>(NOEL_MAPLIST, { timeoutMs: 20e3 });
    const gauges = parseNoelGauges(list, now);
    if (!gauges.length) throw new Error('no current Danube/Morava gauges in Land NÖ MapList');

    // Cache GloFAS 7-day Danube discharge forecast for 3 hours
    let glofas = ctx.cacheGet<any>('glofas');
    if (!glofas) {
      const f = await ctx.json<any>(GLOFAS, { timeoutMs: 15e3 }).catch(() => null);
      if (f?.daily?.time?.length) {
        glofas = {
          lat: f.latitude, lon: f.longitude,
          days: f.daily.time.map((date: string, i: number) => ({
            date,
            dischargeM3s: num(f.daily.river_discharge?.[i]),
            maxM3s: num(f.daily.river_discharge_max?.[i]),
          })),
        };
        ctx.cacheSet('glofas', glofas, 3 * 3600e3);
      }
    }

    const entities: Entity[] = [];
    const events: CityEvent[] = [];
    for (const g of gauges) {
      const rd = readings([
        ['Water level', g.levelCm, 'cm'],
        ['Discharge', g.dischargeM3s, 'm³/s'],
        ['Water temperature', g.waterTempC, '°C'],
        ['48h forecast level', g.forecastLevelCm, 'cm'],
        ['48h forecast flow', g.forecastDischargeM3s, 'm³/s'],
      ]);
      if (!rd.length) continue;

      if (inBounds(g.lat, g.lon)) {
        const status = g.levelCm != null && g.levelCm >= 500 ? 'High water'
          : g.dischargeM3s != null && g.dischargeM3s < 900 ? 'Low water' : 'Normal flow';
        entities.push({
          id: `danube-hydro:${g.id}`,
          kind: 'gauge',
          source: 'danube-hydro',
          basis: 'observed',
          label: g.label,
          lat: g.lat,
          lon: g.lon,
          t: g.t,
          expires: now + 45 * 60e3,
          props: {
            readings: rd,
            river: g.river,
            status,
            url: `https://www.noel.gv.at/wasserstand/#/de/Messstellen/Details/${g.id}/Wasserstand/3Tage`,
          },
        });
      }

      if (g.id === '207407') {
        const highNow = (g.levelCm ?? 0) >= 500 || (g.dischargeM3s ?? 0) >= 4500;
        const highFc = !highNow && ((g.forecastLevelCm ?? 0) >= 500 || (g.forecastDischargeM3s ?? 0) >= 4500);
        if (highNow || highFc) {
          events.push({
            id: `danube-hydro:high-${g.id}`,
            kind: 'flood',
            source: 'danube-hydro',
            title: highNow
              ? `Danube high water at Devín: ${Math.round(g.levelCm ?? 0)} cm (${Math.round(g.dischargeM3s ?? 0)} m³/s)`
              : `Danube forecast to rise to ${Math.round(g.forecastLevelCm ?? 0)} cm at Devín`,
            detail: 'Observed and 48-hour forecast values from Land Niederösterreich Hydrographischer Dienst (raw operational gauge data).',
            lat: g.lat,
            lon: g.lon,
            place: 'Danube — Devín Gate',
            t: g.t,
            start: highNow ? g.t : g.forecastAt,
            severity: (g.levelCm ?? g.forecastLevelCm ?? 0) >= 650 ? 3 : 2,
            basis: highNow ? 'observed' : 'estimated',
            url: `https://www.noel.gv.at/wasserstand/#/de/Messstellen/Details/${g.id}/Wasserstand/3Tage`,
            expires: now + 6 * 3600e3,
            props: { levelCm: g.levelCm, dischargeM3s: g.dischargeM3s, forecastLevelCm: g.forecastLevelCm },
          });
        }
      }
    }

    const primary = gauges.find((g) => g.id === '207407') ?? gauges[0];
    const trend = primary.forecastLevelCm != null && primary.levelCm != null
      ? primary.forecastLevelCm - primary.levelCm > 15 ? 'rising'
        : primary.forecastLevelCm - primary.levelCm < -15 ? 'falling' : 'steady'
      : 'steady';

    ctx.env('river', {
      river: 'Danube',
      station: primary.label,
      stationId: primary.id,
      levelCm: primary.levelCm,
      dischargeM3s: primary.dischargeM3s,
      waterTempC: primary.waterTempC,
      forecastLevelCm: primary.forecastLevelCm,
      forecastDischargeM3s: primary.forecastDischargeM3s,
      trend,
      gauges: gauges.map((g) => ({
        id: g.id, name: g.label, river: g.river, levelCm: g.levelCm, dischargeM3s: g.dischargeM3s, waterTempC: g.waterTempC, t: g.t,
      })),
      glofas,
    }, primary.t, 'observed');

    ctx.setEntities(entities);
    ctx.setEvents(events);
  },
});
