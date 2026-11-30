import WebSocket from 'ws';
import { defineAdapter, ts } from '../../core/adapter.ts';
import type { Entity } from '../../../../shared/model.ts';
import { claim, clean, Fleet, SEA, type Fix } from './_ais.ts';

const [S, W, N, E] = SEA;
const dims = (d: any) => d ? { length: (d.A ?? 0) + (d.B ?? 0) || undefined, beam: (d.C ?? 0) + (d.D ?? 0) || undefined } : {};

/** Live AIS from volunteer shore stations over a websocket. */
const aisstream = defineAdapter({
  id: 'aisstream',
  intervalMs: 30e3,
  staleAfterMs: 5 * 60e3,
  requires: ['AISSTREAM_API_KEY'],
  stream: (ctx) => new Promise<void>((resolve, reject) => {
    const fleet = new Fleet('aisstream', ctx), out = new Map<string, Entity>();
    let last = Date.now(), subscribed = false;
    const ws = new WebSocket('wss://stream.aisstream.io/v0/stream', { perMessageDeflate: true, handshakeTimeout: 15e3, maxPayload: 1 << 20 });
    const end = (e?: Error) => { clearInterval(tick); ctx.signal.removeEventListener('abort', stop); ws.removeAllListeners(); ws.on('error', () => {}); ws.terminate(); fleet.save(true); e ? reject(e) : resolve(); };
    const stop = () => end();
    const tick = setInterval(() => {
      if (out.size) { ctx.upsertEntities([...out.values()]); out.clear(); }
      fleet.save();
      if (Date.now() - last > 5 * 60e3) end(new Error('no AIS messages for 5 minutes'));
    }, 2000);
    ctx.signal.addEventListener('abort', stop);
    ws.on('open', () => ws.send(JSON.stringify({
      APIKey: ctx.secret('AISSTREAM_API_KEY'), BoundingBoxes: [[[S, W], [N, E]]],
      FilterMessageTypes: ['PositionReport', 'StandardClassBPositionReport', 'ExtendedClassBPositionReport', 'ShipStaticData', 'StaticDataReport'],
    })));
    ws.on('error', (e) => end(new Error('aisstream: ' + e.message)));
    ws.on('close', (code) => end(new Error(`aisstream closed (${code})${subscribed ? '' : ' before accepting the subscription'}`)));
    ws.on('message', (raw) => {
      let m: any; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.error) return end(new Error('aisstream: ' + String(m.error).slice(0, 120)));
      last = Date.now(); subscribed = true; ctx.alive();
      if (!m.MetaData || !m.Message) return;
      const meta = m.MetaData, b = m.Message[m.MessageType]; if (!b || b.Valid === false) return;
      const mmsi = String(meta.MMSI ?? b.UserID).padStart(9, '0');
      const t = Math.min(ts(String(meta.time_utc ?? '').replace(/^(\S+) (\d\d:\d\d:\d\d)(\.\d{1,3})?\d* .*$/, '$1T$2$3Z')) ?? Date.now(), Date.now());
      if (m.MessageType === 'ShipStaticData') fleet.learn(mmsi, { name: clean(b.Name), type: b.Type, ...dims(b.Dimension), dest: clean(b.Destination), call: clean(b.CallSign), imo: b.ImoNumber, draught: b.MaximumStaticDraught });
      else if (m.MessageType === 'StaticDataReport') {
        if (b.ReportA?.Valid) fleet.learn(mmsi, { name: clean(b.ReportA.Name) });
        if (b.ReportB?.Valid) fleet.learn(mmsi, { type: b.ReportB.ShipType, call: clean(b.ReportB.CallSign), ...dims(b.ReportB.Dimension) });
      } else {
        if (m.MessageType === 'ExtendedClassBPositionReport') fleet.learn(mmsi, { name: clean(b.Name), type: b.Type, ...dims(b.Dimension) });
        else if (!fleet.statics.get(mmsi)?.name && clean(meta.ShipName)) fleet.learn(mmsi, { name: clean(meta.ShipName) });
        const fix: Fix = { mmsi, lat: b.Latitude, lon: b.Longitude, sog: b.Sog, cog: b.Cog, hdg: b.TrueHeading, nav: m.MessageType === 'PositionReport' ? b.NavigationalStatus : undefined, t };
        const e = fleet.entity(fix);
        if (e && claim(mmsi, 'aisstream', t)) out.set(e.id, e);
      }
    });
  }),
});

/** AISHub: the pooled feed available to people who contribute a receiver. One request per minute at most. */
const aishub = defineAdapter({
  id: 'aishub',
  intervalMs: 90e3,
  requires: ['AISHUB_USERNAME'],
  async poll(ctx) {
    const q = new URLSearchParams({ username: ctx.secret('AISHUB_USERNAME')!, format: '1', output: 'json', compress: '0', interval: '30', latmin: String(S), latmax: String(N), lonmin: String(W), lonmax: String(E) });
    const d = await ctx.json('https://data.aishub.net/ws.php?' + q), head = d?.[0];
    if (!head || head.ERROR) throw new Error('AISHub: ' + String(head?.ERROR_MESSAGE ?? 'unexpected response').slice(0, 120));
    const fleet = new Fleet('aishub', ctx), list: Entity[] = [];
    for (const v of d[1] ?? []) {
      const mmsi = String(v.MMSI).padStart(9, '0'), t = ts(v.TIME); if (!t) continue;
      fleet.learn(mmsi, { name: clean(v.NAME), type: +v.TYPE || undefined, length: (+v.A + +v.B) || undefined, beam: (+v.C + +v.D) || undefined, dest: clean(v.DEST), call: clean(v.CALLSIGN), imo: +v.IMO || undefined, draught: +v.DRAUGHT || undefined });
      const e = fleet.entity({ mmsi, lat: +v.LATITUDE, lon: +v.LONGITUDE, sog: +v.SOG, cog: +v.COG, hdg: +v.HEADING, nav: v.NAVSTAT == null ? undefined : +v.NAVSTAT, t });
      if (e && claim(mmsi, 'aishub', t)) list.push(e);
    }
    fleet.save(true);
    ctx.setEntities(list);
  },
});

export default [aisstream, aishub];
