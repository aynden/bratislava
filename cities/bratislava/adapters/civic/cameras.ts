import { defineAdapter } from '../../../../server/src/core/adapter.ts';
import { userAgent } from '../../../../server/src/core/http.ts';
import type { Entity } from '../../../../shared/model.ts';

interface CamDef {
  id: string;
  label: string;
  lat: number;
  lon: number;
  heading: number;
  entryUrl: string;
  pageUrl: string;
  attribution: string;
}

/** Publicly embeddable Bratislava skyline webcam (WebCamLive explicitly publishes <img> embed code). */
const CAMS: CamDef[] = [
  {
    id: 'castle-old-town',
    label: 'Bratislava Castle & Old Town, looking east',
    lat: 48.1436,
    lon: 17.0972,
    heading: 95,
    entryUrl: 'https://www.webcamlive.cz/camera_image.php?idCamera=985',
    pageUrl: 'https://www.webcamlive.cz/cs/webkamera/mesto-bratislava-bratislavsky-hrad-stare/985',
    attribution: 'WebCamLive.cz',
  },
];

export default defineAdapter({
  id: 'bratislava-cameras',
  intervalMs: 5 * 60e3,
  staleAfterMs: 30 * 60e3,
  async poll(ctx) {
    const out: Entity[] = [], now = Date.now();
    let ok = 0;
    for (const c of CAMS) {
      // Resolve any 302 redirect to the final direct HTTPS image URL because /api/img uses redirect:'error'
      const r = await fetch(c.entryUrl, {
        method: 'HEAD',
        redirect: 'follow',
        headers: { 'user-agent': userAgent() },
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15e3)]),
      }).catch(() => undefined);
      if (!r?.ok) continue;
      const ct = r.headers.get('content-type') ?? '';
      if (!/^image\/(jpe?g|png|webp)/i.test(ct) || !r.url.startsWith('https://')) continue;
      const lm = Date.parse(r.headers.get('last-modified') ?? '');
      const t = Number.isFinite(lm) ? lm : now;
      ok++;
      if (now - t > 2 * 3600e3) continue; // skip frozen stills older than 2 hours
      out.push({
        id: `bratislava-cameras:${c.id}`,
        kind: 'camera',
        source: 'bratislava-cameras',
        basis: 'observed',
        label: c.label,
        lat: c.lat,
        lon: c.lon,
        heading: c.heading,
        t,
        expires: now + 30 * 60e3,
        props: {
          image: r.url,
          attribution: c.attribution,
          status: 'Live still updated every few minutes',
          url: c.pageUrl,
        },
      });
    }
    if (!ok) throw new Error('no Bratislava webcam responded');
    ctx.setEntities(out);
  },
});
