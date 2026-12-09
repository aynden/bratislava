import { defineAdapter, ts } from '../../../../server/src/core/adapter.ts';
import { inBounds, type Entity } from '../../../../shared/model.ts';
import { readings } from '../../../../server/src/adapters/env/_readings.ts';

const BASE = 'https://services8.arcgis.com/pRlN1m0su5BYaFAS/arcgis/rest/services';

const FEEDS: [mode: 'bike' | 'ped' | 'vehicle', slug: string][] = [
  ['bike', 'Počet_prejazdov_cyklistov_podľa_sčítačov_za_hodinu_-_test'],
  ['ped', 'Počet_prechádzajúcich_chodcov_podľa_sčítačov_za_hodinu_-_test'],
  ['vehicle', 'Počet_prejazdov_vozidiel_podľa_sčítačov_za_hodinu_-_test'],
];

export interface CounterBucket {
  name: string;
  lat: number;
  lon: number;
  t: number;
  dirTo?: string;
  dirFrom?: string;
  modes: Partial<Record<'bike' | 'ped' | 'vehicle', { lastHour: number; dayTotal: number; maxT: number }>>;
}

export function aggregateCounters(
  batches: { mode: 'bike' | 'ped' | 'vehicle'; rows: Record<string, any>[] }[],
): CounterBucket[] {
  const by = new Map<string, CounterBucket>();
  for (const { mode, rows } of batches) {
    // First determine newest timestamp per site for this mode so we compute a rolling 24h sum from each site's newest bucket
    const siteRows = new Map<string, { lat: number; lon: number; dirTo?: string; dirFrom?: string; items: { t: number; total: number }[] }>();
    for (const a of rows) {
      const name = String(a?.NAZOV ?? '').trim();
      const lat = Number(a?.ZEMEPISNA_SIRKA), lon = Number(a?.ZEMEPISNA_DLZKA);
      const t = ts(a?.DATUM_A_CAS);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || !t) continue;
      const total = Math.max(0, Number(a.POCET_DO ?? 0)) + Math.max(0, Number(a.POCET_Z ?? 0));
      let s = siteRows.get(name);
      if (!s) {
        s = { lat, lon, dirTo: a.SMER_DO ? String(a.SMER_DO) : undefined, dirFrom: a.SMER_Z ? String(a.SMER_Z) : undefined, items: [] };
        siteRows.set(name, s);
      }
      s.items.push({ t, total });
    }

    for (const [name, s] of siteRows) {
      s.items.sort((x, y) => y.t - x.t);
      const maxT = s.items[0].t;
      const lastHour = s.items[0].total;
      const dayTotal = s.items.filter((x) => maxT - x.t < 24 * 3600e3).reduce((acc, x) => acc + x.total, 0);
      let b = by.get(name);
      if (!b) {
        b = { name, lat: s.lat, lon: s.lon, t: maxT, dirTo: s.dirTo, dirFrom: s.dirFrom, modes: {} };
        by.set(name, b);
      }
      b.t = Math.max(b.t, maxT);
      b.modes[mode] = { lastHour, dayTotal, maxT };
    }
  }
  return [...by.values()];
}

/**
 * Bratislava automated hourly bicycle, pedestrian and vehicle counters from data.bratislava.sk (CC BY 4.0).
 * Source id contains "count" so entities automatically map to the UI's "Bike & traffic counters" layer.
 */
export default defineAdapter({
  id: 'bratislava-counters',
  intervalMs: 30 * 60e3,
  staleAfterMs: 4 * 3600e3,
  async poll(ctx) {
    const since = new Date(Date.now() - 72 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    const where = encodeURIComponent(`DATUM_A_CAS >= TIMESTAMP '${since}'`);
    const q = `where=${where}&outFields=NAZOV,ZEMEPISNA_SIRKA,ZEMEPISNA_DLZKA,SMER_DO,SMER_Z,DATUM_A_CAS,POCET_DO,POCET_Z&orderByFields=DATUM_A_CAS+DESC&resultRecordCount=1000&f=json`;
    const settled = await Promise.allSettled(
      FEEDS.map(async ([mode, slug]) => {
        const url = `${BASE}/${encodeURIComponent(slug)}/FeatureServer/0/query?${q}`;
        const d = await ctx.json<any>(url, { timeoutMs: 30e3 });
        return { mode, rows: (d?.features ?? []).map((f: any) => f?.attributes).filter(Boolean) as Record<string, any>[] };
      }),
    );
    const ok = settled.filter((r): r is PromiseFulfilledResult<{ mode: 'bike' | 'ped' | 'vehicle'; rows: Record<string, any>[] }> => r.status === 'fulfilled').map((r) => r.value);
    if (!ok.length) throw new Error('no Bratislava mobility counter feeds responded');

    const buckets = aggregateCounters(ok);
    const now = Date.now();
    const out: Entity[] = [];
    for (const b of buckets) {
      if (!inBounds(b.lat, b.lon)) continue;
      const rd = readings([
        ['Cyclists (24h)', b.modes.bike?.dayTotal, 'trips'],
        ['Cyclists (latest hr)', b.modes.bike?.lastHour, 'trips/h'],
        ['Pedestrians (24h)', b.modes.ped?.dayTotal, 'trips'],
        ['Vehicles (24h)', b.modes.vehicle?.dayTotal, 'trips'],
        ['Vehicles (latest hr)', b.modes.vehicle?.lastHour, 'trips/h'],
      ]);
      if (!rd.length) continue;
      const cleanName = b.name.replace(/^#\d+\s*-\s*/, '');
      const slugId = b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      out.push({
        id: `bratislava-counters:${slugId}`,
        kind: 'sensor',
        source: 'bratislava-counters',
        basis: 'observed',
        label: `${cleanName} mobility counter`,
        lat: b.lat,
        lon: b.lon,
        t: b.t,
        expires: now + 6 * 3600e3,
        props: {
          readings: rd,
          status: b.dirTo && b.dirFrom ? `${b.dirTo} ↔ ${b.dirFrom}` : 'City automated counter',
          url: 'https://data.bratislava.sk/',
        },
      });
    }
    if (!out.length) throw new Error('no Bratislava counter stations in bounds');
    ctx.setEntities(out);
  },
});
