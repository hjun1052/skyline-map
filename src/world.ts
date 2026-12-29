// The shared cities as one world (/world): a picture that tools/world makes now and then, and the names of the cities as they are now.
import * as maplibregl from 'maplibre-gl';
import mlWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import './consent';
import './world.css';
import { initLang, locale, t } from './i18n';

interface City { id: string; x: number; y: number; side: number; name: string; by: string; rev: string; picture: boolean; cover: string | null; population: number | null }
/** x and y in points of the largest picture, `size` each way */
interface World { v: string; size: number; levels: number; cities: City[]; lines: { way: 'road' | 'rail'; pts: [number, number][] }[] }

initLang(); maplibregl.setWorkerUrl(mlWorkerUrl);
document.querySelectorAll<HTMLElement>('[data-t]').forEach((e) => { (e.querySelector('span') ?? e).textContent = t(e.dataset.t!); });
const note = document.getElementById('note')!, say = (text: string) => { note.hidden = !text; note.textContent = text; };

try {
  const r = await fetch('/city/world');
  if (r.ok) show((await r.json()) as World); else say(r.status === 404 ? t('There is no world map yet.') : t('Couldn\'t reach the server. Check your connection and try again.'));
} catch (e) { console.error(e); say(t('Couldn\'t reach the server. Check your connection and try again.')); }

function show(w: World) {
  const at = (x: number, y: number) => new maplibregl.MercatorCoordinate(x / w.size, y / w.size).toLngLat(), pt = ([x, y]: [number, number]) => at(x, y).toArray();
  const all = new maplibregl.LngLatBounds(); for (const c of w.cities) all.extend(at(c.x, c.y)).extend(at(c.x + c.side, c.y + c.side));
  if (all.isEmpty()) { say(t('There is no world map yet.')); return; }
  const line = (way: string, paint: object): maplibregl.LayerSpecification => ({ id: way, type: 'line', source: 'lines', filter: ['==', ['get', 'way'], way], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint });
  const map = new maplibregl.Map({
    container: 'map', attributionControl: false, renderWorldCopies: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: w.levels + 2.5, bounds: all, fitBoundsOptions: { padding: 24 },
    style: {
      version: 8,
      sources: {
        land: { type: 'raster', tiles: [`${location.origin}/city/tile/${w.v}-{z}-{x}-{y}`], tileSize: 512, minzoom: 0, maxzoom: w.levels },
        lines: { type: 'geojson', tolerance: 0.2, data: { type: 'FeatureCollection', features: w.lines.map((l) => ({ type: 'Feature', properties: { way: l.way }, geometry: { type: 'LineString', coordinates: l.pts.map(pt) } })) } },
      },
      layers: [
        { id: 'sea', type: 'background', paint: { 'background-color': '#5a88ba' } }, { id: 'land', type: 'raster', source: 'land', paint: { 'raster-fade-duration': 150 } },
        line('rail', { 'line-color': '#5b626e', 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 1, 0.6, 5, 2.4] }), line('road', { 'line-color': '#e5813a', 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 1, 0.9, 5, 4] }),
      ],
    },
  });
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

  // ---- a city's card
  let popup: maplibregl.Popup | null = null;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => { const e = document.createElement(tag); e.textContent = text; e.className = cls; return e; }; // names are strangers' text: never as HTML
  const open = (c: City, keyboard = false) => {
    popup?.remove(); const card = el('a', '', 'w-card'), body = el('div'), img = el('img'); card.href = `/c/${c.id}`; img.alt = '';
    if (c.cover || c.picture) { img.src = c.cover ? `/city/photo/${c.cover}` : `/city/picture/${c.rev}`; card.append(img); } else card.classList.add('bare');
    body.append(el('b', c.name), el('small', c.by), ...(c.population === null ? [] : [el('small', t('Population {n}', { n: c.population.toLocaleString(locale()) }))]), el('i', t('Open map'))); card.append(body);
    const p = popup = new maplibregl.Popup({ maxWidth: 'none', offset: 14, closeOnClick: false, focusAfterOpen: keyboard, locale: { 'Popup.Close': t('Close') } } as maplibregl.PopupOptions).setLngLat(at(c.x + c.side / 2, c.y + c.side / 2)).setDOMContent(card).addTo(map), name = names.get(c)!;
    name.setAttribute('aria-expanded', 'true'); history.replaceState(null, '', `#${c.id}`);
    p.on('close', () => { name.setAttribute('aria-expanded', 'false'); if (popup === p) { popup = null; history.replaceState(null, '', location.pathname); } });
  };
  map.on('click', (e) => { const m = maplibregl.MercatorCoordinate.fromLngLat(e.lngLat), x = m.x * w.size, y = m.y * w.size, c = w.cities.find((o) => x >= o.x && y >= o.y && x <= o.x + o.side && y <= o.y + o.side); if (c) open(c); else popup?.remove(); });

  // ---- names: the largest cities first, and only where there is room
  const cities = [...w.cities].sort((a, b) => (b.population ?? 0) - (a.population ?? 0)), names = new Map<City, HTMLButtonElement>();
  for (const c of cities) {
    const b = el('button', c.name, 'w-name'); b.type = 'button'; b.title = c.name; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false'); names.set(c, b);
    b.onclick = (e) => { e.stopPropagation(); open(c, e.detail === 0); };
    new maplibregl.Marker({ element: b }).setLngLat(at(c.x + c.side / 2, c.y + c.side / 2)).addTo(map);
  }
  const size = new Map(cities.map((c) => { const b = names.get(c)!; return [c, [b.offsetWidth, b.offsetHeight]]; }));
  const room = () => {
    const put: number[][] = [];
    for (const c of cities) {
      const p = map.project(at(c.x + c.side / 2, c.y + c.side / 2)), [a, b] = size.get(c)!, box = [p.x - a / 2, p.y - b / 2, p.x + a / 2, p.y + b / 2], free = !put.some((o) => o[0] < box[2] && o[2] > box[0] && o[1] < box[3] && o[3] > box[1]);
      names.get(c)!.classList.toggle('off', !free); if (free) put.push(box);
    }
  };
  map.on('zoom', room); room();

  const asked = w.cities.find((c) => c.id === location.hash.slice(1));
  if (asked) { map.jumpTo({ center: at(asked.x + asked.side / 2, asked.y + asked.side / 2), zoom: Math.min(w.levels, 3) }); open(asked); }
}
