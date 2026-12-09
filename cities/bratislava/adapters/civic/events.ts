import { defineAdapter, plain, redact, ts, xmlAll, xmlText } from '../../../../server/src/core/adapter.ts';
import type { CityEvent, EventKind } from '../../../../shared/model.ts';

const VISIT_BA = 'https://www.visitbratislava.com/wp-json/wp/v2/events?per_page=20';
const BKIS = 'https://www.bkis.sk/wp-json/wp/v2/aktualne-podujatia?per_page=20';
const CITY_RSS = 'https://www.bratislava.sk/api/feed';

/** Verified coordinates of major Bratislava cultural, civic and sports venues; unmatched items stay area-wide. */
const VENUES: [RegExp, string, number, number][] = [
  [/\bSND\b|slovak national theatre|slovensk[ée] n[áa]rodn[ée] divadlo/i, 'Slovak National Theatre', 48.1402, 17.1225],
  [/reduta|filharm[óo]ni|philharmonic/i, 'Slovak Philharmonic (Reduta)', 48.1419, 17.1103],
  [/\bDPOH\b|divadlo pavla orsz[áa]gha hviezdoslava/i, 'DPOH Theatre', 48.1436, 17.1101],
  [/bratislavsk[ýy] hrad|bratislava castle/i, 'Bratislava Castle', 48.1422, 17.1000],
  [/star[áa] radnica|old town hall|hlavn[ée] n[áa]mestie|main square/i, 'Main Square (Hlavné námestie)', 48.1436, 17.1089],
  [/primaci[áa]ln|primate'?s palace/i, 'Primate’s Palace', 48.1437, 17.1096],
  [/hviezdoslavovo n[áa]mestie/i, 'Hviezdoslavovo námestie', 48.1420, 17.1083],
  [/\bSNG\b|slovensk[áa] n[áa]rodn[áa] gal[ée]ria|slovak national gallery/i, 'Slovak National Gallery', 48.1401, 17.1086],
  [/gal[ée]ria mesta bratislavy|\bGMB\b|mirbach|p[áa]lffy/i, 'Bratislava City Gallery', 48.1449, 17.1080],
  [/danubiana/i, 'Danubiana Meulensteen Art Museum', 48.0352, 17.2307],
  [/teheln[ée] pole|n[áa]rodn[ýy] futbalov[ýy] štadi[óo]n/i, 'Tehelné pole', 48.1636, 17.1369],
  [/ondrej nepela|tipos ar[ée]na|zimn[ýy] štadi[óo]n/i, 'Ondrej Nepela Arena', 48.1609, 17.1366],
  [/incheba/i, 'Incheba Expo', 48.1342, 17.0996],
  [/star[áa] tr[žz]nica|old market hall/i, 'Old Market Hall (Stará tržnica)', 48.1447, 17.1112],
  [/nov[áa] cvernovka/i, 'Nová Cvernovka', 48.1743, 17.1319],
  [/\bA4\b|priestor s[úu]časnej kult[úu]ry/i, 'A4 Cultural Space', 48.1476, 17.1135],
  [/\bZOO\b|zoologick/i, 'ZOO Bratislava', 48.1610, 17.0748],
  [/dev[íi]n\b/i, 'Devín', 48.1738, 16.9834],
  [/eurovea/i, 'Eurovea', 48.1404, 17.1213],
  [/sad janka kr[áa][ľl]a/i, 'Sad Janka Kráľa', 48.1355, 17.1088],
];

function classify(text: string, fallback: EventKind): EventKind {
  if (/futbal|hokej|hockey|football|match|z[áa]pas|marathon|beh\b|sport|šport/i.test(text)) return 'sports';
  if (/festival|trhy|market|vianočn/i.test(text)) return /trhy|market/i.test(text) ? 'market' : 'festival';
  if (/opera|ballet|balet|divadl|theatre|theater|stage/i.test(text)) return 'theater';
  if (/koncert|concert|symphon|filharm|jazz|music|hudb/i.test(text)) return 'concert';
  if (/film|kino|cinema|screening/i.test(text)) return 'film';
  if (/v[ýy]stav|exhibition|gal[ée]ri|gallery|m[úu]ze|museum|umen[íi]|art\b/i.test(text)) return 'museum';
  if (/predn[áa]šk|lecture|talk|diskusi|prech[áa]dzk|walk|tour/i.test(text)) return 'lecture';
  return fallback;
}

export function matchVenue(text: string): { place: string; lat: number; lon: number } | undefined {
  const hit = VENUES.find(([re]) => re.test(text));
  return hit ? { place: hit[1], lat: hit[2], lon: hit[3] } : undefined;
}

/**
 * Bratislava cultural, tourism and civic events from Visit Bratislava (BTB),
 * BKIS (Bratislava Cultural and Information Centre), and Bratislava.sk official news RSS.
 */
export default defineAdapter({
  id: 'bratislava-events',
  intervalMs: 30 * 60e3,
  staleAfterMs: 3 * 3600e3,
  async poll(ctx) {
    const [vbRes, bkisRes, rssRes] = await Promise.allSettled([
      ctx.json<any[]>(VISIT_BA, { timeoutMs: 15e3 }),
      ctx.json<any[]>(BKIS, { timeoutMs: 15e3 }),
      ctx.text(CITY_RSS, { timeoutMs: 15e3 }),
    ]);

    if (vbRes.status === 'rejected' && bkisRes.status === 'rejected' && rssRes.status === 'rejected') {
      throw new Error('no Bratislava event or civic feeds responded');
    }

    const now = Date.now();
    const out: CityEvent[] = [];

    if (vbRes.status === 'fulfilled' && Array.isArray(vbRes.value)) {
      for (const item of vbRes.value.slice(0, 20)) {
        const title = plain(item?.title?.rendered, 140);
        if (!title) continue;
        const body = redact(plain(item?.excerpt?.rendered || item?.content?.rendered, 320));
        const t = ts(item.modified_gmt ? item.modified_gmt + 'Z' : item.date) ?? now;
        const loc = matchVenue(`${title} ${body}`);
        out.push({
          id: `bratislava-events:vb-${item.id}`,
          kind: classify(`${title} ${body}`, 'community'),
          source: 'bratislava-events',
          title,
          detail: body || undefined,
          ...loc,
          t,
          severity: 0,
          basis: 'scheduled',
          url: typeof item.link === 'string' ? item.link : 'https://www.visitbratislava.com/events/',
          expires: now + 24 * 3600e3,
          props: { publisher: 'Visit Bratislava' },
        });
      }
    }

    if (bkisRes.status === 'fulfilled' && Array.isArray(bkisRes.value)) {
      for (const item of bkisRes.value.slice(0, 15)) {
        const title = plain(item?.title?.rendered, 140);
        if (!title) continue;
        const body = redact(plain(item?.excerpt?.rendered || item?.content?.rendered, 320));
        const t = ts(item.modified_gmt ? item.modified_gmt + 'Z' : item.date) ?? now;
        const loc = matchVenue(`${title} ${body}`);
        out.push({
          id: `bratislava-events:bkis-${item.id}`,
          kind: classify(`${title} ${body}`, 'community'),
          source: 'bratislava-events',
          title,
          detail: body || undefined,
          ...loc,
          t,
          severity: 0,
          basis: 'scheduled',
          url: typeof item.link === 'string' ? item.link : 'https://www.bkis.sk/',
          expires: now + 24 * 3600e3,
          props: { publisher: 'BKIS' },
        });
      }
    }

    if (rssRes.status === 'fulfilled' && rssRes.value) {
      for (const item of xmlAll(rssRes.value, 'item').slice(0, 12)) {
        const title = plain(xmlText(item.inner, 'title'), 150);
        if (!title) continue;
        const link = xmlText(item.inner, 'link');
        const desc = redact(plain(xmlText(item.inner, 'description'), 300));
        const pubT = ts(xmlText(item.inner, 'pubDate')) ?? now;
        if (now - pubT > 14 * 86400e3) continue;
        const loc = matchVenue(`${title} ${desc}`);
        const slug = (xmlText(item.inner, 'guid') || link || title).replace(/^https?:\/\/[^/]+/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 56);
        out.push({
          id: `bratislava-events:city-${slug}`,
          kind: 'news',
          source: 'bratislava-events',
          title,
          detail: desc && desc !== title ? desc : undefined,
          ...loc,
          t: pubT,
          severity: 0,
          basis: 'observed',
          url: link || 'https://bratislava.sk/',
          expires: now + 24 * 3600e3,
          props: { publisher: 'Mesto Bratislava' },
        });
      }
    }

    ctx.setEvents(out.slice(0, 50));
  },
});
