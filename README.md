# jesselevine.net

Personal site for Jesse Levine, flight instructor (CFI/CFII/MEI) at Lee Airport
(KANP), Annapolis MD. GitHub Pages, served from `main`.

Plain HTML/CSS/JS. No build step, no framework, no npm. Leaflet is vendored in
`js/vendor/`. Tooling is stdlib Python: a few data generators whose output is
committed, and three GitHub Actions that archive weather, GFS grids and NOTAMs
into the repo on a schedule.

## Pages

**Site**

- `index.html` — landing page: flight-training services, contact, live cards.
  The cards are the navigation: Tracker, Weather, Tools.
- `tools.html` — Aviation Tools hub, the index of everything below.
- `changelog.html` — commit history of `main` beside health panels for the
  data pipelines.
- `feed.html` — the site's intake log: every record the weather and tracker
  archives take in, newest first.

**Flight tracker**

- `kanp.html` — ADS-B traffic within 60 nm of KANP, five tabs:
  - *Live* — current traffic, altitude-colored trails, heatmap.
  - *History Map* — any archived day's tracks, filtered by time, altitude,
    aircraft class and KANP operation (pattern laps, departures, arrivals by
    runway).
  - *Traffic Study* — hour × day grids, histograms, type/operator breakdowns,
    and five sub-tools: climb-out comparison, straight-in precision, pattern
    shape, proximity events, runway ops counts.
  - *Airline Traffic* — arrivals and departures per 15 min at BWI / DCA /
    IAD / ADW / MTN by airline and day class, arrival banks, runway in use,
    the observed schedule (recurring callsigns), airliners low near Lee,
    approach-area load, and (once the Pi exports it) transmissions per
    15 min on the recorded frequencies. Reads `rush.json` from the
    `rush-data` branch, compiled hourly by `scripts/build_rush.py`.
  - *Notables* — VIP callsigns (AF1 / AF2 / EXEC1F, VC-25, E-4B), foreign
    military by ICAO address block, rare military types, warbirds,
    one-airframe types, airliner holds and jet orbits, helicopter / military /
    first-time visitors at Lee, and airliners low near the field, with
    closest approach to KANP; plus records (highest, fastest, longest hold,
    most circles, most Lee pattern laps in a session, longest aloft,
    busiest day at Lee). Reads
    `notables.json` from the `notables-data` branch, compiled hourly by
    `scripts/build_notables.py`.
- `patternwx.html` — Pattern vs Weather: every KANP arrival, pattern circuit
  and climb-out on a map, and ops, go-arounds and laps per hour, beside the
  KNAK METAR for the hour — findings (runway vs wind, downwind spacing and
  altitude, final ground speed, ops by wind / gust / ceiling / weather), wind
  roses, condition bars and the hours flown, all cross-filtered. Reads
  `patternwx.json` and `tracks.json` from the `patternwx-data` branch,
  compiled hourly by `scripts/build_patternwx.py`.

**Weather** (KANP / DC area)

- `weather.html` — wind compass, flight-window scoring, crosswind and runway
  analysis, TAFs, radar, PIREPs, AIRMETs/SIGMETs, TFRs.
- `discussion.html` — the LWX forecast discussion read as a story: headline,
  synoptic map, AFD reader with change log, aviation grid strip, and a
  verification card that judges each forecast window as it closes.
- `skew-t.html` — Skew-T log-p of forecast soundings for any US airport, with
  parcel analysis and an explain-on-hover overlay for SPC observed soundings.
- `wx3d.html` — The Air Above: the GFS forecast as a rotatable 3-D volume
  over the DC region, cloud decks, winds aloft, flow tracers, radar drape.
- `almanac.html` — the weather archive as a reading room: calendar, day
  meteogram, forecast lead-up, TAF vs METAR, alerts timeline, sounding.
- `surface.html` — Surface Analysis: WPC's coded surface bulletin (fronts,
  troughs, highs, lows) drawn with WMO symbology on a dark map every 3 h,
  scrubbable through the archive; trails, low tracks, station plots, a KNAK
  barograph, and the nearest front to KANP with its motion.
- `verify.html` — Forecast Verification: GFS/NAM MOS, TAFs and the NWS grid
  scored against METARs by lead time (category, IFR CSI, wind, temp, PoP
  Brier) with persistence as the baseline, a category timeline, and the
  latest MOS bulletin decoded.
- `sky.html` — METAR Sky: the current observation painted as a scene.

**Atmosphere and performance**

- `airlab.html` — atmosphere column, pressure/density altitude, parcel
  stability, wind triangle.
- `pressure.html` — Pressure Systems: draggable highs and lows with the wind
  as the balance of pressure gradient, Coriolis and friction; 3-D view.
- `storm.html` — Thunderstorm Lab: a 2-D cloud model run live in the browser,
  warm bubble to anvil, mixed-phase microphysics, charging, lightning, thunder.
- `tunnel.html` — Wind Tunnel: lattice-Boltzmann flow around a reshapeable
  NACA airfoil, smoke, pressure, live lift and drag, stall.
- `aircraft.html` — Aircraft Compare: up to six aircraft side by side, every
  number from one registry, silhouettes drawn to scale from the table.

**Cockpit and procedures**

- `procedures.html` — Procedure Explorer: any US SID/STAR/IAP on a map with a
  3-D altitude view, leg table, FAA plate, plus a nationwide query view and a
  changelog of every AIRAC cycle's diff.
- `notam.html` — NOTAM Hub: every active NOTAM in the country, archived hourly,
  counted, mapped, searchable, with a decoder.
- `sfra.html` — The DC SFRA from a KANP seat: rings, FRZ, gates, decision tree,
  ASRS report record.

**Study and reference**

- `knowledge.html` — expandable concept graph of the airplane knowledge
  domains.
- `radar.html` — US NAS Radar: FAA terminal/en route surveillance radars,
  TDWRs and WSR-88Ds on one map with nominal range rings and a site table;
  `data/radar.json` from `scripts/build_radar.py`.

**Reachable by URL, not linked from the hub**

- `power.html`, `eights.html`, `instruments.html` — power curve, eights on
  pylons, instrument errors.
- `sequencing.html` — why a GPS navigator sequences when it does.
- `alternates.html` — FAA alternate airport rules by part.
- `storms.html` — Storm Log: every precipitation event in the archive, ranked.
- `afd.html` — LWX Discussions: the archived forecast discussions as a corpus.
- `sky2.html`, `wxai.html`, `terps.html` — successors and drafts.
- `field3d.html` — KANP in 3D: the field, the ground around it and the
  left-traffic pattern as a WebGL2 model, with the circuits actually flown.
  `data/field3d/scene.json` from `scripts/build_field3d.py` (OSM, USGS 3DEP,
  NLCD canopy, FAA runway data).
- `fireworks.html`, `glow.html`, `watercycle.html`, `slime.html`,
  `bubbles.html`, `fugue.html`, `mural.html`, `zoey.html`, `kristina.html`, `celebrate.html`, `hunter.html`, `me.html` — toys and personal
  pages, self-contained.
- `design.html` — Design Specimens: a split-flap board over eight interactive
  design studies (variable type, OKLCH color, easing curves, an attitude
  indicator, a windsock, isobars with wind barbs, a nav radio with Morse
  idents, line icons); `css/design.css` + `js/design.js`, no libraries.

**Radio** (need a backend on the LAN or the SDR box; no public fallback)

- `atc.html` — LiveATC clip viewer for the Potomac feeds. Recordings are never
  republished; LiveATC's terms forbid it.
- `ctaf.html` / `scanner.html` — KANP CTAF 122.9 clips and a remotely tunable
  SDR scanner, served from a separate machine over a private Tailscale funnel.

## Data pipelines

**Tracker.** A Raspberry Pi is the whole pipeline; the browser only reads.

- `pi/collector.py` polls the public ADS-B feeds (adsb.fi, then adsb.lol):
  60 nm every 3 s, plus the 5 nm pattern area every second. SQLite at
  `/var/lib/kanp/kanp.db`. `pi/heal.py` fills pattern gaps from adsb.lol's
  stored traces every 30 min.
- `pi/server.py` serves the API and the page on port 8787.
- `pi/exporter.py` pushes simplified per-day JSON to the `traffic-data`
  branch (one amended commit; `tracks/index.json` lists days). Tracks are
  Douglas-Peucker simplified except inside the 5 nm ring, where every fix is
  kept. It also publishes per-day frequency-load counts from the ATC
  recorder's log (transmissions and airtime per 15 min — never audio or text).
- `.github/workflows/rush.yml` → `scripts/build_rush.py` compiles those
  snapshots into the Airline Traffic tab's `rush-data` branch every hour.
- `.github/workflows/notables.yml` → `scripts/build_notables.py` does the
  same for the Notables tab's `notables-data` branch.
- `.github/workflows/patternwx.yml` → `scripts/build_patternwx.py` counts
  KANP field contacts per hour from the same snapshots, cuts and measures the
  tracks flown around the field, and joins each hour to the KNAK METAR in
  `data/wx/fieldobs/`, for Pattern vs Weather's `patternwx-data` branch.
- The page tries the Pi first and falls back to the GitHub snapshots
  (`js/kanp-static.js`), which is what happens off the LAN. Snapshots are up
  to an hour stale.

Install and configuration: [`pi/README.md`](pi/README.md). Receiver wiring:
[`docs/receiver-setup.md`](docs/receiver-setup.md), whose hardware sections are
current and whose collector sections describe the retired Node collector.

**Weather archive.** `.github/workflows/wxarchive.yml` runs `scripts/wxarchive.py`
hourly and commits `data/wx/` on `main`: METARs for KDCA, KNAK and the local
ring of fields, TAFs, every LWX discussion, the NWS forecast and hourly grid,
alerts, GFS point data, PIREPs, AIRMETs/SIGMETs, TFRs, KIAD soundings, winds
aloft, WPC's coded surface analysis, GFS/NAM MOS. One file per stream per day, never rewritten; METARs and TAFs the live
API dropped are healed from IEM. `data/wx/latest.json` is the current state of
every stream in one document, and `js/wx-archive.js` is the page-side reader.
`scripts/wxbackfill.py` fills history by hand.

**GFS grids.** `.github/workflows/wx3dsnap.yml` pulls wx3d's Open-Meteo grids
hourly to the `wx3d-data` branch, so page views don't hit the API.

**NOTAMs.** `.github/workflows/notamarchive.yml` runs `scripts/notamarchive.py`
hourly against the FAA NMS API and force-pushes the `notam-data` branch:
the whole system by state, a daily new/gone ledger, and aggregates.

**Procedures.** `.github/workflows/procedures.yml` runs
`scripts/build_procedures.py --if-new` every Friday (the day after an AIRAC
cycle turns effective) and, when a new cycle came down, `scripts/build_procedure_metrics.py`,
then commits `data/procedures/` to main.

## Generated data

Built by script, committed, never hand-edited.

| Output | Script | When |
|---|---|---|
| `data/procedures/` | `scripts/build_procedures.py` then `scripts/build_procedure_metrics.py` | each 28-day AIRAC cycle, by the procedures workflow |
| `data/notam/locations.json` | `scripts/build_notam_locations.py` | each AIRAC cycle |
| `data/knowledge.json` | `scripts/build_knowledge.py` from `data/knowledge/*.md` | when the Markdown changes |
| `data/storms.json` | `scripts/build_storms.py` from `data/wx/` | hourly, by the weather-archive workflow |
| `data/afd.json`, `data/afd-text.json` | `scripts/build_afd.py` from `data/wx/afd/` | hourly, by the weather-archive workflow |
| `data/wx3d/terrain*.json` | `scripts/build_wx3d_terrain.py` | only to re-site |
| `data/sfra/asrs.json` | `scripts/build_sfra_reports.py` from ASRS CSV exports | by hand |
| `data/zoey.json` | `scripts/build_zoey.py` | when photos change |
| `data/me/*.png`, `data/me/sheets.json` | `scripts/build_me.py` from AWS Terrain Tiles | only to change the chart bounds |
| `data/radar.json` | `scripts/build_radar.py` from three public GitHub mirrors (atc-radar, danielway/nexrad, pyart) | by hand |

## Development

No build step. Serve the directory with any static server:

```sh
python3 -m http.server
```

Site constants (airport, coordinates, runway geometry, nearby fields, TAF
stations, snapshot URLs) live in `js/site-config.js` as one `SITE` global;
`pi/site.env.example` is the Pi-side mirror. Edit those, not the consumers.

Assets are versioned by query string (`js/foo.js?v=N`). Change one, bump the
number everywhere it's referenced, or GitHub Pages keeps serving the cached
copy.

The site deploys itself on push to `main`. API keys never belong in this repo;
it's public.
