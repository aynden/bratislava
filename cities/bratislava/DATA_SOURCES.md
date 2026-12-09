# Data sources

Generated 2026-12-09 19:06 UTC by `npm run registry` from the registry files and a running server. Do not edit by hand; edit the registry.

**52 sources investigated.** 22 integrated with no credentials, 3 integrated but waiting for a key, 7 baked into the city, 4 verified but not integrated, 11 restricted by terms or access, 5 unavailable, 0 rejected. At generation time 19 adapters were healthy and 2 were failing.

Classes: *live*, *near-real-time*, *scheduled*, *historical*, *static*, *simulated*. "Age" is how old the newest observation was when we last heard from the source. Full fields (endpoints, limits, licenses, caveats) are in the registry files and in the app under data sources.

## Waiting for a key

| Source | What it adds | To activate |
|---|---|---|
| Birds | JSON | EBIRD_API_KEY |
| AIS Stream | AIS position and static messages over websocket | AISSTREAM_API_KEY (free at aisstream.io) |
| AISHub data exchange | Latest vessel positions JSON | AISHUB_USERNAME (run and share an AIS receiver) |

## Integrated (22)

| Source | Provider | Class | State | Age | Response | License | Known limitations |
|---|---|---|---|---|---|---|---|
| [Live aircraft positions (adsb.fi, fallback adsb.lol)](https://github.com/adsbfi/opendata) | adsb.fi / adsb.lol | live | ok | 2 s | 613 ms | adsb.fi: personal, non-commercial use, must cite and link a… | PIA, LADD, military, government, police, medical and unowned rotorcraft are withheld. Private aircraft carry a salted id and no registratio… |
| [Bratislava Castle & Old Town live skyline webcam](https://www.webcamlive.cz/cs/webkamera/mesto-bratislava-bratislavsky-hrad-stare/985) | WebCamLive.cz | live | ok | 3 min | 2–5 min old JPEG | Explicit public <img> embed snippet provided on webcamlive.… | Single skyline camera; SHMÚ Koliba cameras are excluded due to website copyright. |
| [Bratislava cultural events and municipal news](https://www.visitbratislava.com/events/) | Visit Bratislava (BTB) / BKIS / Hlavné … | scheduled | ok | 4 h | 3427 ms | Public municipal and Bratislava Tourist Board feeds | Only events naming a known major Bratislava venue receive coordinates; other items stay area-wide. |
| [Earthquakes](https://earthquake.usgs.gov/fdsnws/event/1/) | USGS | live | ok | 5 d | 200 ms | US Government work, public domain | Small events can appear hours later, after review. |
| [EMSC Central European earthquakes](https://www.seismicportal.eu/fdsn-wsevent.html) | European-Mediterranean Seismological Ce… | live | ok | 6 h | 546 ms | Open scientific data (EMSC attribution) | Captures smaller Central European micro-earthquakes (M1–M3) that USGS omits; complements engine usgs-earthquakes. |
| [Open-Meteo European Air Quality (CAMS)](https://open-meteo.com/en/docs/air-quality-api) | Open-Meteo / Copernicus Atmosphere Moni… | near-real-time | ok | 7 min | 498 ms | CC BY 4.0 (non-commercial free tier) | Modelled atmospheric concentrations, strictly marked basis: estimated. |
| [Sensor.Community Bratislava citizen air & weather sensors](https://sensor.community/en/) | Sensor.Community contributors | live | ok | 45 s | 994 ms | ODbL 1.0 / CC BY 4.0 | Low-cost citizen sensors (SDS011/SPS30/BME280) are uncalibrated reference proxies; indoor sensors are filtered out. |
| [Bratislava automated hourly bicycle, pedestrian and vehicle counters](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (data.bratis… | near-real-time | ok | 20 h | 3198 ms | CC BY 4.0 | Published as daily batches of hourly totals rather than minute-by-minute streams. |
| [nextbike Bratislava bike-share stations (GBFS v2.3)](https://github.com/MobilityData/gbfs) | nextbike Slovakia / nextbike GmbH | live | ok | 13 s | 138 ms | CC0-1.0 (declared in GBFS system_information) | Virtual rack stations may not report fixed dock capacities. |
| [Slovnaft BAjk bike-share stations (CityBikes v2)](https://api.citybik.es/v2/) | CityBikes API (aggregating Slovnaft BAj… | live | ok | 1 s | 589 ms | Public CityBikes v2 open API (attribution to CityBikes / Sl… | slovnaftbajk.sk does not expose a native GBFS feed; live status relies on CityBikes. |
| [WhiteBikes Bratislava community bike-share (GBFS v2.3)](https://whitebikes.info/) | WhiteBikes (Open Source Bike Share) | live | ok | 1 s | 206 ms | Open Source Bike Share public GBFS feed | Community rack stations do not report empty dock counts. |
| [Wildlife seen in the last 48 h](https://api.inaturalist.org/v2/docs/) | iNaturalist | near-real-time | ok | 3 h | 396 ms | per observation, mostly CC BY-NC | People excluded by taxon. Positions rounded to 100 m, obscured ones to 0.1 degree and kept obscured. No observer names; photos only when CC… |
| [Asteroid close approaches](https://ssd-api.jpl.nasa.gov/doc/cad.html) | NASA JPL CNEOS | scheduled | ok | 19 h | 166 ms | US Government work, public domain | Sizes are a range inferred from brightness. |
| [Moon, planets, meteor showers, eclipses](https://www.imo.net/) | Computed (Meeus; JPL approximate elemen… | scheduled | ok | 0 s | – | own computation | Moon 0.02 degree, planets a few arcminutes; planet magnitudes rough. |
| [Satellites overhead and ISS/Tiangong/Hubble passes](https://celestrak.org/NORAD/documentation/gp-data-formats.php) | CelesTrak + local SGP4 | live | error | – | 0.46 to 3.8 s | free, credit CelesTrak (as commonly published by the provid… | Basis is estimated. Near-Earth orbits only. Elements refreshed every 6 h (limit 1 per 2 h). Reboosts shift passes by seconds to minutes unt… |
| [DPB MHD Bratislava scheduled trams, trolleybuses, buses and hubs (GTFS)](https://data.bratislava.sk/datasets/aba12fd2cbac4843bc7406151bc66106/about) | Dopravný podnik Bratislava, a.s. (via B… | scheduled | ok | 0 s | 433 ms | CC BY 4.0 | Strictly timetable-interpolated (basis: scheduled) because DPB/IDS BK does not publish an open GTFS-RT vehicle position feed. DPB shapes.tx… |
| [DPB MHD service changes and disruptions (Aktuálne zmeny)](https://dpb.sk/sk/filter/zmeny-a-obmedzenia) | Dopravný podnik Bratislava, a.s. | live | ok | 3 h | 452 ms | Public RSS feed published by DPB | Notices are in Slovak; only notices naming a known hub receive coordinates, others remain network-wide. |
| [DPB scheduled stop departures (on demand)](https://data.bratislava.sk/datasets/aba12fd2cbac4843bc7406151bc66106/about) | Dopravný podnik Bratislava, a.s. | scheduled | – | – | – | CC BY 4.0 | Timetable departures only (basis: scheduled); live delays are unavailable openly. |
| [Open Waters AIS](https://openwaters.io/api/ais/) | Open Waters | live | error | – | median 40 s, 90% under … | Free personal use, beta, no SLA. Volunteer-receiver data CC… | Depends on volunteer receivers near the harbor; one station supplies most positions. Aids to navigation and base stations are dropped. Boat… |
| [Danube & Morava live river gauges and flood forecast](https://www.noel.gv.at/wasserstand/) | Land Niederösterreich (Hydrographischer… | live | ok | 22 min | 499 ms | Land Niederösterreich OGD: CC BY 4.0 (raw operational data … | Raw unvalidated operational telemetry (ungeprüfte Rohdaten). Thebnerstraßl sits on the Austrian right bank directly opposite Devín Castle; … |
| [Current Bratislava weather (LZIB METAR, SHMÚ 1-min AWS, Open-Meteo)](https://opendata.shmu.sk/README.txt) | NOAA Aviation Weather / SHMÚ OpenData /… | live | ok | 4 min | 3487 ms | NOAA METAR: US Public Domain; SHMÚ OpenData: CC BY 4.0; Ope… | Upper cloud bands and hourly precipitation rates fall back to Open-Meteo when not reported by METAR/AWS. |
| [MeteoAlarm Slovakia weather warnings (SHMÚ)](https://feeds.meteoalarm.org/) | EUMETNET MeteoAlarm / SHMÚ | live | ok | 8 h | 2508 ms | CC BY 4.0 equivalent (MeteoAlarm / SHMÚ attribution) | Warnings are district-wide without sub-city polygons. |

## Baked into the city (7)

| Source | Provider | License | Result | Limitations |
|---|---|---|---|---|
| [Bratislava underground utility networks (DTM)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (Geoportal) | CC BY 4.0 | HTTP 200 GeoJSON for Kolektory, Teplovody, Vodovody, Plynovody (internal access-hatch view excluded) | Baked as simplified vector overlays under Under the city. |
| [Critical pluvial flood hotspots (Kritické záplavové úseky)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (data.bratis… | CC BY 4.0 | HTTP 200 GeoJSON points baked into the Critical flood hotspots overlay | Baked as a static point overlay under Under the city. |
| [Dominant building construction era grid (Prevládajúce obdobie výstavby)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (Geoportal /… | CC BY 4.0 | HTTP 200 GeoJSON census era polygons baked into building records and year timeline | Used as an approximate fallback construction period where monument or OSM start_date records are absent. |
| [Historic maps of Bratislava (1742–1940)](https://data.bratislava.sk/pages/archiv-mesta-bratislava) | Archív mesta Bratislavy / Hlavné mesto … | Public municipal historic map archive (1742–1940 … | HTTP 200 direct PNG/JPG tiles with zero redirects across 19 historic MapServer layers | Commercial 1949–2025 EUROSENSE orthophotos are excluded. |
| [Municipal Heritage Zones & Lost Bratislava](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (MÚOP / Geop… | CC BY 4.0 (vector/text metadata; watermarked arch… | HTTP 200 GeoJSON for Pamätihodnosti Bratislavy and Stratená Bratislava | Text and geometry only; no watermarked archival photos relayed. |
| [National Cultural Monuments of Slovakia (ÚZPF)](https://www.pamiatky.sk/online-sluzby/open-data) | Pamiatkový úrad Slovenskej republiky | CC BY 4.0 | HTTP 200 (62.1 MB pamiatkove-objekty.xml) | Baked into building inspection records and construction year history. |
| [Official 17 Bratislava city boroughs (Mestské časti)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava (data.bratis… | CC BY 4.0 | HTTP 200: 17 clean WGS84 polygons baked into cities/bratislava/areas.geojson | Baked at build time into areas.geojson and meta.json hoods. |

## Verified, not integrated (4)

| Source | Provider | Tested | Why |
|---|---|---|---|
| [EEA Azure UTD Air Quality Parquet API (SHMÚ Bratislava stations)](https://eeadmz1-downloads-webapp.azurewebsites.net/) | European Environment Agency / SHMÚ | 2026-12-09: HTTP 200: 16 Bratislava Parquet URLs; SPO-SK0002A PM2.5 blob 406 KB Last-Modified 1h ago (legacy discomap.eea.europa.… | Requires a Node Parquet reader dependency to decode blobs directly; Sensor.Community + Open-Meteo AQ cover live air quality with zero extra deps. |
| [IDS BK regional buses static timetable (GTFS)](https://www.idsbk.sk/en/about/open-data/) | Bratislavská integrovaná doprava (IDS B… | 2026-12-09: Official folder verified via idsbk.sk; community mirror transiq.xhyrom.dev returned HTTP 200 (3.48 MB zip) | Official distribution is a Google Drive folder without a stable static URL or explicit open license. |
| [ŽSR Slovak Railways static timetable (GTFS)](https://data.slovensko.sk/datasety/ebeeedf1-aca2-451a-bdc0-35d536714888) | Železnice Slovenskej republiky (via dat… | 2026-12-09: HTTP 200 (282 KB zip): 7 agencies, 886 stops, 2,234 routes (one route per train), 2,469 trips, no shapes.txt | Lacks shapes.txt and emits a separate route_id per individual train; not integrated yet. |
| [SHMÚ OpenData direct CAP v1.2 weather alerts](https://opendata.shmu.sk/meteorology/weather/alerts/metadata/CAP-v1.2.html) | Slovenský hydrometeorologický ústav (SH… | 2026-12-09: HTTP 200: daily timestamped directories with sk.shmu.meteo.alert.*.cap.xml files | Covered more ergonomically in bilingual SK/EN JSON by meteoalarm-sk. |

## Restricted (11)

| Source | Provider | Tested | Why |
|---|---|---|---|
| [Bratislava 3D building model (LOD1 2021)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava | 2026-12-09: Verified CC BY-NC-ND 4.0 licence; excluded in favour of Overture Maps + OpenStreetMap | NoDerivatives licence prevents baking into derived 3D mesh tiles. |
| [Bratislava historical & modern orthophotos (1949–2025)](https://data.bratislava.sk/) | EUROSENSE / GEODIS / SURVEYE (via Brati… | 2026-12-09: Verified restrictive licenseInfo on AGOL; excluded from past/maps.json | Commercial copyright prohibits public third-party tile relay. |
| [OpenAQ v3 API](https://docs.openaq.org/) | OpenAQ | 2026-12-09: HTTP 401 Unauthorized without API key | Requires API key registration; keyless Sensor.Community and Open-Meteo AQ are integrated instead. |
| [SHMÚ Air Quality web tables](https://www.shmu.sk/en/?page=991) | Slovenský hydrometeorologický ústav (SH… | 2026-12-09: HTML copyright notice on www.shmu.sk; official open air-quality feed is hosted via EEA UTD Parquet (eea-aq-utd) | HTML not scraped; see eea-aq-utd and sensor-community-ba. |
| [imhd.sk departure boards and transit data](https://imhd.sk/ba/doc/sk/10260/Podmienky-pou%C5%BE%C3%ADvania) | mhd.sk, o. z. | 2026-12-09: Read Autorské práva and Podmienky používania: personal use only | Terms prohibit republishing or automated extraction; respected and not used. |
| [kdejemhd.sk live vehicle map](https://kdejemhd.sk/pre-vyvojarov) | kdejemhd.sk (independent project) | 2026-12-09: Read /pre-vyvojarov: explicitly forbids calling /api/ or /data/ from third-party applications | Terms forbid external consumption; respected and not used. |
| [ŽSR / ZSSK community GTFS-RT relay (jbb.ghsq.de)](https://transitous.org/sources/) | Community relay (converting ŽSR / mapa.… | 2026-12-09: HTTP 200 protobuf (12 KB, 162 trains), excluded because upstream mapa.zsr.sk has no official open API license | Unofficial volunteer conversion; excluded until ŽSR publishes an official open GTFS-RT feed. |
| [eHYD Austrian Hydrographic Yearbook & Map](https://ehyd.gv.at/) | BMLUK Hydrographischer Dienst Österreich | 2026-12-09: Historical archive only; live Danube values come from Land Niederösterreich OGD | No real-time feed; Land NÖ Wasserstand supplies live Danube telemetry. |
| [SHMÚ Danube Bratislava (5140) & Devín (5130) hydrology web tables](https://www.shmu.sk/en/?page=1&id=hydro_vod_ba) | Slovenský hydrometeorologický ústav (SH… | 2026-12-09: HTML only with copyright restriction; opendata.shmu.sk/hydrology/ returned HTTP 404 | Excluded from scraping; Land Niederösterreich Devín/Thebnerstraßl (207407) provides CC BY 4.0 5-minute data right at the Devín Gate. |
| [SlovRIS Danube River Information Services](https://www.slovris.sk/) | Dopravný úrad / SVP / KIOS ONLY, a.s. | 2026-12-09: Confirmed commercial licence header in slovris.sk HTML; excluded | Commercial software licence; not usable. |
| [SHMÚ Bratislava-Koliba weather webcams](https://www.shmu.sk/sk/?page=1&id=webkamery) | Slovenský hydrometeorologický ústav (SH… | 2026-12-09: Images exist on www.shmu.sk/data/datawebcam/hdcam14, excluded due to main-site copyright notice | Not hosted on opendata.shmu.sk; not embedded without explicit permission. |

## Unavailable (5)

| Source | Provider | Tested | Why |
|---|---|---|---|
| kamery.bratislava.sk municipal webcam portal | Hlavné mesto SR Bratislava | 2026-12-09: HTTP 404 Not Found | Domain returns 404; replaced by bratislava-cameras (WebCamLive #985). |
| [Bratislava live road closures (uzávierky)](https://data.bratislava.sk/) | Hlavné mesto SR Bratislava | 2026-12-09: Searched all 741 data.bratislava.sk datasets and 1,175 ArcGIS services: no active road-closure FeatureServer exists | Street disruptions affecting transit are surfaced through dpb-alerts RSS instead. |
| [Rekola Bratislava bike-share](https://www.rekola.cz/) | Rekola Bikesharing | 2026-12-09: Absent from MobilityData systems.csv; gbfs.rekola.cz returned self-signed certificate error | No documented public endpoint available. |
| [DPB / IDS BK live vehicle GPS (GTFS-RT)](https://gtfs.sk/feeds/mhd-bratislava/) | Dopravný podnik Bratislava / IDS BK | 2026-12-09: Confirmed absent on data.bratislava.sk, idsbk.sk and gtfs.sk | No public GTFS-RT feed exists; dpb-scheduled provides honest timetable-based vehicles instead. |
| [Vízügy / Hydroinfo Hungary Danube gauges (Rajka)](https://www.hydroinfo.hu/) | OVF Hungary | 2026-12-09: vizugy.hu failed TLS verification (missing intermediate CA); hydroinfo.hu has no JSON/CSV API | No clean machine-readable API. |
