# Living Bratislava

**A live, three-dimensional miniature of Bratislava in the browser.** Trams, trolleybuses, buses, trains, Danube river ships and planes move where they really are. The Danube level and water temperature come from live river gauges. Dusk falls when the sun sets over the Little Carpathians.

![Bratislava Castle, Most SNP, Old Town, the Danube and Downtown at golden hour](docs/media/bratislava/skyline.jpg)

It began with a question from [Living Boston](https://github.com/RealMithrandir/living-boston): what would a city look like if its open data were not a dashboard, but a place? Living Bratislava brings together Bratislava's buildings, historic plans, underground utility networks, transit schedules, river hydrology, weather stations, bike share and live river/air traffic in one continuous 3D scene.

| | |
|---|---|
| ![Bratislava Castle, St. Martin's Cathedral and Most SNP / UFO](docs/media/bratislava/castle.jpg) | ![Downtown Sky Park, Eurovea Tower and New SND at night](docs/media/bratislava/night.jpg) |
| ![Old Town, Castle Hill, Most SNP and the Danube waterfront](docs/media/bratislava/past.jpg) | ![Snow preview over Old Town and Castle Hill](docs/media/bratislava/snow.jpg) |

## What it does

- **A real 3D city.** **167,981** buildings across all **17 official Bratislava boroughs** (*mestské časti*), built from OpenStreetMap, Overture Maps and elevation data, with **5,504** multi-volume 3D `building:part` structures, **573,000+** trees, **29,650** street lamps and European road markings. Iconic landmarks feature multi-part architectural geometry — including **Bratislavský hrad** (four corner towers and open courtyard), **Dóm sv. Martina**, **Most SNP & UFO**, **Slovenský rozhlas**, **Kamzík TV Tower**, **Slavín**, **Modrý kostolík**, **Michalská veža**, and the **New Slovak National Theatre (SND)**.
- **Real motion on real rails and streets.**
  - **DPB MHD Bratislava** trams, trolleybuses and buses (from the City's CC BY 4.0 GTFS schedule, honestly marked *scheduled*) routed along the real OpenStreetMap / OpenRailwayMap rail and road network (including *Tunel pod hradom*), with **580** clickable stops showing live upcoming departures, plus **DPB service disruptions** RSS.
  - **ŽSR Slovak & regional trains** (ZSSK, RegioJet, Leo Express, ÖBB) routed along Bratislava's railway corridors (including *Lamačský tunel*) with 23 local stations.
  - **Danube river ships** (live AIS vessels floating along the sloping Danube from Devín to Čunovo) and **live aircraft** around M. R. Štefánik Airport (`LZIB` / `BTS`) and the Vienna corridor.
- **Real conditions.** Sun, moon, cloud, rain, snow, visibility and wind driven by live **`LZIB` METAR**, **SHMÚ 1-minute weather stations** (Koliba, Letisko, Malý Javorník, Pezinok) and **EUMETNET MeteoAlarm Slovakia** warnings, alongside live **Danube & Morava river gauges** at Devín/Thebnerstraßl and Hainburg (level, discharge, water temperature and 48-hour forecast).
- **A city that notices things.** A rules engine reads across sources in real time — flagging Danube surges, wind warnings coinciding with DPB disruptions, air-quality inversions, and large vessels passing central Bratislava.
- **A record for every building.** **110,230** matched building records combining OSM metadata, **903** Pamiatkový úrad SR National Cultural Monuments, **631** municipal heritage sites (*Pamätihodnosti Bratislavy*), and **1,594** Wikidata/Wikipedia links with summaries and photos.
- **The city in a year (1765–2026).** Scrub through **73,985** dated buildings from historical monuments to modern towers.
- **The ground in the past.** Lay **14 georeferenced historic maps of Pressburg / Bratislava (1742–1940)** from the *Archív mesta Bratislavy* directly beneath today's buildings.
- **Under the city.** Toggle **8 CC BY 4.0 / OSM overlays**: underground utility tunnels (*kolektory*), water mains, gas mains, district heating, road & tram tunnels, heritage protection zones, critical flood hotspots and *Lost Bratislava* sites.
- **Guided tours.** Three curated tours (21 stops) with photography: *Royal Coronation Path & Old Town*, *From Socialist Modernism to the New Skyline*, and *Danube, Roman Frontier & Little Carpathians*.
- **City life & sensors.** **640** live bike-share stations (nextbike, WhiteBikes, Slovnaft BAjk), **23** automated municipal cyclist/pedestrian/vehicle counters, **Sensor.Community** & **Open-Meteo** air quality, **Visit Bratislava / BKIS / Bratislava.sk** cultural & civic events, **EMSC / USGS** earthquakes, **iNaturalist** sightings, satellites and Castle webcam.

Every item shows its source, its age, and whether it is *observed*, *estimated*, *scheduled*, *historical* or *simulated*.

## Run it on a VM (Docker — Recommended)

On a fresh Ubuntu or Debian VM with a public IP (2+ GB RAM, ~2 GB free disk for the one-time bake):

```sh
git clone https://github.com/aynden/bratislava.git
cd bratislava
bash cities/bratislava/install-vm.sh
```

The interactive installer installs Docker, Node.js 22 and `uv`, lets you choose how to expose the site (domain with automatic HTTPS via Caddy, direct public IP HTTP, Cloudflare Tunnel, or localhost), bakes the 3D tiles once (~10–15 min), configures UFW, and starts Docker Compose.

To update later:

```sh
git pull
CITY=bratislava npm run bake        # ~5 min with cached downloads (only needed when tiles/routes change)
docker compose up -d --build        # add --profile caddy or --profile tunnel if enabled
```

## Run it locally

Needs Node 22.12+ (or Node 20.19+) and [uv](https://docs.astral.sh/uv/) for baking:

```sh
git clone https://github.com/aynden/bratislava.git && cd bratislava
npm install
echo "CITY=bratislava" > .env
CITY=bratislava npm run bake        # builds ~42 MB of 3D tiles + all 6 Bratislava side layers
CITY=bratislava npm run build
CITY=bratislava npm start           # http://localhost:8787
```

No API keys are required. Use `CITY=bratislava npm run dev` for hot reload on port `5173`. If a pre-baked tiles release is pinned in `cities/bratislava/tiles.env`, you can download the tiles in seconds with `CITY=bratislava sh tools/get-city.sh` instead of baking.

## Using it

Drag to pan, right-drag to turn and tilt, scroll to zoom. On touch, pinch and twist. Click any building, stop or vehicle; double-click a vehicle to ride along.

`/` search · `L` layers · `P` places & tours · `T` time, playback & historic maps · `U` underground · `M` ambient · `H` hide interface · `?` about

## Data & Privacy

52 Bratislava and worldwide sources were investigated and documented — including restricted/unavailable feeds — in **[cities/bratislava/DATA_SOURCES.md](cities/bratislava/DATA_SOURCES.md)**. Major open sources include the City of Bratislava (`data.bratislava.sk`, CC BY 4.0), Dopravný podnik Bratislava (DPB GTFS, CC BY 4.0), ŽSR Slovak Railways (GTFS, CC-BY-1.0), Archív mesta Bratislavy, Pamiatkový úrad SR (CC BY 4.0), SHMÚ OpenData (CC BY 4.0), Land Niederösterreich (CC BY 4.0), nextbike (CC0), WhiteBikes, Slovnaft BAjk, Sensor.Community (ODbL/CC BY 4.0), OpenStreetMap, Overture Maps, Open-Meteo, NOAA Aviation Weather, adsb.fi / adsb.lol, Open Waters AIS, EMSC/USGS and iNaturalist.

Licenses and attribution: **[DATA_LICENSES.md](DATA_LICENSES.md)**. Architecture and adapter guide: **[ARCHITECTURE.md](ARCHITECTURE.md)**, **[docs/ADAPTERS.md](docs/ADAPTERS.md)**.

## Credits

**Living Bratislava** is built on **[Living Boston](https://github.com/RealMithrandir/living-boston)** ([boston.pja.fyi](https://boston.pja.fyi)) by [Philip Anderson](https://pja.fyi), and is part of the **[Living World](https://world.pja.fyi)** ecosystem of open-data 3D cities.

Code is MIT licensed. Data keeps its own licenses. Not affiliated with or endorsed by the City of Bratislava, Dopravný podnik Bratislava (DPB), ŽSR, SHMÚ, or any data provider. Not for navigation, safety, or travel decisions.
