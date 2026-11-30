# Architecture

```
 public sources ──► adapters ──► store ──► SSE (1 Hz deltas) ──► browser
                       │           ├──► intelligence rules ──► observations
                       │           └──► SQLite: frames, events, env, health
 OSM · I3S · LiDAR ──► bake ──► 199 MB of compressed tiles ──► browser
```

## Choices

| Question | Choice | Why |
|---|---|---|
| Renderer | Three.js, WebGL 2, hand-written shaders | The look is the product. MapLibre and deck.gl assume a map; we wanted one lighting model over everything. WebGPU would narrow reach for no visible gain here. |
| City data | Baked binary tiles, not vector tiles | Official building meshes, LiDAR heights and draped roads need offline work. PMTiles would still need a tessellator in the client. |
| Transport | Server-Sent Events | One-way, proxies well, reconnects simply. |
| Server | Plain Node HTTP, `better-sqlite3`, `ws` | Three runtime dependencies besides Three.js and tsx. |
| UI | No framework | About 400 lines of DOM. Every feed string goes through `textContent`. |

## Bake (`tools/bake`, Python)

1. `osm_extract` reads the OSM extract. `i3s_split` decodes Boston's official scene layer, welds, drops bottoms and duplicates.
2. `rasters` and `fill_dtm` mosaic LiDAR height-above-ground (2 m) and ground (10 m), filling gaps with Terrarium.
3. `bake` emits tiles, 18 processes, 5 minutes:
   - `g` ground 1 km: land cut to the true coast and terrain grid, land use, sidewalks, roads, rail; bridges follow LiDAR deck heights
   - `b` buildings, full meshes with names; `m` simplified; `l` 4 km far; `f` 4 km far ground; `t` trees (LiDAR canopy maxima) and street lamps
4. `shore` (distance to land) and `shapes` (rail and bus lines with tunnels and viaducts).
5. `codec` rewrites every section as per-component deltas, zigzag and byte planes before gzip. That cuts the city from 436 to 199 MB,
   losslessly, and decodes in a worker in about 0.2 ms a tile.

Local frame: metres east and south of 42.3554 N, 71.0605 W, y up (`shared/geo.ts` mirrors `tools/bake/geo.py`).
Vertices are `SNORM16×4` + `UNORM8×4`, 12 bytes. Normalized formats matter: non-normalized ones are converted on the CPU by D3D and
Metal drivers and cost a factor of ten. Normals come from screen-space derivatives.

## Renderer (`web/src/engine`)

- **tiles**: distance-based LOD. Far 4 km tiles stay until near tiles have loaded; a per-tile 16-bit mask discards covered cells,
  so there are no holes and no double drawing. LRU eviction under a byte budget.
- **ground**: one shader for all surfaces. Overlays use painter's order with no depth writes. Lane markings, street-lamp pools and
  representative cars are procedural.
- **buildings**: facades, windows and occupancy by hour are procedural; the form is measured.
- **sky**: solar and lunar ephemeris drive light; observed cloud, visibility, precipitation, snow depth, wind and tide bend it.
- **post**: HDR, depth-based AO, bloom, AgX, tilt-shift focal plane. Quality adapts to frame time.
- Shadow map refreshes at half rate unless the view jumps.
- **device**: four quality tiers. The GPU string picks a start; the frame loop sheds resolution, then a tier, or climbs. Software
  rendering, missing WebGL 2 and repeated context loss get a short film instead.

## Live client (`web/src/live`)

- **fleet**: each fix is projected onto its route; the displayed position chases the latest fix over one reporting interval, so motion is
  smooth and lags by about that much. Aircraft and vessels dead-reckon from reported velocity for at most 25 s.
  Nothing is extrapolated along a route beyond the last report. Underground trains are drawn translucent.
- **world**: glyphs with zoom thresholds and screen-space de-collision; venue light when an event is on.
- **Exaggeration:** models grow as you zoom out so they stay legible. Aircraft altitude is compressed above 250 m.

## Server (`server/src`)

- **Adapter** = `{ id, intervalMs, poll | stream }`, discovered from the file system. It gets a context, never the store.
- **Runner** schedules with jitter, backs off exponentially from at most a minute, honours `Retry-After`, uses conditional requests,
  tracks latency and newest observation, and marks quiet sources stale. A failing adapter cannot affect another.
- Sources slower than five minutes keep their last good result in SQLite, so a restart neither blanks the city nor re-polls everyone.
- **Streams**: each delta is deflated once with a full flush and the same bytes go to every viewer, so cost barely grows with the audience.
- **Guard**: per-visitor token buckets (IPv6 by /64), stream caps, a small gate around history and image work, body caches, header and
  request timeouts. History is served in aligned five-minute blocks that a CDN can cache. A watchdog thread restarts a stalled process.
- **Store** holds the normalized entity, event, env and observation maps, a grid spatial index, and coalesced per-field patches.
- **History**: a gzipped frame of every moving thing each 15 s (about 100 MB a day), events, env, observations. Limits in `.env`.
- **Intelligence** (`intel/rules.ts`): rules run every 20 s and emit short sentences marked *observed*, *correlation* or *inferred*, with
  evidence ids. Baselines are running means kept in SQLite. No LLM is involved.
- **On demand**: departures for one station and camera or radar images are fetched through a shared cache. The image relay serves only
  URLs that live data currently references.

## What is not observed

Cars on streets (labeled simulated), window lights, street-lamp pools outside Boston, tree species, roof pitch of small houses outside
Boston, and lane counts where OSM has none. These are representative and never presented as data.

## Failure behaviour

Provider down: last good data stays, marked stale, then expires. Server down: the city keeps rendering, the status line says so, and the client reconnects
with backoff to a fresh snapshot. Slow client: dropped and resynchronized. SQLite unavailable: live view continues without history.
