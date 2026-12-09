import { defineAdapter, plain, ts, xmlAll, xmlText } from '../../../../server/src/core/adapter.ts';
import type { CityEvent } from '../../../../shared/model.ts';

const RSS_URL = 'https://dpb.sk/rss?projection=128';

/** Verified real coordinates for major Bratislava hubs/venues explicitly mentioned in DPB notices. */
const PLACES: [RegExp, string, number, number][] = [
  [/národn[ée]ho futbalov[ée]ho štadi[óo]na|teheln[ée] pole/i, 'Tehelné pole', 48.1636, 17.1369],
  [/hlavn[áa] stanica/i, 'Hlavná stanica', 48.1578, 17.1069],
  [/zochova/i, 'Zochova', 48.1456, 17.1027],
  [/trnavsk[ée] m[ýy]to/i, 'Trnavské mýto', 48.1583, 17.1277],
  [/račianske m[ýy]to/i, 'Račianske mýto', 48.1589, 17.1194],
  [/hodžovo n[áa]mestie/i, 'Hodžovo námestie', 48.1489, 17.1077],
  [/n[áa]mestie snp|kamenn[ée] n[áa]mestie/i, 'Námestie SNP', 48.1453, 17.1112],
  [/most snp/i, 'Most SNP', 48.1387, 17.1045],
  [/autobusov[áa] stanica|nivy/i, 'Nivy', 48.1466, 17.1286],
  [/letisko/i, 'Bratislava Airport (BTS)', 48.1702, 17.2127],
  [/dev[íi]nska nov[áa] ves/i, 'Devínska Nová Ves', 48.2094, 16.9765],
  [/dev[íi]n\b/i, 'Devín', 48.1738, 16.9834],
  [/petržalk/i, 'Petržalka', 48.1174, 17.1119],
  [/karlova ves|dlh[ée] diely/i, 'Karlova Ves', 48.1585, 17.0558],
  [/d[úu]bravk/i, 'Dúbravka', 48.1873, 17.0372],
  [/ru[žz]inov/i, 'Ružinov', 48.1526, 17.1597],
  [/podunajsk[ée] biskupice|vrakuň/i, 'Podunajské Biskupice', 48.1319, 17.2045],
  [/lachova/i, 'Lachova, Petržalka', 48.1225, 17.1189],
];

export function parseDpbRss(xml: string, now = Date.now()): CityEvent[] {
  const out: CityEvent[] = [];
  for (const item of xmlAll(xml, 'item')) {
    const title = plain(xmlText(item.inner, 'title'), 180);
    if (!title) continue;
    const link = xmlText(item.inner, 'link').replace(':443/', '/');
    const guid = xmlText(item.inner, 'guid') || link || title;
    const desc = plain(xmlText(item.inner, 'description'), 360);
    const pubT = ts(xmlText(item.inner, 'pubDate')) ?? now;
    const slug = guid.replace(/^https?:\/\/[^/]+/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 64);

    // Extract affected line numbers only from explicit line clauses ("linka 29", "linky 20, 25, 26, 29 a 92", "liniek 60 a 88")
    const lineClauses = [...(title + ' ' + desc).matchAll(/\blin(?:k(?:a|y|u|ou|e|ami|ách)|iek)\s+([NX]?\d{1,3}(?:(?:\s*,\s*|\s+a\s+)[NX]?\d{1,3})*)/gi)];
    const lines = [...new Set(lineClauses.flatMap((m) => m[1].match(/[NX]?\d{1,3}/g) ?? []))].slice(0, 10);

    const hit = PLACES.find(([re]) => re.test(title));
    const severe = /výluka|uzávierk|preruš|zrušen|odklon/i.test(title);
    const detail = desc && desc !== title ? desc : undefined;

    out.push({
      id: `dpb-alerts:${slug}`,
      kind: 'transit-alert',
      source: 'dpb-alerts',
      title,
      detail,
      ...(hit ? { place: hit[1], lat: hit[2], lon: hit[3] } : {}),
      t: pubT,
      severity: severe ? 2 : 1,
      basis: 'observed',
      url: link || 'https://dpb.sk/sk/filter/zmeny-a-obmedzenia',
      expires: now + 2 * 3600e3,
      props: { agency: 'DPB', routes: lines.length ? lines.join(', ') : undefined },
    });
  }
  return out.slice(0, 30);
}

/** Official Dopravný podnik Bratislava (DPB) live transit disruptions, detours and match-day reinforcements RSS. */
export default defineAdapter({
  id: 'dpb-alerts',
  intervalMs: 10 * 60e3,
  staleAfterMs: 60 * 60e3,
  async poll(ctx) {
    const xml = await ctx.text(RSS_URL, { timeoutMs: 15e3 });
    ctx.setEvents(parseDpbRss(xml));
  },
});
