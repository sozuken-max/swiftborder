# LinkPulse (mobile preview)

A mobile-first front end for SwiftBorder, served at `/linkpulse/` on the existing Firebase Hosting site. This README is internal: `firebase.json` ignores `**/README.md`, so it is not deployed. It is a **design exercise**: it reads the same public feeds as the classic dashboard (`../index.html`) and writes nothing to any backend.

Plain HTML, CSS and ES modules, with no build step. All paths are relative. The live map is the classic site's own (`../routemap.js`, `../routemap.css`), so the folder needs those two files beside it if it moves (see "Moving it out").

## Product rules

- **Branding:** the UI names no data vendor (no Google Maps, TomTom) and no NUS-ISS; it is headed for commercial use. The one credit is the map's: © OpenStreetMap contributors (OpenFreeMap tiles, MapLibre), which the licence requires. LTA cameras keep their data.gov.sg credit. The route feed's file name (`route-map-tomtom.json`) is set by the backend and appears only in the source. The shared map is told not to name its traffic source (`ROUTE_MAP_OPTIONS.traffic = ''`).
- **Layout:** portrait column (600 px max). The page scrolls itself rather than an inner box. One compact sticky header at every width: the brand, a direction pill (one tap swaps SG → MY and MY → SG; hidden on Cameras, where it changes nothing) and a menu button. The menu holds the sections, "Data and about" and the classic dashboard. There is no bottom tab bar and no alerts bell. No phone frame.
- **Charts:** every chart has a minutes axis from 0 and faint bands for the congestion levels (<30 smooth, 30–50 busy, >50 heavy), drawn at their real pixel width.
- **Navigate:** hands off to the device's maps app (`geo:` on Android, the system maps link on iOS) and falls back to OpenStreetMap directions on desktop.

## Screens

| Section | What it shows | Data |
| --- | --- | --- |
| Overview | The answer (best crossing now, its minutes, the gap), both crossings in one card (minutes, trend, queue, gap to usual; a tap picks one), the live map tile of the one picked, its trend chart. The header photo is the live LTA frame of the recommended crossing. | Live |
| Forecast | Best time to go in the next 5 h, half-hour strip, forecast vs typical chart, typical next 24 h. Woodlands only; Tuas shows an empty state and its last 3 h. A small Woodlands \| Tuas switch beside the title. | Live (model is exploratory) |
| Live map | The classic site's route map, opened over the window at `#map/woodlands` or `#map/tuas` (from the menu, `#/map`, or a tap on the overview tile): each stretch in its speed colour, a banner and a clearance label per direction (queue and minutes, SG and MY), a card with the last 3 h, playback, the Woodlands \| Tuas switch, scale bar and your location. Back or × returns. | Live |
| Cameras | LTA cameras per crossing, refreshed every minute, tap for full view. | Live |
| Trips | Live tracking card and crossing history. | **Preview / sample** |

Only car crossings are covered; there is no travel-mode picker.

## Where the numbers come from

- **Woodlands minutes:** Google Maps, `traffic-24h.json` (the same series and forecast the classic site uses).
- **Tuas minutes:** TomTom, `route-map-tomtom.json`. There is no Google Maps series or forecast for Tuas.
- The two providers differ, so a gap under 5 min reads as "about the same". Both cover each checkpoint's road stretch, not door to door.
- **Forecast:** forecast-api `?curve=forecast&hours=5` and `?baseline=profile&hours=24` (read-only GETs; no LLM `?advice` call). It is labelled exploratory, and no accuracy is claimed.

## What is not real

- **Trip tracking** moves a dot along today's TomTom route in 40 s. It does not use GPS.
- **Trip history** is fixed sample data, plus preview trips saved to `localStorage` (`lp.trips`).
- Everything sample is marked "Sample" or "Preview" in the UI.

## Run locally

```bash
cd hosting && python3 -m http.server 8000
```

Open http://localhost:8000/linkpulse/. To try it on a phone, open the same port on your computer's LAN IP. Every feed sends `Access-Control-Allow-Origin: *`.

## Preview on Firebase without touching live

```bash
firebase hosting:channel:deploy linkpulse --expires 7d
```

The channel URL ends in `/linkpulse/`. This deploys the whole `hosting/` folder to a temporary channel; the live site is unchanged.

## Moving it out

Copy this folder to the new site's public root, with `../routemap.js` and `../routemap.css` beside it, and point `MAP.routemapJs` / `MAP.routemapCss` in `js/config.js` at the copies. The other link outside it, "Classic dashboard" (`../`), needs pointing at the old site's URL. A copied map no longer picks up the classic site's map changes.

## Files

`js/config.js` endpoints, crossings, cameras, thresholds · `js/data.js` fetch + model · `js/main.js` state, routing, header (direction, menu), about sheet · one module per section (`overview`, `forecast`, `cameras`, `trips`) · `js/map.js` loads the shared route map and opens it · `js/charts.js` SVG trend chart · `css/app.css`.
