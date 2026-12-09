import { distM } from '../../server/src/core/adapter.ts';
import type { Rule } from '../../server/src/intel/engine.ts';

const H = 3600e3;
const LZIB = { lat: 48.1702, lon: 17.2127 };
const DEVIN = { lat: 48.166, lon: 16.984 };
const CENTER_PT = { lat: 48.1438, lon: 17.1095 };
const plural = (n: number, s: string, p = s + 's') => `${n} ${n === 1 ? s : p}`;
const ORDINARY_AC = /^(A31|A32|A20N|A21N|A19N|B73|B38|B39|B3[79]M|E17|E19|E75|E90|E29|CRJ|BCS|DH8|AT[47]|B75|B76|A33|B77|B78|A35|C17|C20|PC12|SR2|P28|BE|C5|C6|C7|GL|CL|E5|E55|LJ|F2T|F9|FA|H25|G[1-9]|GA|EC|A109|A139|B06|B407|B429|S76|R44|PC24|HDJT|SF50|C25|C68|PA|DA|M20|TBM|AA5|C82|BD|E3)/;

export const RULES: Rule[] = [
  {
    id: 'danube-flow',
    run(c) {
      const r = c.env('river');
      if (!r || r.levelCm == null) return;
      const g = c.entities('gauge').find((e) => e.source === 'danube-hydro');
      const ships = c.entities('vessel').filter((v) => distM(v.lat, v.lon, CENTER_PT.lat, CENTER_PT.lon) < 15000);
      const lvl = Number(r.levelCm), q = Number(r.dischargeM3s ?? 0);
      const fcLvl = r.forecastLevelCm != null ? Number(r.forecastLevelCm) : undefined;
      const fcQ = r.forecastDischargeM3s != null ? Number(r.forecastDischargeM3s) : undefined;

      if (lvl >= 500 || q >= 4500) {
        c.emit({
          id: 'danube:high', kind: 'river', certainty: 'observed', ...DEVIN, weight: 0.95,
          text: `The Danube is running high at Devín: ${Math.round(lvl)} cm${q ? ` (${Math.round(q)} m³/s)` : ''}${ships.length ? `, with ${plural(ships.length, 'river vessel')} active nearby` : ''}.`,
          evidence: g ? [g, ...ships.slice(0, 3)] : ships.slice(0, 3), sources: ['danube-hydro'],
        });
      } else if (fcLvl != null && fcLvl - lvl >= 80) {
        c.emit({
          id: 'danube:surge', kind: 'river', certainty: 'observed', ...DEVIN, weight: 0.72,
          text: `The Danube at Devín (${Math.round(lvl)} cm) is forecast to rise by ${Math.round(fcLvl - lvl)} cm to ${Math.round(fcLvl)} cm${fcQ ? ` (${Math.round(fcQ)} m³/s)` : ''} over the next 48 hours.`,
          evidence: g ? [g] : [], sources: ['danube-hydro'],
        });
      } else if (lvl > 0 && (lvl < 110 || (q > 0 && q < 900))) {
        c.emit({
          id: 'danube:low', kind: 'river', certainty: ships.length ? 'correlation' : 'observed', ...DEVIN, weight: 0.55,
          text: `Low Danube flow at Devín: ${Math.round(lvl)} cm${q ? ` (${Math.round(q)} m³/s)` : ''}${ships.length ? `, while ${plural(ships.length, 'vessel')} ${ships.length === 1 ? 'is' : 'are'} navigating the Bratislava reach` : ''}.`,
          evidence: g ? [g, ...ships.slice(0, 3)] : ships.slice(0, 3), sources: ['danube-hydro'],
        });
      }
    },
  },
  {
    id: 'weather-disruption',
    run(c) {
      const w = c.env('weather');
      const alerts = c.events('weather-alert', 'flood').filter((e) => e.source === 'meteoalarm-sk' && (!e.end || e.end > c.now));
      const dpb = c.events('transit-alert').filter((e) => e.source === 'dpb-alerts' && e.severity >= 2 && c.now - e.t < 24 * H);
      const rough = !!w && ((w.gustMps ?? 0) >= 15 || (w.precipMmH ?? 0) >= 4 || (w.snowMmH ?? 0) >= 3 || w.wx === 'thunder');

      if ((rough || alerts.length > 0) && dpb.length > 0) {
        c.emit({
          id: 'wx-dpb', kind: 'weather', certainty: 'correlation', ...CENTER_PT, weight: 0.88,
          text: `${alerts[0] ? alerts[0].title.replace(/\.$/, '') : w?.text ?? 'Rough weather'} coincides with ${plural(dpb.length, 'active DPB transit disruption')}.`,
          evidence: [...alerts.slice(0, 2), ...dpb.slice(0, 3)], sources: ['weather-now', 'dpb-alerts'],
        });
      } else if (alerts.length > 0 && alerts.some((a) => a.severity >= 2)) {
        const top = alerts.sort((a, b) => b.severity - a.severity)[0];
        c.emit({
          id: `wx-alert:${top.id}`, kind: 'weather', certainty: 'observed', ...CENTER_PT, weight: 0.85,
          text: `${top.title.replace(/\.$/, '')}.`,
          evidence: [top],
        });
      }

      if (w && (w.gustMps ?? 0) >= 13.5) {
        const kmh = Math.round(w.gustMps * 3.6);
        const lowAir = c.entities('aircraft').filter((a) => Number(a.alt) < 800 && a.props.onGround !== true && distM(a.lat, a.lon, LZIB.lat, LZIB.lon) < 18000);
        const rw = c.env('runways');
        const rws = rw ? [...new Set([...(rw.arrivals ?? []), ...(rw.departures ?? [])])] : [];
        c.emit({
          id: 'lzib-wind', kind: 'weather', certainty: rws.length && lowAir.length ? 'correlation' : 'observed', ...LZIB, weight: 0.62,
          text: `Gusts to ${kmh} km/h in Bratislava${rws.length && lowAir.length ? `; M. R. Štefánik traffic is using runway${rws.length > 1 ? 's' : ''} ${rws.join(', ')}` : ''}.`,
          evidence: lowAir.slice(0, 4), sources: ['weather-now'],
        });
      }
    },
  },
  {
    id: 'air-inversion',
    run(c) {
      const aq = c.env('airQuality'), model = c.env('airQualityModel'), w = c.env('weather');
      const pm25 = aq?.pm25Median ?? model?.pm25, pm10 = aq?.pm10Median ?? model?.pm10, eaqi = model?.europeanAqi;
      const elevated = (pm25 != null && pm25 >= 25) || (pm10 != null && pm10 >= 45) || (eaqi != null && eaqi >= 60);
      if (!elevated) return;
      const calm = w?.windMps != null && w.windMps < 2.2;
      const sensors = c.entities('sensor').filter((s) => s.source === 'sensor-community-ba').slice(0, 4);
      const metric = pm25 != null ? `PM2.5 median ${pm25} µg/m³` : pm10 != null ? `PM10 median ${pm10} µg/m³` : `European AQI ${eaqi}`;
      c.emit({
        id: 'air:elevated', kind: 'air-quality', certainty: calm ? 'correlation' : 'observed', ...CENTER_PT, weight: calm ? 0.78 : 0.65,
        text: `Elevated particulates across Bratislava (${metric})${calm ? ` coinciding with calm winds (${Math.round(w!.windMps * 3.6)} km/h)` : ''}.`,
        evidence: sensors, sources: ['sensor-community-ba', 'open-meteo-aq', ...(calm ? ['weather-now'] : [])],
      });
    },
  },
  {
    id: 'danube-vessels',
    run(c) {
      for (const v of c.entities('vessel')) {
        const len = Number(v.props.length ?? 0);
        const cls = String(v.props.class ?? 'vessel');
        if (len < 55 || (v.speed ?? 0) < 0.8) continue;
        if (distM(v.lat, v.lon, CENTER_PT.lat, CENTER_PT.lon) > 8000) continue;
        const key = `danube-ship:${v.id}`;
        if (c.seenBefore(key, 4 * H)) continue;
        c.emit({
          id: key, kind: 'river', certainty: 'observed', lat: v.lat, lon: v.lon, weight: cls === 'passenger' || cls === 'cruise' ? 0.72 : 0.55,
          text: `${v.label} (${Math.round(len)} m ${cls}) is under way on the Danube past central Bratislava.`,
          evidence: [v], expires: c.now + 90 * 60e3,
        });
      }
    },
  },
  {
    id: 'lzib-sky',
    run(c) {
      for (const a of c.entities('aircraft')) {
        const ty = String(a.props.type ?? ''), d = distM(a.lat, a.lon, LZIB.lat, LZIB.lon), vr = Number(a.props.vr ?? 0);
        if (!ty || d > 50000 || a.props.onGround === true || Number(a.alt) > 3500) continue;
        const big = /^(A38|B74|A34|MD11|A124|IL76|AN12|C17|B77F)/.test(ty);
        const odd = !big && !ORDINARY_AC.test(ty);
        if (!(big || odd) || vr > 1.5) continue;
        const name = String(a.props.typeName ?? ty);
        c.emit({
          id: 'rare-ac:' + a.id, kind: 'air', certainty: 'observed', lat: a.lat, lon: a.lon, weight: big ? 0.8 : 0.55,
          text: `${/^[AEIOU]/i.test(name) ? 'An' : 'A'} ${name}${a.props.airline ? ` of ${a.props.airline}` : ''} is low near Bratislava${vr < -1.5 && d < 35000 ? ', descending' : ''}.`,
          evidence: [a],
        });
      }
      const near = c.entities('aircraft').filter((a) => distM(a.lat, a.lon, LZIB.lat, LZIB.lon) < 55000);
      const b = c.baseline('lzibAir', near.length);
      if (b.n > 180 && near.length > b.mean + 2.4 * b.sd && near.length > 20) {
        c.emit({
          id: 'air-busy', kind: 'air', certainty: 'observed', ...LZIB, weight: 0.48,
          text: `${near.length} aircraft within 55 km of Bratislava, busier than recent hours.`,
          evidence: near.slice(0, 3),
        });
      }
    },
  },
  {
    id: 'mobility-and-earth',
    run(c) {
      // Regional seismicity within 250 km
      const q = c.events('earthquake').find((e) => c.now - e.t < 24 * H && Number(e.props.km ?? 999) <= 250 && Number(e.props.mag ?? 0) >= 2.5);
      if (q) {
        c.emit({
          id: 'quake:' + q.id, kind: 'earth', certainty: 'observed', lat: q.lat, lon: q.lon, t: q.t, weight: 0.72,
          text: `${q.title.replace(/\.$/, '')} (${q.props.km} km from Bratislava).`,
          evidence: [q],
        });
      }

      // Match-day or major event paired with a recent DPB reinforcement notice
      const reinforce = c.events('transit-alert').find((e) =>
        e.source === 'dpb-alerts' && c.now - e.t < 24 * H && /posilov|štadi[óo]n|z[áa]pas|koncert/i.test(e.title));
      const match = reinforce && c.events('sports', 'concert', 'festival').find((e) => {
        if (e.source !== 'bratislava-events' || e.start == null) return false;
        const end = e.end ?? e.start + 4 * H;
        if (e.start > c.now + 12 * H || end < c.now - 2 * H) return false;
        if (reinforce.lat != null && reinforce.lon != null) {
          return e.lat != null && e.lon != null && distM(reinforce.lat, reinforce.lon, e.lat, e.lon) <= 1500;
        }
        return true;
      });
      if (reinforce && match) {
        c.emit({
          id: `event-dpb:${reinforce.id}`, kind: 'transit', certainty: 'correlation',
          lat: reinforce.lat ?? match.lat ?? CENTER_PT.lat, lon: reinforce.lon ?? match.lon ?? CENTER_PT.lon, weight: 0.65,
          text: `DPB is running reinforcement service (${reinforce.title.replace(/\.$/, '')}) alongside ${match.title.replace(/\.$/, '')}.`,
          evidence: [reinforce, match],
        });
      }

      // Bike-share network fleet activity
      const docks = c.entities('bikeshare');
      if (docks.length >= 100) {
        const avail = docks.reduce((sum, e) => sum + (Number(e.props.bikes) || 0), 0);
        const b = c.baseline('baBikes', avail);
        if (b.n > 180 && avail < b.mean - 3 * b.sd && b.mean - avail >= 40) {
          c.emit({
            id: 'bikes-demand', kind: 'streets', certainty: 'inferred', ...CENTER_PT, weight: 0.45,
            text: `About ${Math.round((b.mean - avail) / 10) * 10} more shared bikes than usual are out across Bratislava.`,
            sources: ['nextbike-bratislava', 'whitebikes-bratislava', 'slovnaft-bajk'],
          });
        }
      }
    },
  },
];
