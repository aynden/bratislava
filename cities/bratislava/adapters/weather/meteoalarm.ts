import { defineAdapter, ts, plain } from '../../../../server/src/core/adapter.ts';
import type { CityEvent } from '../../../../shared/model.ts';

const URL = 'https://feeds.meteoalarm.org/api/v1/warnings/feeds-slovakia';
/** Bratislava city (SK100) and surrounding Bratislava Region districts. */
const AREAS: Record<string, string> = {
  SK100: 'Bratislava',
  SK106: 'Malacky',
  SK107: 'Pezinok',
  SK108: 'Senec',
};

const severityOf = (s: unknown): 0 | 1 | 2 | 3 => {
  const v = String(s ?? '').toLowerCase();
  if (v === 'extreme') return 3;
  if (v === 'severe') return 2;
  if (v === 'moderate') return 1;
  return 0;
};

const sentence = (s: string) => {
  const t = plain(s, 120);
  return t ? t[0].toUpperCase() + t.slice(1) : 'Weather warning';
};

const clock = (t: number) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Bratislava', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(t);

export function parseMeteoalarm(data: any, now = Date.now()): CityEvent[] {
  const out: CityEvent[] = [], seen = new Set<string>();
  for (const w of data?.warnings ?? []) {
    const alert = w?.alert; if (!alert) continue;
    const msgType = String(alert.msgType ?? alert.incidents ?? '').toLowerCase();
    if (msgType === 'cancel') continue;
    const infos: any[] = Array.isArray(alert.info) ? alert.info : [];
    const info = infos.find((i) => /^en/i.test(String(i?.language ?? ''))) ?? infos[0];
    if (!info) continue;

    const matched: string[] = [];
    for (const a of info.area ?? []) {
      const codes = (a?.geocode ?? []).map((g: any) => String(g?.value ?? ''));
      for (const code of codes) if (AREAS[code]) matched.push(AREAS[code]);
      if (!codes.length && /bratislava/i.test(String(a?.areaDesc ?? ''))) matched.push('Bratislava');
    }
    const places = [...new Set(matched)];
    if (!places.length) continue;

    const end = ts(info.expires);
    if (end && end < now) continue;
    const start = ts(info.onset) ?? ts(info.effective);
    const sent = ts(alert.sent) ?? now;
    const evName = sentence(String(info.event ?? info.headline ?? 'Weather warning'));
    const place = places.join(', ');
    const key = `${evName}:${place}:${start ?? 0}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const sev = severityOf(info.severity);
    const isFlood = /flood|hydro|povodeň|povodň/i.test(evName + ' ' + String(info.description ?? ''));
    const when = [
      start && start > now + 3600e3 ? `from ${clock(start)}` : '',
      end ? `until ${clock(end)}` : '',
    ].filter(Boolean).join(' ');

    out.push({
      id: `meteoalarm-sk:${String(alert.identifier ?? key).replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      kind: isFlood ? 'flood' : 'weather-alert',
      source: 'meteoalarm-sk',
      title: `${evName} — ${place}${when ? ` (${when})` : ''}`,
      detail: plain(info.description || info.instruction || info.headline, 500) || undefined,
      place,
      t: sent,
      start,
      end,
      severity: sev,
      basis: String(info.certainty ?? '').toLowerCase() === 'observed' ? 'observed' : 'estimated',
      url: 'https://meteoalarm.org/en/live/region/SK',
      expires: end ?? now + 6 * 3600e3,
      props: {
        event: evName,
        severity: String(info.severity ?? ''),
        certainty: String(info.certainty ?? ''),
        areas: places,
        sender: plain(info.senderName ?? 'SHMÚ', 80),
      },
    });
  }
  return out.slice(0, 40);
}

/** EUMETNET MeteoAlarm Slovakia warnings issued by SHMÚ, filtered to Bratislava (SK100) and surrounding districts. */
export default defineAdapter({
  id: 'meteoalarm-sk',
  intervalMs: 5 * 60e3,
  staleAfterMs: 30 * 60e3,
  async poll(ctx) {
    const data = await ctx.json<any>(URL, { timeoutMs: 15e3 });
    ctx.setEvents(parseMeteoalarm(data));
  },
});
