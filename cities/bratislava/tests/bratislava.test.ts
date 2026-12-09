import { describe, expect, it } from 'vitest';
import { localTime } from '../../../server/src/core/adapter.ts';
import { classify } from '../../../server/src/adapters/air/_runways.ts';
import { phenology, sunMoon } from '../../../web/src/engine/sky.ts';
import { Intelligence } from '../../../server/src/intel/engine.ts';
import { Store } from '../../../server/src/core/store.ts';
import type { CityEvent, Entity } from '../../../shared/model.ts';
import { RULES } from '../rules.ts';
import { parseMetar, validShmuSnowCm, wmoCondition } from '../adapters/weather/weather-now.ts';
import { parseMeteoalarm } from '../adapters/weather/meteoalarm.ts';
import { parseNoelGauges } from '../adapters/water/danube.ts';
import { aggregateCounters } from '../adapters/mobility/counters.ts';
import {
  activeServicesForDate,
  buildSchedule,
  formatDepartureHeadsign,
  interpolateTrip,
  parseGtfsTime,
  scheduledDepartures,
  shiftIsoDate,
  stationLineBadges,
  vehicleLabel,
} from '../adapters/transit/dpb-scheduled.ts';
import { parseDpbRss } from '../adapters/transit/dpb-alerts.ts';
import { matchVenue } from '../adapters/civic/events.ts';

describe('Bratislava time and sky', () => {
  it('parses wall-clock times in Europe/Bratislava across CET/CEST DST', () => {
    expect(localTime('2026-12-09 14:30')).toBe(Date.parse('2026-12-09T14:30:00+01:00'));
    expect(localTime('2026-07-04T21:30:00')).toBe(Date.parse('2026-07-04T21:30:00+02:00'));
  });

  it('computes sensible summer solstice noon altitude for Bratislava (48.14°N)', () => {
    const noon = sunMoon(Date.parse('2026-06-21T12:53:00+02:00')).sun;
    expect(noon.alt).toBeGreaterThan(64);
    expect(noon.alt).toBeLessThan(67);
    expect(noon.az).toBeGreaterThan(175);
    expect(noon.az).toBeLessThan(185);
    expect(phenology(Date.UTC(2026, 6, 1), 'north').leaf).toBe(1);
    expect(phenology(Date.UTC(2026, 11, 9), 'north').leaf).toBeLessThan(0.05);
  });
});

describe('Bratislava adapter parsers', () => {
  it('parses LZIB METAR observations and WMO codes', () => {
    const obs = parseMetar({
      obsTime: 1796823000, temp: 3, dewp: 0, wdir: 270, wspd: 15, altim: 1017, visib: '6+', wxString: '-RA',
      clouds: [{ cover: 'FEW', base: 900 }, { cover: 'BKN', base: 2300 }],
    });
    expect(obs?.tempC).toBe(3);
    expect(obs?.pressureHpa).toBe(1017);
    expect(obs?.wx).toBe('rain');
    expect(obs?.layers.length).toBe(2);
    expect(wmoCondition(95, 0.9)).toBe('thunder');
    expect(wmoCondition(73, 0.8)).toBe('snow');
    expect(wmoCondition(0, 0.2)).toBe('clear');
  });

  it('guards SHMÚ ultrasonic snow-depth spikes and warm-temperature anomalies', () => {
    expect(validShmuSnowCm(145.6, 1.5)).toBeUndefined();
    expect(validShmuSnowCm(-1.2, -3)).toBeUndefined();
    expect(validShmuSnowCm(null, 0)).toBeUndefined();
    expect(validShmuSnowCm(6, 14)).toBeUndefined();
    expect(validShmuSnowCm(0, 14)).toBe(0);
    expect(validShmuSnowCm(12.5, -2)).toBe(12.5);
  });

  it('classifies elevated LZIB runway 31 final approaches using AGL altitude', () => {
    // ~300 m southeast of runway 31 threshold (48.1558, 17.2348) on 314° heading at 220 m ASL (~87 m AGL)
    const rw = classify({ lat: 48.1539, lon: 17.2377, alt: 220, track: 314, gs: 68, vr: -3.5 });
    expect(rw).toEqual({ op: 'arr', rwy: '31' });
  });

  it('filters MeteoAlarm Slovakia warnings strictly to Bratislava and neighboring districts', () => {
    const now = Date.parse('2026-12-09T12:00:00Z');
    const evs = parseMeteoalarm({
      warnings: [
        {
          alert: {
            identifier: 'ba-1', sent: '2026-12-09T11:00:00Z', msgType: 'Alert',
            info: [
              { language: 'sk', event: 'Vietor', severity: 'Severe', expires: '2026-12-10T12:00:00Z', area: [{ areaDesc: 'Bratislava', geocode: [{ value: 'SK100' }] }] },
              { language: 'en', event: 'Severe wind warning', severity: 'Severe', certainty: 'Observed', description: 'Gusts up to 80 km/h', expires: '2026-12-10T12:00:00Z', area: [{ areaDesc: 'Bratislava', geocode: [{ value: 'SK100' }] }] },
            ],
          },
        },
        {
          alert: {
            identifier: 'other-1', sent: '2026-12-09T11:00:00Z', msgType: 'Alert',
            info: [{ language: 'en', event: 'Snow warning', severity: 'Moderate', expires: '2026-12-10T12:00:00Z', area: [{ areaDesc: 'Michalovce', geocode: [{ value: 'SK123' }] }] }],
          },
        },
      ],
    }, now);
    expect(evs.length).toBe(1);
    expect(evs[0].title).toMatch(/Severe wind warning — Bratislava/);
    expect(evs[0].severity).toBe(2);
    expect(evs[0].basis).toBe('observed');
  });

  it('merges Land Niederösterreich Danube parameters per station including 48h forecast', () => {
    const now = Date.parse('2026-12-09T14:30:00+01:00');
    const gauges = parseNoelGauges([
      { Stationnumber: '207407', Parameter: 'Wasserstand', Value: '90', Timestamp: '2026-12-09T14:15:00+01:00', Lat: '48.166', Long: '16.984' },
      { Stationnumber: '207407', Parameter: 'Durchfluss', Value: '778', Timestamp: '2026-12-09T14:15:00+01:00', Lat: '48.166', Long: '16.984' },
      { Stationnumber: '207407', Parameter: 'Wassertemperatur', Value: '3.9', Timestamp: '2026-12-09T14:15:00+01:00', Lat: '48.166', Long: '16.984' },
      { Stationnumber: '207407', Parameter: 'WasserstandPrognose', Value: '184', Timestamp: '2026-12-11T13:00:00+01:00', Lat: '48.166', Long: '16.984' },
      { Stationnumber: '999999', Parameter: 'Wasserstand', Value: '10', Timestamp: '2026-12-09T14:15:00+01:00', Lat: '48.0', Long: '15.0' },
    ], now);
    expect(gauges.length).toBe(1);
    expect(gauges[0].levelCm).toBe(90);
    expect(gauges[0].dischargeM3s).toBe(778);
    expect(gauges[0].waterTempC).toBe(3.9);
    expect(gauges[0].forecastLevelCm).toBe(184);
  });

  it('aggregates hourly mobility counters across bike and pedestrian streams', () => {
    const t0 = Date.parse('2026-12-08T22:00:00Z'), t1 = Date.parse('2026-12-08T23:00:00Z');
    const out = aggregateCounters([
      {
        mode: 'bike',
        rows: [
          { NAZOV: '#1 - Starý Most', ZEMEPISNA_SIRKA: 48.14, ZEMEPISNA_DLZKA: 17.11, SMER_DO: 'Centrum', SMER_Z: 'Petržalka', DATUM_A_CAS: t1, POCET_DO: 5, POCET_Z: 3 },
          { NAZOV: '#1 - Starý Most', ZEMEPISNA_SIRKA: 48.14, ZEMEPISNA_DLZKA: 17.11, SMER_DO: 'Centrum', SMER_Z: 'Petržalka', DATUM_A_CAS: t0, POCET_DO: 10, POCET_Z: 2 },
        ],
      },
      {
        mode: 'ped',
        rows: [
          { NAZOV: '#1 - Starý Most', ZEMEPISNA_SIRKA: 48.14, ZEMEPISNA_DLZKA: 17.11, DATUM_A_CAS: t1, POCET_DO: 12, POCET_Z: 8 },
        ],
      },
    ]);
    expect(out.length).toBe(1);
    expect(out[0].modes.bike?.lastHour).toBe(8);
    expect(out[0].modes.bike?.dayTotal).toBe(20);
    expect(out[0].modes.ped?.dayTotal).toBe(20);
  });

  it('evaluates GTFS active services, overnight times, DST date shift and stop-to-stop interpolation', () => {
    const active = activeServicesForDate(
      [{ service_id: 'WD', monday: '1', tuesday: '1', wednesday: '1', thursday: '1', friday: '1', saturday: '0', sunday: '0', start_date: '20261201', end_date: '20261231' }],
      [{ service_id: 'WD', date: '20261224', exception_type: '2' }, { service_id: 'HOL', date: '20261224', exception_type: '1' }],
      '2026-12-24',
    );
    expect(active.has('WD')).toBe(false);
    expect(active.has('HOL')).toBe(true);
    expect(parseGtfsTime('24:05:30')).toBe(86730);
    expect(shiftIsoDate('2026-03-30', -1)).toBe('2026-03-29');
    expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');

    const p = interpolateTrip(
      [{ lat: 48.14, lon: 17.10, name: 'A' }, { lat: 48.15, lon: 17.10, name: 'B' }],
      [0, 1],
      [3600, 3720],
      3660,
    );
    expect(p?.lat).toBeCloseTo(48.145, 4);
    expect(p?.heading).toBe(0);
    expect(p?.nextStop).toBe('B');
  });

  it('formats DPB vehicle labels, parallel station badges and departure board route numbers', () => {
    expect(vehicleLabel(0, '4')).toBe('Tram 4');
    expect(vehicleLabel(11, '40')).toBe('Trolleybus 40');
    expect(vehicleLabel(3, '93')).toBe('Bus 93');
    expect(formatDepartureHeadsign('4', 'Zlaté piesky')).toBe('4 · Zlaté piesky');
    expect(formatDepartureHeadsign('40', '', 'Hlavná stanica')).toBe('40 · Hlavná stanica');
    expect(formatDepartureHeadsign('93')).toBe('93');

    const badges = stationLineBadges([
      { short: '93', color: '#D98A2B', type: 3 },
      { short: '40', color: '#2E7D32', type: 11 },
      { short: '4', color: '#E31E24', type: 0 },
      { short: '1', color: '#E31E24', type: 0 },
      { short: '71', color: '#2E7D32', type: 11 },
      { short: '83', color: '#D98A2B', type: 3 },
      { short: '84', color: '#D98A2B', type: 3 },
      { short: 'N33', color: '#111111', type: 3 },
    ]);
    expect(badges.lines).toEqual(['1', '4', '40', '71', '83', '84', '93', 'N33']);
    expect(badges.colors).toEqual(['#E31E24', '#E31E24', '#2E7D32', '#2E7D32', '#D98A2B', '#D98A2B', '#D98A2B', '#111111']);
    expect(badges.colors.length).toBe(badges.lines.length);

    const cache = buildSchedule({
      'routes.txt': 'route_id,route_short_name,route_type,route_color\nL4,4,0,E31E24\nL40,40,11,2E7D32\nL93,93,3,D98A2B\n',
      'stops.txt': 'stop_id,stop_code,stop_name,stop_lat,stop_lon\nS1,HUB1,Trnavské mýto,48.1583,17.1277\nS2,END1,Zlaté piesky,48.1800,17.1900\n',
      'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWD,1,1,1,1,1,0,0,20261201,20261231\n',
      'calendar_dates.txt': 'service_id,date,exception_type\n',
      'trips.txt': 'route_id,service_id,trip_id,trip_headsign,direction_id\nL4,WD,T1,Zlaté piesky,0\nL40,WD,T2,Hlavná stanica,0\nL93,WD,T3,Petržalka,1\n',
      'stop_times.txt': [
        'trip_id,arrival_time,departure_time,stop_id',
        'T1,12:10:00,12:10:00,S1',
        'T1,12:25:00,12:25:00,S2',
        'T2,12:12:00,12:12:00,S1',
        'T2,12:28:00,12:28:00,S2',
        'T3,12:15:00,12:15:00,S1',
        'T3,12:30:00,12:30:00,S2',
      ].join('\n'),
    }, '2026-12-09', '2026-12-08');

    const hub = cache.hubs.get('HUB1');
    expect(hub?.lines).toEqual(['4', '40', '93']);
    expect(hub?.colors).toEqual(['#E31E24', '#2E7D32', '#D98A2B']);

    const deps = scheduledDepartures('HUB1', 10, Date.parse('2026-12-09T12:00:00+01:00'), cache);
    expect(deps.length).toBe(3);
    expect(deps[0].headsign).toBe('4 · Zlaté piesky');
    expect(deps[0].status).toBe('');
    expect(deps[0].basis).toBe('scheduled');
    expect(deps[1].headsign).toBe('40 · Hlavná stanica');
    expect(deps[2].headsign).toBe('93 · Petržalka');
  });

  it('parses DPB service alerts RSS and venue coordinates without fabricating unknown locations', () => {
    const evs = parseDpbRss(
      '<rss><channel>' +
      '<item><title>Posilová doprava od Národného futbalového štadióna - 9. december 2026</title><link>https://dpb.sk:443/sk/zmeny/1</link><description>Linky 4 a 61</description><pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate></item>' +
      '<item><title>Prerušená premávka liniek 1, 3, 4 v centre mesta.</title><link>https://dpb.sk/sk/zmeny/2</link><description>Opatrenie v centre</description><pubDate>Wed, 09 Dec 2026 14:44:00 GMT</pubDate></item>' +
      '</channel></rss>',
    );
    expect(evs.length).toBe(2);
    expect(evs[0].place).toBe('Tehelné pole');
    expect(evs[0].props.routes).toBe('4, 61');
    expect(evs[1].props.routes).toBe('1, 3, 4');
    expect(matchVenue('New Year at the SND Opera')?.place).toBe('Slovak National Theatre');
    expect(matchVenue('Unnamed private gathering')).toBeUndefined();
  });
});

describe('Bratislava intelligence rules', () => {
  const now = Date.now();
  const ent = (id: string, o: Partial<Entity>): Entity => ({
    id, kind: 'vessel', source: 'openwaters', label: id, lat: 48.14, lon: 17.11, t: now, basis: 'observed', props: {}, ...o,
  });
  const evt = (id: string, o: Partial<CityEvent>): CityEvent => ({
    id, kind: 'transit-alert', source: 'dpb-alerts', title: id, t: now - 6e5, severity: 2, basis: 'observed', props: {}, ...o,
  });
  const run = (setup: (s: Store) => void) => {
    const s = new Store();
    setup(s);
    new Intelligence(s, null, RULES).tick(now);
    return [...s.observations.values()];
  };

  it('emits nothing on a calm, normal day', () => {
    const obs = run((s) => {
      s.setEnv({ key: 'weather', value: { tempC: 12, windMps: 4, gustMps: 6 }, t: now, source: 'weather-now', basis: 'observed' });
      s.setEnv({ key: 'river', value: { levelCm: 240, dischargeM3s: 1900, forecastLevelCm: 250 }, t: now, source: 'danube-hydro', basis: 'observed' });
      s.setEnv({ key: 'airQuality', value: { pm25Median: 8 }, t: now, source: 'sensor-community-ba', basis: 'observed' });
    });
    expect(obs).toEqual([]);
  });

  it('notices a Danube 48-hour forecast surge at Devín', () => {
    const obs = run((s) => {
      s.setEnv({ key: 'river', value: { levelCm: 90, dischargeM3s: 778, forecastLevelCm: 184, forecastDischargeM3s: 1330 }, t: now, source: 'danube-hydro', basis: 'observed' });
    });
    const surge = obs.find((x) => x.id === 'danube:surge');
    expect(surge?.certainty).toBe('observed');
    expect(surge?.text).toMatch(/rise by 94 cm to 184 cm/);
  });

  it('uses singular/plural verb properly for low Danube flow vessel counts', () => {
    const one = run((s) => {
      s.setEnv({ key: 'river', value: { levelCm: 90, dischargeM3s: 778 }, t: now, source: 'danube-hydro', basis: 'observed' });
      s.putEntity(ent('ship:1', { label: 'MS Danube' }));
    }).find((x) => x.id === 'danube:low');
    expect(one?.text).toContain('1 vessel is navigating');

    const two = run((s) => {
      s.setEnv({ key: 'river', value: { levelCm: 90, dischargeM3s: 778 }, t: now, source: 'danube-hydro', basis: 'observed' });
      s.putEntity(ent('ship:1', { label: 'MS Danube' }));
      s.putEntity(ent('ship:2', { label: 'Twin City Liner' }));
    }).find((x) => x.id === 'danube:low');
    expect(two?.text).toContain('2 vessels are navigating');
  });

  it('correlates DPB stadium reinforcement only with nearby events scheduled today', () => {
    const undated = run((s) => {
      s.putEvent(evt('dpb-alerts:stad', { title: 'Posilová doprava od štadióna', lat: 48.1636, lon: 17.1369 }));
      s.putEvent(evt('bratislava-events:undated', { kind: 'sports', source: 'bratislava-events', title: 'Undated listing', lat: 48.1636, lon: 17.1369 }));
    });
    expect(undated.some((x) => x.id.startsWith('event-dpb:'))).toBe(false);

    const nearby = run((s) => {
      s.putEvent(evt('dpb-alerts:stad', { title: 'Posilová doprava od štadióna', lat: 48.1636, lon: 17.1369 }));
      s.putEvent(evt('bratislava-events:match', {
        kind: 'sports', source: 'bratislava-events', title: 'Slovan Bratislava vs Trnava',
        lat: 48.1636, lon: 17.1369, start: now + 3600e3, end: now + 3 * 3600e3,
      }));
    });
    const hit = nearby.find((x) => x.id === 'event-dpb:dpb-alerts:stad');
    expect(hit?.certainty).toBe('correlation');
    expect(hit?.text).toContain('Slovan Bratislava vs Trnava');
  });

  it('correlates MeteoAlarm/rough weather with active DPB transit disruptions', () => {
    const obs = run((s) => {
      s.setEnv({ key: 'weather', value: { gustMps: 18, text: 'Windy' }, t: now, source: 'weather-now', basis: 'observed' });
      s.putEvent(evt('meteoalarm-sk:1', { kind: 'weather-alert', source: 'meteoalarm-sk', title: 'Severe wind warning — Bratislava', end: now + 3600e3 }));
      s.putEvent(evt('dpb-alerts:1', { title: 'Výluka električiek na Račianskej', severity: 2 }));
    });
    const hit = obs.find((x) => x.id === 'wx-dpb');
    expect(hit?.certainty).toBe('correlation');
    expect(hit?.text).not.toMatch(/caus|because/i);
  });

  it('correlates elevated PM2.5 with calm winds (winter inversion)', () => {
    const obs = run((s) => {
      s.setEnv({ key: 'weather', value: { windMps: 1.1 }, t: now, source: 'weather-now', basis: 'observed' });
      s.setEnv({ key: 'airQuality', value: { pm25Median: 34.5 }, t: now, source: 'sensor-community-ba', basis: 'observed' });
    });
    const hit = obs.find((x) => x.id === 'air:elevated');
    expect(hit?.certainty).toBe('correlation');
    expect(hit?.text).toMatch(/34\.5 µg\/m³.*calm winds/);
  });

  it('calls out rare heavy aircraft near LZIB while ignoring routine airliners', () => {
    const obs = run((s) => {
      s.putEntity(ent('ac:1', { kind: 'aircraft', source: 'aircraft', lat: 48.18, lon: 17.20, alt: 1200, props: { type: 'A124', typeName: 'Antonov An-124' } }));
      s.putEntity(ent('ac:2', { kind: 'aircraft', source: 'aircraft', lat: 48.18, lon: 17.20, alt: 1200, props: { type: 'B738', typeName: 'Boeing 737-800' } }));
    }).filter((x) => x.id.startsWith('rare-ac:'));
    expect(obs.length).toBe(1);
    expect(obs[0].text).toMatch(/Antonov An-124/);
  });

  it('reports nearby Central European earthquakes within 250 km', () => {
    const obs = run((s) => {
      s.putEvent(evt('emsc:1', { kind: 'earthquake', source: 'emsc-earthquakes', title: 'Magnitude 3.1 earthquake, Slovakia', lat: 48.55, lon: 17.55, props: { mag: 3.1, km: 56 } }));
    });
    expect(obs.some((x) => x.id === 'quake:emsc:1')).toBe(true);
  });
});
