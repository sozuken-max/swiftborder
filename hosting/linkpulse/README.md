# LinkPulse (mobile preview)

A mobile-first front end for SwiftBorder, served at `/linkpulse/` on the existing Firebase Hosting site. This README is internal: `firebase.json` ignores `**/README.md`, so it is not deployed. It is a **design exercise**: it reads the same public feeds as the classic dashboard (`../index.html`) and writes nothing to any backend.

Plain HTML, CSS and ES modules, with no build step. All paths are relative, so the folder can move to its own site later as it is (see "Moving it out").

## Product rules

- **Branding:** the UI names no data vendor (no Google Maps, TomTom) and no NUS-ISS; it is headed for commercial use. The one credit is the map's: © OpenStreetMap contributors (OpenFreeMap tiles, MapLibre), which the licence requires. LTA cameras keep their data.gov.sg credit. The route feed's file name (`route-map-tomtom.json`) is set by the backend and appears only in the source.
- **Layout:** portrait column (600 px max). The page scrolls itself rather than an inner box. One compact sticky header at every width: the brand, a To JB | To SG switch (both destinations side by side with their flags, the picked one filled in its colour; hidden on Cameras, where it changes nothing; on the Map it only picks which direction is highlighted when a crossing is opened) and a menu button. Below 393 px the switch tightens, below 367 px the brand shows its logo only, below 341 px the flags drop, so the header never scrolls sideways. The menu holds the sections, "Data and about" and the classic dashboard. There is no bottom tab bar and no alerts bell. No phone frame.
- **Your crossing, no verdict:** most drivers always use the same crossing (the detour is rarely worth it short of a long trip), so the app keeps one saved crossing (`lp.prefs`), shows its minutes first and opens Forecast and Cameras on it. It never tells people which crossing to take; the other one is a row and a line beside it.
- **Direction at a glance:** every page with a direction takes its destination's colour, so which way the numbers are for shows without reading the header (`html[data-dir]`, set in `js/main.js`). To JB is teal (`#0f766e`) with the Malaysian flag; To SG is indigo (`#4f46e5`) with the Singapore flag. Neither hue is a congestion colour or a crossing's chart colour (`DIRS[...].theme`). The cues: the header switch; on the overview the destination's photo behind the hero, the destination as a flag chip ("To Johor via") and "to JB" / "to SG" under each crossing's minutes; a flag chip by the trend chart, the forecast page's date and the 7-day history (`dirTag` in `js/ui.js`); and the browser bar's tint (`theme-color`). Flags are round icons of one size (16 px, 18 px in the hero chip), as in currency and travel apps, in colours softened to sit with the site; Malaysia's 14 stripes are drawn as 7 at that size. Cameras has no direction. The photos were supplied by the team; their source and licence are not recorded here.
- **Overview hero:** the destination's photo behind the header and the hero, with the text in white on its quiet part: Johor's green hills, with the JOHOR BAHRU sign just under the text (`img/dir-my.webp`), or open sky over Marina Bay Sands, with the SkyPark just under the text (`img/dir-sg.webp`; its top 226 px of sky is the photo's own sky colour extended). A light dark shade keeps the text clear and the photo fades into the page at its foot; on wide screens it keeps to the content column. Only the shown direction's photo is fetched. Nothing moves.
- **Charts:** every chart has a minutes axis from 0 on a neutral grid and the two level thresholds as dashed reference lines, named "busy" and "heavy" in a margin right of the plot (no tinted background bands: they read as the chart's own colour). A crossing's live and forecast line takes its level's colour as it crosses each threshold (green under 30, amber to 50, red over 50), so a heavy hour looks heavy; the typical day is a quiet grey dotted line. Lines are rounded curves through the real readings and nothing else: no in-between points and no averaging, and a gap of more than 2.5 times a series' usual spacing (a missed fetch) breaks the line. The time axis has a label every 2 hours on the clock's even hours (4pm, 6pm, …) with a tick, and a short tick every hour between, the same on every chart; nothing gives way to "now", which is said above the plot (the Now bubble, or a Now label at the top of its line). Trend charts have a crosshair (hover, or tap on a phone) that reads every named line at the nearest reading. Where both crossings share a chart (the overview), colour is identity instead: Woodlands blue (`#257de0`), Tuas plum (`#9b2fae`), each line labelled at its latest reading.
- **Map panel (a straight, north-up diagram):** a geographic map does not say at a glance which side is Singapore and which way each line goes, so a crossing opens as a linear diagram, the way transit strip maps and highway congestion boards draw a road: Malaysia at the top, Singapore at the bottom, a dashed border line between, and the two carriageways side by side as on the road (To Johor on the left going up, To Singapore on the right going down; traffic keeps left), in speed colours (one shape per carriageway, a hard-stop gradient, so no seams), with three chevrons cut out of each line (a mask) and a plain point at its end, no wider than the line, at the chevrons' slope (`CHEV_SLOPE`, shared with the map's arrows); a dashed line marks the border on neutral grey surfaces, so colour means speed only. Each checkpoint is a white platform under both; beside it, on each carriageway's side, that clearance's minutes and queue. Both checkpoints land on fixed marks whatever their real distances, so the two directions line up; between marks the line keeps its real proportions. Above it, both directions' minutes as a segmented control (a grey track, the highlighted direction on a raised white thumb, the other at full strength so it reads as a choice); on the map the other direction is faded. It starts on the header's direction; a tap on the other head, a banner row or a line switches it without moving the map, and the header switch moves it too. On a phone the panel sits across the bottom, on a wide screen at the bottom left; Escape or X closes it.
- **Maps in the page:** a still preview (no pan or zoom, so a swipe always scrolls the page) that opens the live map on a tap, as with Google's lite-mode maps. Only the live map moves. The preview, like the live map, draws both directions. The live map fills the window under the header and has a close (X) button at its top left (and Escape) back to the section it was opened from.

## Screens

| Section | What it shows | Data |
| --- | --- | --- |
| Overview | Your crossing's minutes now, in big type over the destination's photo: the direction as a flag chip, a Woodlands \| Tuas switch, the level, trend, queue, gap to usual and the reading's time. One card: a still map of both routes, both directions, in road-speed colours (a tap opens the live map) and a row per crossing (minutes with "to JB" or "to SG" under them, trend, queue, gap to usual; a tap opens the map on it with its panel open, `#/map/<crossing>`). One chart of both crossings, 3 h back and 3 h ahead (Woodlands' forecast dashed; Tuas has none yet), ending in a link to Forecast and history. | Live |
| Forecast and history | One chart of today, 6 h back and 5 h ahead (live, forecast, typical day), with the quiet window shaded on it, a one-line label over it with the time of the lowest point ("Quiet window 1:50 AM"), and said in a line above with its range (the forecast points within 3 min of the lowest in the next 5 h); no separate legend entry; Woodlands only, Tuas shows an empty state and its last 3 h. Then the past 7 days as a day-by-hour grid coloured by level, the hour now outlined, a tap reading out a cell, the busiest and calmest daytime hours. A small Woodlands \| Tuas switch beside the title. | Live (model is exploratory); **7 days is a generated sample** until past days are stored (`js/history.js`, labelled Sample) |
| Map | Both crossings in **both directions at once** on a light map, each stretch in its speed colour, each direction on the left of its travel with chevrons the way it goes (fixed points every 300 m along each route, every other one from zoom 13 and the rest from 15, so they keep their place on the road as you zoom), and the approach roads to Woodlands (BKE from the KJE, the KJE, SLE and Mandai Rd within 4 km of the BKE, Woodlands Rd, Woodlands Centre Rd, Turf Club Ave) in the same colours under the route. A banner per crossing gives both directions (↑ To Johor, ↓ To Singapore) and their minutes; zoomed out, SINGAPORE and MALAYSIA are written over their land. A tap on a banner, a line or a chip opens the crossing's panel (below) and moves the map to it. Clickable camera pins at LTA's positions, each with a point the way the camera looks (headings read off LTA's frames, `CAMERA_HEADING`). A location button. Pans and zooms freely within Singapore and about 25 km round it. MapLibre + OpenFreeMap, loaded on first visit. | Live |
| Cameras | LTA cameras per crossing, refreshed every minute. A tap (here or on a map pin) opens the camera with its **last hour**: a slider to scrub through about 12 frames and a play button, so you can see the queue grow or clear. The frames come from `camera-history.json` (written by the fetcher every run, `services/gmapfetcher` "Camera history") plus the feed's frames since that run, asked the same way. Each frame is shown from its LTA link, which never changes, so the browser downloads a frame once and later checks cost a `304`; the fetcher's copy stands in if a link fails. Before the fetcher writes the file, the page asks the feed for the whole hour itself (15 small calls). | Live |
| Trips | Live tracking card and crossing history. | **Preview / sample** |

Only car crossings are covered; there is no travel-mode picker.

## Map rules (same as the classic route map)

- **Line:** the classic map's steps (`data.js` `lineRuns`, after `routemap.js` `runsOf`): a stretch under `minM` is folded into its longer neighbour; a moving gap between two slow stretches, up to `gapM` and under `gapKmh` (or under 2 x `minM` at any speed), takes the faster neighbour's speed, except behind a checkpoint. The numbers are the feed's `queue_rule`.
- **Colours:** green from 30 km/h (the queue rule's slow speed, so no queue is green), yellow 20–30, orange 10–20, red under 10, dark red under 3 (drawn, not in the key). Same hues as the classic map.
- **Approach roads (To Johor only):** thinner lines under the route, in two layers: the whole network from `data/approach-roads.json` (OpenStreetMap lines, built by `scripts/build_approach_roads.mjs`) drawn continuously in `APPROACH_BASE` (green), and the speed colours on top from the fetcher's `approaches-tomtom.json` (section speeds; `gmapfetcher/README.md`, "Approach roads"). A section TomTom has no speed for shows the base. Same colour scale; a closed road is dark red. Where an approach runs along the route, the route's colours show on top. Hidden when the file is older than `staleAfterMin`, and in MY → SG (nothing covers the Singapore exits yet). The overview's still map shows them too.
- **Queues:** the fetcher's (`queues` in the feed): the slow line reaching a checkpoint, yellow included. LinkPulse works out none of its own and draws no queue outline.
- **Breakdown:** two clearances per direction, from the start to the first checkpoint's exit, then on to the end, named by the checkpoint's country. All the map's minutes are the route reading's (TomTom), as on the classic map: the card's total is the reading's trip time, and each clearance's minutes are its share of it by the reading's time on each part, so they add up to the total. Each clearance's minutes are coloured against half the trip thresholds (green under 15, amber 15–25, red over 25). Each queue reads "Queue x.x km" (0.0 when there is none); when the second queue reaches the first checkpoint's exit (the classic map's "back to back") a second line says "Tailback to SG checkpoint" (or MY).
- **Woodlands has two numbers until the move to TomTom:** the overview and forecast use the Google Maps travel time (its real readings only; the straight-line 5-minute fill in `traffic-24h.json` is for the classic dashboard and is skipped); the map uses the TomTom reading. They come from different providers and can be far apart (11 Dec 09:20 SGT, To Johor: 51 min Google, 36 min TomTom). Tuas is TomTom everywhere.
- **Location:** a tap asks for permission, then follows a blue dot (accuracy circle, heading cone from 5 km/h). Dragging stops following (tap to recentre); a tap while following turns it off. Outside the map's area the button says so. The position stays in the page; only an on/off choice is saved (`lp.location`), and the GPS stops when you leave the Map.

## Where the numbers come from

- **Woodlands minutes:** Google Maps, `traffic-24h.json` (the same series and forecast the classic site uses).
- **Tuas minutes:** TomTom, `route-map-tomtom.json`. There is no Google Maps series or forecast for Tuas.
- **Approach road speeds:** TomTom traffic-flow tiles, `approaches-tomtom.json`. Speeds only, no minutes: they are not part of any trip time.
- The two providers differ, so a gap under 5 min reads as "about the same". Both cover each checkpoint's road stretch, not door to door.
- **Forecast:** forecast-api `?curve=forecast&hours=5` and `?baseline=profile&hours=24` (read-only GETs; no LLM `?advice` call). It is labelled exploratory, and no accuracy is claimed.

## What is not real

- **Trip tracking** moves a dot along today's TomTom route in 40 s. It does not use GPS.
- **Trip history** is fixed sample data, plus preview trips saved to `localStorage` (`lp.trips`).
- **Past 7 days** on Forecast and history is a generated pattern (weekday peaks plus noise, `js/history.js` `sampleMin`). Nothing stores past days yet; replace `sampleMin` with stored hourly means and drop the Sample label.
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

Copy this folder to the new site's public root. The one link outside it, "Classic dashboard" (`../`), needs pointing at the old site's URL. Nothing else refers outside the folder.

## Files

`js/config.js` endpoints, crossings, cameras, thresholds · `js/data.js` fetch + model · `js/main.js` state, routing, header (direction, menu), about sheet · one module per section (`overview`, `forecast`, `map`, `cameras`, `trips`) · `js/mapthumb.js` the overview's still map · `js/charts.js` SVG charts and crosshair · `css/app.css`.
