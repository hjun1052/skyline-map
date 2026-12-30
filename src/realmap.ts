// The open city laid over the real world at its true size. A second map with OpenStreetMap data stands under the
// city's own, which loses its ground and water; the two move together. The tiles come from OpenFreeMap
// (openfreemap.org, no key), and nothing is asked of it before this is opened.
import { Map as MLMap, Marker, AttributionControl } from 'maplibre-gl';
import type { BuiltCity } from './build';
import { t } from './i18n';
import { fromLngLat, toLngLat, type XY } from './geo';

const TILES = 'https://tiles.openfreemap.org/styles/';
/** what would cover the real map */
const GROUND = ['land', 'dem', 'contours', 'grid'], COVER = ['background', 'satellite', 'water', 'water-canal', 'water-edge'];
export const PLACES: [string, number, number][] = [['Seoul', 126.985, 37.555], ['Tokyo', 139.755, 35.68], ['Shanghai', 121.475, 31.232], ['New York', -73.985, 40.745], ['Los Angeles', -118.255, 34.045], ['London', -0.115, 51.51], ['Paris', 2.345, 48.857], ['Berlin', 13.4, 52.518]];

const turned = ([x, y]: XY, deg: number): XY => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [x * c + y * s, y * c - x * s]; };
/** how much wider Web Mercator draws a metre at a latitude */
export const stretch = (lat: number) => 1 / Math.cos((lat * Math.PI) / 180);
export interface Laid { /** the city's own middle, metres */ mid: XY; /** where that is in the world */ at: XY; /** degrees clockwise */ turn: number }
interface View { center: XY; zoom: number; bearing: number }
/** the real map's view under a view of the city, and back */
export function under(l: Laid, v: View): View {
  const c = fromLngLat(...v.center), k = stretch(l.at[1]), o = turned([c[0] - l.mid[0], c[1] - l.mid[1]], l.turn), a = fromLngLat(...l.at);
  return { center: toLngLat(a[0] + o[0] * k, a[1] + o[1] * k), zoom: v.zoom - Math.log2(k), bearing: v.bearing + l.turn };
}
export function over(l: Laid, v: View): View {
  const c = fromLngLat(...v.center), k = stretch(l.at[1]), a = fromLngLat(...l.at), o = turned([(c[0] - a[0]) / k, (c[1] - a[1]) / k], -l.turn);
  return { center: toLngLat(l.mid[0] + o[0], l.mid[1] + o[1]), zoom: v.zoom + Math.log2(k), bearing: v.bearing - l.turn };
}

export function createRealMap(map: MLMap, deps: { city: () => BuiltCity | null; dark: () => boolean; /** how the map draws a layer when this is closed */ drawn: (id: string) => any; onOpen: () => void; toast: (s: string) => void }) {
  let real: MLMap | null = null, grip: Marker | null = null, laid: Laid = { mid: [0, 0], at: [0, 0], turn: 0 }, dark = false, zoomOut = 0, told = false;
  const hidden = new Set<string>();
  const below = document.createElement('div'); below.id = 'realmap';
  const el = document.createElement('div'); el.id = 'realPanel'; el.className = 'card'; el.hidden = true;
  document.body.appendChild(el);
  const city$ = () => map.getCanvas().style;
  const viewOf = (m: MLMap): View => { const c = m.getCenter(); return { center: [c.lng, c.lat], zoom: m.getZoom(), bearing: m.getBearing() }; };
  const follow = () => { real?.jumpTo({ ...under(laid, viewOf(map)), pitch: map.getPitch() }); };
  /** moves or turns the city while the real map stays where it is */
  const lay = (next: Partial<Laid>) => { const v = viewOf(real!); laid = { ...laid, ...next }; map.jumpTo(over(laid, v)); follow(); };
  const nudge = (dx: number, dy: number) => { const p = real!.project(laid.at), q = real!.unproject([p.x + dx, p.y + dy]).wrap(); lay({ at: [q.lng, Math.max(-75, Math.min(75, q.lat))] }); };

  /** the middle of what is built (a few farms out in the country don't count) */
  function middle(c: BuiltCity): { mid: XY; box: [XY, XY] } {
    const at = (c.sources.lots as any).features.map((f: any) => f.geometry.coordinates[0][0]) as XY[];
    if (at.length < 20) { const [a, b] = c.meta.bounds as [XY, XY], p = fromLngLat(...a), q = fromLngLat(...b); return { mid: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], box: [a, b] }; }
    const side = (k: 0 | 1) => { const v = at.map((p) => p[k]).sort((a, b) => a - b); return [v[Math.floor(v.length * 0.03)], v[Math.floor(v.length * 0.97)]]; };
    const [w, e] = side(0), [s, n] = side(1), p = fromLngLat(w, s), q = fromLngLat(e, n);
    return { mid: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], box: [[w, s], [e, n]] };
  }
  function clear() {
    for (const id of map.getLayersOrder()) {
      const l = map.getLayer(id) as { id: string; source?: string } | undefined;
      if (!l || !(COVER.includes(l.id) || GROUND.includes(l.source ?? ''))) continue;
      if (l.id === 'urban') continue;
      hidden.add(l.id); map.setLayoutProperty(l.id, 'visibility', 'none');
    }
    // the built-up ground in a colour of its own: white streets on a white map can't be told apart
    if (map.getLayer('urban')) { map.setPaintProperty('urban', 'fill-color', deps.dark() ? '#34507f' : '#bcd3fb'); map.setPaintProperty('urban', 'fill-opacity', 0.9); }
  }
  function handle(): HTMLElement {
    const b = document.createElement('button');
    b.className = 'real-grip'; b.type = 'button'; b.setAttribute('aria-label', t('Move the city'));
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2l4 4h-3v5h5V8l4 4-4 4v-3h-5v5h3l-4 4-4-4h3v-5H6v3l-4-4 4-4v3h5V6H8z"/></svg>';
    b.onpointerdown = (e) => {
      e.preventDefault(); e.stopPropagation(); b.setPointerCapture(e.pointerId); b.classList.add('on');
      let x = e.clientX, y = e.clientY;
      b.onpointermove = (m) => { nudge(m.clientX - x, m.clientY - y); x = m.clientX; y = m.clientY; };
      b.onpointerup = b.onpointercancel = () => { b.onpointermove = b.onpointerup = b.onpointercancel = null; b.classList.remove('on'); };
    };
    b.onkeydown = (e) => { const d = ({ ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] } as Record<string, [number, number]>)[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); nudge(...d); } };
    b.onclick = (e) => e.stopPropagation();
    return b;
  }
  function render() {
    void ['Seoul', 'Tokyo', 'Shanghai', 'New York', 'Los Angeles', 'London', 'Paris', 'Berlin']; // i18n-keys
    el.innerHTML = `<div class="m-head"><b>${t('On the real map')}</b><button class="icon-btn" data-a="close" aria-label="${t('Close')}"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg></button></div>
      <div class="real-places">${PLACES.map(([name, lng, lat], i) => `<button type="button" class="chip${laid.at[0] === lng && laid.at[1] === lat ? ' on' : ''}" data-place="${i}">${t(name)}</button>`).join('')}</div>
      <label class="real-row"><span>${t('Turn')}</span><input type="range" class="tl-range" name="turn" min="-180" max="180" step="1" value="${laid.turn}"></label>
      <label class="real-row"><span>${t('Opacity')}</span><input type="range" class="tl-range" name="see" min="20" max="100" step="1" value="${Math.round(+(city$().opacity || 1) * 100)}"></label>
      <div class="tl-actions"><button type="button" class="pill" data-a="here">${t('Bring the city here')}</button><button type="button" class="pill" data-a="save">${t('Save picture')}</button></div>`;
  }
  const mark = () => el.querySelectorAll<HTMLElement>('[data-place]').forEach((b) => b.classList.toggle('on', PLACES[+b.dataset.place!].slice(1).every((v, k) => v === laid.at[k])));

  let around: [XY, XY] = [[0, 0], [0, 0]];
  /** all of the city clear of the panel, the real north up */
  const frame = () => map.fitBounds(around, { padding: { top: innerWidth > 640 ? 90 : 120, bottom: el.offsetHeight + 60, left: innerWidth > 640 ? 50 : 16, right: innerWidth > 640 ? 70 : 60 }, bearing: -laid.turn, pitch: 0, duration: 0 });
  function open() {
    const c = deps.city();
    if (!c) return;
    deps.onOpen();
    if (real) return;
    const { mid, box } = middle(c);
    laid = { mid, at: [PLACES[0][1], PLACES[0][2]], turn: 0 }; told = false;
    map.getContainer().before(below);
    document.body.classList.add('real-on');
    zoomOut = map.getMinZoom(); map.setMinZoom(6);
    clear(); render(); el.hidden = false;
    around = box; document.body.style.setProperty('--real-h', `${el.offsetHeight}px`); frame();
    dark = deps.dark();
    real = new MLMap({ container: below, style: TILES + (dark ? 'dark' : 'positron'), interactive: false, attributionControl: false, maxPitch: 75, fadeDuration: 100 });
    real.addControl(new AttributionControl({ compact: false }), 'bottom-right');
    real.on('error', () => { if (!told && !real?.isStyleLoaded()) { told = true; deps.toast(t('The real map could not be loaded')); } });
    follow(); map.on('move', follow);
    grip = new Marker({ element: handle() }).setLngLat(toLngLat(...mid)).addTo(map);
  }
  function close() {
    if (!real) return;
    map.off('move', follow); grip?.remove(); grip = null; real.remove(); real = null; below.remove(); below.replaceChildren();
    for (const id of hidden) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', deps.drawn(id)?.layout?.visibility ?? 'visible');
    hidden.clear();
    if (map.getLayer('urban')) for (const k of ['fill-color', 'fill-opacity'] as const) map.setPaintProperty('urban', k, deps.drawn('urban')?.paint?.[k]);
    city$().opacity = ''; el.hidden = true; document.body.classList.remove('real-on');
    const c = deps.city(); map.setMinZoom(zoomOut);
    if (c) map.fitBounds(c.meta.bounds, { padding: 40, bearing: 0, pitch: 0, duration: 0 });
  }
  /** both maps in one picture, with whose data it is */
  async function save() {
    const pixels = (m: MLMap) => new Promise<HTMLCanvasElement>((done) => {
      m.once('render', () => { const f = m.getCanvas(), c = document.createElement('canvas'); c.width = f.width; c.height = f.height; c.getContext('2d')!.drawImage(f, 0, 0); done(c); });
      m.triggerRepaint();
    });
    const [low, high] = await Promise.all([pixels(real!), pixels(map)]), ctx = low.getContext('2d')!, k = low.width / map.getCanvas().clientWidth, said = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap · skylinemap.app';
    ctx.globalAlpha = +(city$().opacity || 1); ctx.drawImage(high, 0, 0, low.width, low.height); ctx.globalAlpha = 1;
    ctx.font = `${12 * k}px Pretendard, sans-serif`;
    const w = ctx.measureText(said).width + 16 * k, h = 24 * k;
    ctx.fillStyle = dark ? 'rgba(32,33,36,.85)' : 'rgba(255,255,255,.85)'; ctx.fillRect(low.width - w, low.height - h, w, h);
    ctx.fillStyle = dark ? '#e8eaed' : '#3c4043'; ctx.fillText(said, low.width - w + 8 * k, low.height - 8 * k);
    const a = document.createElement('a'); a.href = low.toDataURL('image/png'); a.download = `${deps.city()?.meta.name ?? 'map'}.png`; a.click();
  }
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!b) return;
    if (b.dataset.a === 'close') close();
    else if (b.dataset.a === 'save') void save();
    else if (b.dataset.a === 'here') { const c = real!.getCenter().wrap(); lay({ at: [c.lng, c.lat] }); mark(); }
    else if (b.dataset.place) {
      const [, lng, lat] = PLACES[+b.dataset.place]; laid.at = [lng, lat];
      frame(); follow(); mark();
    }
  });
  el.addEventListener('input', (e) => {
    const r = e.target as HTMLInputElement;
    if (r.name === 'turn') lay({ turn: +r.value }); else city$().opacity = String(+r.value / 100);
  });
  return {
    open, close, isActive: () => !!real,
    /** the map's look changed: what was hidden is shown again, and night has its own real map */
    refresh() { if (!real) return; clear(); if (dark !== deps.dark()) { dark = deps.dark(); real.setStyle(TILES + (dark ? 'dark' : 'positron')); } },
  };
}
