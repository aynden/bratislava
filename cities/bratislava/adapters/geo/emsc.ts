import { defineAdapter, distM, ts } from '../../../../server/src/core/adapter.ts';
import { CENTER, type CityEvent } from '../../../../shared/model.ts';

/** ~400 km radius around Bratislava (3.6°) — catches Little Carpathians, Vienna Basin, Hungary, Austria & Slovenia micro-seismicity. */
const URL = `https://www.seismicportal.eu/fdsnws/event/1/query?format=json&lat=${CENTER.lat}&lon=${CENTER.lon}&maxradius=3.6&limit=25`;

const regionTitle = (s: string) => s
  .toLowerCase()
  .replace(/\b\w/g, (c) => c.toUpperCase())
  .replace(/\bBorder Region\b/i, 'border region');

/** European-Mediterranean Seismological Centre (EMSC) recent regional earthquakes around Bratislava. */
export default defineAdapter({
  id: 'emsc-earthquakes',
  intervalMs: 10 * 60e3,
  staleAfterMs: 60 * 60e3,
  async poll(ctx) {
    const now = Date.now();
    const start = new Date(now - 14 * 86400e3).toISOString().slice(0, 10);
    const d = await ctx.json<any>(`${URL}&start=${start}`, { timeoutMs: 20e3 });
    const out: CityEvent[] = [];
    for (const f of d?.features ?? []) {
      const p = f?.properties ?? {};
      const coords = f?.geometry?.coordinates ?? [];
      const lon = Number(p.lon ?? coords[0]), lat = Number(p.lat ?? coords[1]);
      const depth = Number(p.depth ?? coords[2] ?? 0);
      const mag = Number(p.mag);
      const t = ts(p.time);
      if (!t || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(mag)) continue;
      if (now - t > 14 * 86400e3) continue;
      const km = Math.round(distM(lat, lon, CENTER.lat, CENTER.lon) / 1000);
      const region = regionTitle(String(p.flynn_region ?? 'Central Europe'));
      const evId = String(p.source_id ?? f.id ?? `${t}-${mag}`);
      out.push({
        id: `emsc-earthquakes:${evId}`,
        kind: 'earthquake',
        source: 'emsc-earthquakes',
        title: `Magnitude ${mag.toFixed(1)} earthquake, ${region}`,
        detail: `${km} km from Bratislava, ${Math.max(0, Math.round(depth))} km deep (EMSC ${p.magtype ?? 'M'}).`,
        lat,
        lon,
        place: region,
        t,
        start: t,
        severity: mag >= 3.5 ? 2 : mag >= 2.3 ? 1 : 0,
        basis: now - t < 48 * 3600e3 ? 'observed' : 'historical',
        url: `https://www.emsc-csem.org/Earthquake_information/earthquake.php?id=${encodeURIComponent(String(p.source_id ?? f.id ?? ''))}`,
        expires: t + 14 * 86400e3,
        props: { mag, depthKm: Math.round(depth), km, catalog: p.source_catalog ?? 'EMSC', local: true },
      });
    }
    ctx.setEvents(out);
  },
});
