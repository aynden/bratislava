# Roadmap

## Highest value next

1. **A key for AISStream** (free). It turns the harbor on: container ships, tankers, tugs, cruise ships, sailboats. The adapter is
   written and tested against a mock only; Boston coverage needs confirming with a real key.
2. **MassDOT work-zone and TomTom keys** (free). Highway work zones, incidents and observed speeds. Traffic density and the
   closure rules already consume them.
3. **2021 LiDAR** (USGS MA_CentralEastern, on AWS). Replaces 2013-14 heights and trees outside Boston.
4. **Power outages for Boston.** Nothing lawful and public covers Eversource today. ODIN carries National Grid only and is frozen.
5. **Permissions worth asking for:** Amtraker, Massport (cruise and Conley schedules, Logan parking), MassDOT GoTime and cameras,
   NHL and MLB feeds, adsb.fi for public hosting.

## Look

- Verify the renderer on Windows (Direct3D), Safari and integrated GPUs. Development has been on Linux with one discrete GPU.
- Anti-aliased ribbons for flight and vessel trails; they are one-pixel lines today.
- Ground in the reflection pass, so quays and parks mirror too, not only buildings, bridges, lamps and vessels.
- More landmark materials (Custom House clock, Fenway's wall, Bunker Hill Monument) and a few hand-made roofs.
- Temporal anti-aliasing would let the scene render at a lower internal resolution on very large displays.

## Depth

- 3D cars near the camera, following lanes across intersections.
- Real street-tree species (Boston and Cambridge publish them) for species-true autumn colour.
- Bathymetry under the harbor and tidal flats that dry at low water.
- Bespoke models for landmarks that the city model simplifies; stadium floodlights and crowds.
- Bus predictions, vehicle history ribbons, per-route pages.
- Building age, zoning and permit history as a time slider over the physical city.
- Sound: an optional ambient mix driven by weather, harbor and traffic.

## Breadth

- BU, Berklee, MFA, ICA, BSO and Museum of Science calendars have no usable feed today; re-check periodically.
- The "verified, not integrated" table in DATA_SOURCES.md is the queue.
- GTFS-realtime for more regional operators if they publish it.

## Engineering

- WebGPU back end once it earns its place.
- Real-device testing on integrated GPUs, iOS and Android. Measured so far: a laptop RTX 3060 and phone emulation.
- Accessibility: the feed, search and panels are keyboard reachable; the scene itself needs a described-list alternative.

## Known weaknesses

- Vehicles run one reporting interval behind reality (5 to 20 seconds for the MBTA), by design.
- Flight origin and destination come from community schedules and are sometimes wrong.
- Some venue coordinates are address-level and capacities are unverified.
- Cameras shared by link reopen the view but not the selected object.
- Adapters for paid or keyed services have not run against their live authenticated endpoints.
