# LinkPulse (mobile preview)

A mobile-first front end for SwiftBorder, served at `/linkpulse/` on the existing Firebase Hosting site. This README is internal: `firebase.json` ignores `**/README.md`, so it is not deployed. It is a **design exercise**: it reads the same public feeds as the classic dashboard (`../index.html`) and writes nothing to any backend.

Plain HTML, CSS and ES modules, with no build step. All paths are relative, so the folder can move to its own site later as it is (see "Moving it out").

## Product rules

- **Branding:** the UI names no data vendor (no Google Maps, TomTom) and no NUS-ISS; it is headed for commercial use. The one credit is the map's: © OpenStreetMap contributors (OpenFreeMap tiles, MapLibre), which the licence requires. LTA cameras keep their data.gov.sg credit. The route feed's file name (`route-map-tomtom.json`) is set by the backend and appears only in the source.
- **Layout:** portrait column (600 px max). The page scrolls itself rather than an inner box. Under 1000 px wide the tabs are a floating bottom bar; from 1000 px they move into a sticky top bar, and the camera photo spans the window. No phone frame.
- **Charts:** every chart has a minutes axis from 0 and faint bands for the congestion levels (<30 smooth, 30–50 busy, >50 heavy), drawn at their real pixel width.
- **Navigate:** hands off to the device's maps app (`geo:` on Android, the system maps link on iOS) and falls back to OpenStreetMap directions on desktop.

## Screens

| Tab | What it shows | Data |
| --- | --- | --- |
| Overview | Best crossing now (Woodlands vs Tuas), minutes, trend, gap to typical, live trend chart, cameras strip. The header photo is the live LTA frame of the recommended crossing. | Live |
| Forecast | Best time to go in the next 5 h, half-hour strip, forecast vs typical chart, typical next 24 h. Woodlands only; Tuas shows an empty state and its last 3 h. | Live (model is exploratory) |
| Map | TomTom routes for both crossings coloured by live speed, minutes per crossing, camera pins. MapLibre + OpenFreeMap, loaded on first visit. | Live |
| Cameras | LTA cameras per crossing, refreshed every minute, tap for full view. | Live |
| Trips | Live tracking card and crossing history. | **Preview / sample** |

Alerts (bell) are a design placeholder. Only car crossings are covered; there is no travel-mode picker.

## Where the numbers come from

- **Woodlands minutes:** Google Maps, `traffic-24h.json` (the same series and forecast the classic site uses).
- **Tuas minutes:** TomTom, `route-map-tomtom.json`. There is no Google Maps series or forecast for Tuas.
- The two providers differ, so a gap under 5 min reads as "about the same". Both cover each checkpoint's road stretch, not door to door.
- **Forecast:** forecast-api `?curve=forecast&hours=5` and `?baseline=profile&hours=24` (read-only GETs; no LLM `?advice` call). It is labelled exploratory, and no accuracy is claimed.

## What is not real

- **Trip tracking** moves a dot along today's TomTom route in 40 s. It does not use GPS.
- **Trip history** is fixed sample data, plus preview trips saved to `localStorage` (`lp.trips`).
- **Alerts** are switches saved to `localStorage` (`lp.alerts`). No notifications are sent.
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

Copy this folder to the new site's public root. The one link outside it, "classic dashboard" (`../`), needs pointing at the old site's URL. Nothing else refers outside the folder.

## Files

`js/config.js` endpoints, crossings, cameras, thresholds · `js/data.js` fetch + model · `js/main.js` state, tabs, sheets · one module per tab (`overview`, `forecast`, `map`, `cameras`, `trips`) · `js/charts.js` SVG trend chart · `css/app.css`.
