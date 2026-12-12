// The overview's map preview: a still map of both crossings' routes in the chosen direction, coloured by live
// road speed. It does not pan or zoom, so a swipe over it always scrolls the page; a tap anywhere opens the live
// map (the "lite map" pattern: a static preview in a scrolling page, the full map one tap away).
//
// The map is made once and moved into each fresh render of the overview, so a data refresh does not reload it.
import { MAP, CROSSINGS } from './config.js';
import { loadLib, addRouteLayers, routeFeatures } from './map.js';
import { routeGeometry } from './data.js';
import { pointAt, esc } from './util.js';
import { icon } from './ui.js';

const PAD = { top: 34, bottom: 34, left: 26, right: 26 };
let el = null, map = null, ready = false, dir = 'SG_TO_MY', labels = [];

export function mount(slot, dirKey) {
    dir = dirKey;
    if (!el) build();
    slot.replaceWith(el);
    if (ready) { map.resize(); draw(); }
}

function build() {
    el = document.createElement('div');
    el.className = 'thumb';
    el.innerHTML = `
        <div class="thumb-map" aria-hidden="true"></div>
        <a class="thumb-open" href="#/map" aria-label="Open the live map: road speeds, queues and cameras at both crossings">
            <span class="thumb-cta">${icon('map')}Live map${icon('chev-right')}</span>
        </a>
        <a class="thumb-attr" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>`;
    loadLib().then(() => {
        map = new window.maplibregl.Map({
            container: el.querySelector('.thumb-map'),
            style: MAP.style,
            center: [103.72, 1.40],
            zoom: 10.2,
            interactive: false,
            attributionControl: false,
            fadeDuration: 0,
        });
        map.on('load', () => {
            ready = true;
            addRouteLayers(map);
            el.classList.add('ready');
            draw();
        });
    }).catch(() => el.classList.add('failed'));
}

function draw() {
    const { casing, speed, approach, approachBase, bounds } = routeFeatures(dir);
    map.getSource('casing').setData(casing);
    map.getSource('speed').setData(speed);
    map.getSource('approach-base').setData(approachBase);
    map.getSource('approach').setData(approach);
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: PAD, duration: 0, maxZoom: 13 });
    // Each crossing's name beside its checkpoints, on the side facing the other crossing, as on the live map.
    labels.forEach((m) => m.remove());
    labels = [];
    for (const cKey of ['woodlands', 'tuas']) {
        const g = routeGeometry(cKey, dir);
        if (!g?.zones.length) continue;
        const zs = [...g.zones].sort((a, b) => a.from - b.from);
        const [lat, lon] = pointAt(g.pm, (zs[0].from + zs.at(-1).to) / 2);
        const west = cKey === 'woodlands';
        const tag = document.createElement('span');
        tag.className = 'thumb-tag';
        tag.innerHTML = `<i style="background:${CROSSINGS[cKey].color}"></i>${esc(CROSSINGS[cKey].short)}`;
        labels.push(new window.maplibregl.Marker({ element: tag, anchor: west ? 'right' : 'left', offset: [west ? -12 : 12, 0] }).setLngLat([lon, lat]).addTo(map));
    }
}
