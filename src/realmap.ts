// The open city laid over the real world at its true size. A second map with OpenStreetMap data stands under the
// city's own, which loses its ground and water; the two move together. The tiles come from OpenFreeMap
// (openfreemap.org, no key), and nothing is asked of it before this is opened.
import { Map as MLMap, Marker, AttributionControl, type GeoJSONSource } from 'maplibre-gl';
import type { BuiltCity } from './build';
import { fmtFixed, locale, t } from './i18n';
import { fmtAreaLarge } from './units';
import { fromLngLat, getNorth, toLngLat, type XY } from './geo';

const TILES = 'https://tiles.openfreemap.org/styles/';
/** what would cover the real map */
const GROUND = ['land', 'dem', 'contours', 'grid'], COVER = ['background', 'satellite', 'water', 'water-canal', 'water-edge'];
export const PLACES: [string, number, number][] = [['Seoul', 126.985, 37.555], ['Busan', 129.06, 35.155], ['Tokyo', 139.755, 35.68], ['Osaka', 135.5, 34.685], ['Beijing', 116.395, 39.91], ['Shanghai', 121.475, 31.232], ['Hong Kong', 114.17, 22.3], ['Taipei', 121.53, 25.045], ['Bangkok', 100.52, 13.75], ['Singapore', 103.84, 1.3], ['Sydney', 151.2, -33.88], ['Dubai', 55.3, 25.24], ['Istanbul', 28.98, 41.03], ['Moscow', 37.618, 55.752], ['Berlin', 13.4, 52.518], ['Amsterdam', 4.895, 52.37], ['Paris', 2.345, 48.857], ['London', -0.115, 51.51], ['Rome', 12.485, 41.895], ['Madrid', -3.7, 40.42], ['New York', -73.985, 40.745], ['Chicago', -87.65, 41.88], ['Toronto', -79.39, 43.665], ['Los Angeles', -118.255, 34.045], ['San Francisco', -122.435, 37.765], ['Mexico City', -99.145, 19.43], ['São Paulo', -46.64, -23.555]];
type Mode = 'over' | 'side' | 'shape';
/** square metres: a size people know. Yeouido inside its embankment, as the Korean ministry of land counts it; Central Park is 843 acres */
const KNOWN = { yeouido: 2.9e6, park: 3.41e6 };

/** square metres of polygons on the city's own map, without their holes */
export const sizeOf = (polys: XY[][][]) => polys.reduce((sum, rings) => sum + rings.reduce((n, ring, i) => { const p = ring.map((q) => fromLngLat(...q)); let a = 0; for (let k = 0; k < p.length; k++) { const q = p[(k + 1) % p.length]; a += p[k][0] * q[1] - q[0] * p[k][1]; } return n + (i ? -1 : 1) * Math.abs(a / 2); }, 0), 0);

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
/** a point of the city's own map, in the world */
export const place = (l: Laid, p: XY): XY => under(l, { center: p, zoom: 0, bearing: 0 }).center;
export function over(l: Laid, v: View): View {
  const c = fromLngLat(...v.center), k = stretch(l.at[1]), a = fromLngLat(...l.at), o = turned([(c[0] - a[0]) / k, (c[1] - a[1]) / k], -l.turn);
  return { center: toLngLat(l.mid[0] + o[0], l.mid[1] + o[1]), zoom: v.zoom + Math.log2(k), bearing: v.bearing - l.turn };
}

export function createRealMap(map: MLMap, deps: { city: () => BuiltCity | null; dark: () => boolean; /** how the map draws a layer when this is closed */ drawn: (id: string) => any; /** shows the whole city */ whole: () => void; onOpen: () => void; toast: (s: string) => void }) {
  let real: MLMap | null = null, grip: Marker | null = null, laid: Laid = { mid: [0, 0], at: [0, 0], turn: 0 }, dark = false, zoomOut = 0, bounds: ReturnType<MLMap['getMaxBounds']> = null, told = false, mode: Mode = 'over', see = 1, built: XY[][][] = [];
  const hidden = new Set<string>();
  const below = document.createElement('div'); below.id = 'realmap';
  const el = document.createElement('div'); el.id = 'realPanel'; el.className = 'card'; el.hidden = true;
  document.body.appendChild(el);
  const city$ = () => map.getCanvas().style;
  const viewOf = (m: MLMap): View => { const c = m.getCenter(); return { center: [c.lng, c.lat], zoom: m.getZoom(), bearing: m.getBearing() }; };
  const follow = () => { real?.jumpTo({ ...under(laid, viewOf(map)), pitch: map.getPitch(), padding: { top: 0, right: 0, bottom: 0, left: mode === 'side' && innerWidth > 640 ? 348 : 0 } }); };
  /** the edge of the city on the real map: beside the city or alone, that is what is compared */
  const edge = () => ({ type: 'FeatureCollection' as const, features: mode === 'over' ? [] : built.map((c) => ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: c.map((ring) => ring.map((p) => place(laid, p))) } })) });
  const drawEdge = () => { (real?.getSource('city') as GeoJSONSource | undefined)?.setData(edge()); };
  /** quieter than the style is made: no road numbers or street names, names in the reader's language, and railways that can be seen */
  function dress() {
    if (!real) return;
    const name = ['coalesce', ['get', `name:${locale().slice(0, 2)}`], ['get', 'name:latin'], ['get', 'name']] as any;
    for (const l of real.getStyle().layers) {
      if (l.type !== 'symbol') continue;
      if (l['source-layer'] === 'transportation_name' || /label_other|airport/.test(l.id)) real.setLayoutProperty(l.id, 'visibility', 'none');
      else if (l.layout?.['text-field']) real.setLayoutProperty(l.id, 'text-field', name);
    }
    const first = real.getStyle().layers.find((l) => l.type === 'symbol')?.id, ink = dark ? '#8ab4f8' : '#1a56c4';
    if (real.getSource('openmaptiles')) real.addLayer({ id: 'rails', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 9, filter: ['all', ['in', ['get', 'class'], ['literal', ['rail', 'transit']]], ['!', ['has', 'service']]], paint: { 'line-color': ['match', ['get', 'subclass'], ['subway', 'light_rail', 'monorail'], dark ? '#5bb974' : '#188038', dark ? '#80868b' : '#a5a9ae'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 1.8, 16, 3] } }, first);
    real.addSource('city', { type: 'geojson', data: edge() });
    real.addLayer({ id: 'city-fill', type: 'fill', source: 'city', paint: { 'fill-color': ink, 'fill-opacity': 0.18 } }, first);
    real.addLayer({ id: 'city-edge', type: 'line', source: 'city', layout: { 'line-join': 'round' }, paint: { 'line-color': ink, 'line-width': 2 } }, first);
  }
  /** moves or turns the city while the real map stays where it is */
  const lay = (next: Partial<Laid>) => { const v = viewOf(real!); laid = { ...laid, ...next }; map.jumpTo(over(laid, v)); follow(); drawEdge(); };
  const nudge = (dx: number, dy: number) => { const p = real!.project(laid.at), q = real!.unproject([p.x + dx, p.y + dy]).wrap(); lay({ at: [q.lng, Math.max(-75, Math.min(75, q.lat))] }); };

  /** the middle of what is built (a few farms out in the country don't count) */
  function middle(c: BuiltCity): { mid: XY; box: [XY, XY] } {
    const at = (c.sources.lots as any).features.map((f: any) => f.geometry.coordinates[0][0]) as XY[];
    if (at.length < 20) { const [a, b] = c.meta.bounds as [XY, XY], p = fromLngLat(...a), q = fromLngLat(...b); return { mid: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], box: [a, b] }; }
    const side = (k: 0 | 1) => { const v = at.map((p) => p[k]).sort((a, b) => a - b); return [v[Math.floor(v.length * 0.01)], v[Math.floor(v.length * 0.99)]]; };
    const [w, e] = side(0), [s, n] = side(1), p = fromLngLat(w, s), q = fromLngLat(e, n);
    return { mid: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], box: [[w, s], [e, n]] };
  }
  function clear() {
    if (mode === 'side') return;
    for (const id of map.getLayersOrder()) {
      const l = map.getLayer(id) as { id: string; source?: string } | undefined;
      if (!l || !(COVER.includes(l.id) || GROUND.includes(l.source ?? ''))) continue;
      if (l.id === 'urban') continue;
      hidden.add(l.id); map.setLayoutProperty(l.id, 'visibility', 'none');
    }
    // the built-up ground in a colour of its own: white streets on a white map can't be told apart
    if (map.getLayer('urban')) { map.setPaintProperty('urban', 'fill-color', deps.dark() ? '#34507f' : '#bcd3fb'); map.setPaintProperty('urban', 'fill-opacity', 0.9); }
  }
  function restore() {
    for (const id of hidden) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', deps.drawn(id)?.layout?.visibility ?? 'visible');
    hidden.clear();
    if (map.getLayer('urban')) for (const k of ['fill-color', 'fill-opacity'] as const) map.setPaintProperty('urban', k, deps.drawn('urban')?.paint?.[k]);
  }
  function setMode(m: Mode) {
    mode = m; document.body.dataset.real = m;
    if (m === 'side') restore(); else clear();
    city$().opacity = m === 'over' ? String(see) : m === 'shape' ? '0' : '';
    render(); document.body.style.setProperty('--real-h', `${el.offsetHeight}px`);
    map.resize(); real?.resize(); frame(); follow(); drawEdge();
  }
  // beside each other the real map is moved by itself: the city stays, and stands somewhere else
  below.onpointerdown = (e) => {
    if (mode !== 'side' || !real) return;
    below.setPointerCapture(e.pointerId); let x = e.clientX, y = e.clientY;
    below.onpointermove = (m) => { if (m.pointerId !== e.pointerId) return; const p = real!.project(laid.at), q = real!.unproject([p.x - m.clientX + x, p.y - m.clientY + y]).wrap(); x = m.clientX; y = m.clientY; laid = { ...laid, at: [q.lng, Math.max(-75, Math.min(75, q.lat))] }; follow(); drawEdge(); elsewhere(); };
    below.onpointerup = below.onpointercancel = () => { below.onpointermove = below.onpointerup = below.onpointercancel = null; };
  };
  below.addEventListener('wheel', (e) => { if (mode !== 'side') return; e.preventDefault(); map.jumpTo({ zoom: map.getZoom() - e.deltaY / (e.deltaMode ? 12 : 300) }); }, { passive: false });
  function handle(): HTMLElement {
    const b = document.createElement('button');
    b.className = 'real-grip'; b.type = 'button'; b.setAttribute('aria-label', t('Move the city'));
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2l4 4h-3v5h5V8l4 4-4 4v-3h-5v5h3l-4 4-4-4h3v-5H6v3l-4-4 4-4v3h5V6H8z"/></svg>';
    b.onpointerdown = (e) => {
      e.preventDefault(); e.stopPropagation(); b.setPointerCapture(e.pointerId); b.classList.add('on');
      let x = e.clientX, y = e.clientY;
      b.onpointermove = (m) => { nudge(m.clientX - x, m.clientY - y); elsewhere(); x = m.clientX; y = m.clientY; };
      b.onpointerup = b.onpointercancel = () => { b.onpointermove = b.onpointerup = b.onpointercancel = null; b.classList.remove('on'); };
    };
    b.onkeydown = (e) => { const d = ({ ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] } as Record<string, [number, number]>)[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); nudge(...d); elsewhere(); } };
    b.onclick = (e) => e.stopPropagation();
    return b;
  }
  function render() {
    void ['Seoul', 'Busan', 'Tokyo', 'Osaka', 'Beijing', 'Shanghai', 'Hong Kong', 'Taipei', 'Bangkok', 'Singapore', 'Sydney', 'Dubai', 'Istanbul', 'Moscow', 'Berlin', 'Amsterdam', 'Paris', 'London', 'Rome', 'Madrid', 'New York', 'Chicago', 'Toronto', 'Los Angeles', 'San Francisco', 'Mexico City', 'São Paulo']; // i18n-keys
    const size = sizeOf(built), ko = locale().startsWith('ko'), n = size / (ko ? KNOWN.yeouido : KNOWN.park), times = fmtFixed(n, n < 10 ? 1 : 0);
    el.innerHTML = `<div class="m-head"><b>${t('On the real map')}</b><button class="icon-btn" data-a="close" aria-label="${t('Close')}"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg></button></div>
      <div class="cl-seg" role="radiogroup" aria-label="${t('On the real map')}">${([['over', t('Overlaid')], ['side', t('Side by side')], ['shape', t('Outline only')]] as const).map(([m, l]) => `<button type="button" role="radio" data-mode-real="${m}" aria-checked="${m === mode}">${l}</button>`).join('')}</div>
      <label class="real-row"><span>${t('City')}</span><select name="place"><option value="" disabled hidden>${t('Somewhere else')}</option>${PLACES.map(([name], i) => `<option value="${i}">${t(name)}</option>`).join('')}</select></label>
      <label class="real-row"><span>${t('Turn')}</span><input type="range" class="tl-range" name="turn" min="-180" max="180" step="1" value="${laid.turn}"></label>
      ${mode === 'over' ? `<label class="real-row"><span>${t('Opacity')}</span><input type="range" class="tl-range" name="see" min="20" max="100" step="1" value="${Math.round(see * 100)}"></label>` : ''}
      ${size > 0 ? `<div class="real-size"><span>${t('Built-up area')}</span><b>${fmtAreaLarge(size)}</b><small>${ko ? t('{n} times Yeouido', { n: times }) : t('{n} times Central Park', { n: times })}</small></div>` : ''}
      <div class="tl-actions">${mode === 'side' ? '' : `<button type="button" class="pill" data-a="here">${t('Bring the city here')}</button>`}<button type="button" class="pill" data-a="save">${t('Save picture')}</button></div>`;
    const sel = el.querySelector('select')!; sel.value = String(PLACES.findIndex(([, lng, lat]) => lng === laid.at[0] && lat === laid.at[1])); if (sel.selectedIndex < 0) sel.value = '';
  }
  /** no longer where a city of the list put it */
  const elsewhere = () => { el.querySelector('select')!.value = ''; };

  let around: [XY, XY] = [[0, 0], [0, 0]];
  /** all of the city clear of the panel, the real north up */
  const frame = () => {
    const wide = innerWidth > 640, side = mode === 'side';
    map.fitBounds(around, { padding: side ? 40 : wide ? { top: 40, bottom: 50, left: 360, right: 80 } : { top: 30, bottom: el.offsetHeight + 40, left: 16, right: 60 }, bearing: -laid.turn, pitch: 0, duration: 0 });
  };
  function open() {
    const c = deps.city();
    if (!c) return;
    deps.onOpen();
    if (real) return;
    const { mid, box } = middle(c);
    laid = { mid, at: [PLACES[0][1], PLACES[0][2]], turn: ((540 - getNorth()) % 360) - 180 }; told = false; mode = 'over'; see = 1;
    built = (c.sources.land as any).features.filter((f: any) => f.properties.kind === 'urban').map((f: any) => f.geometry.coordinates);
    map.getContainer().before(below);
    document.body.classList.add('real-on'); document.body.dataset.real = mode;
    zoomOut = map.getMinZoom(); bounds = map.getMaxBounds(); map.setMaxBounds(null); map.setMinZoom(6); map.resize();
    clear(); render(); el.hidden = false;
    around = box; document.body.style.setProperty('--real-h', `${el.offsetHeight}px`); frame();
    dark = deps.dark();
    real = new MLMap({ container: below, style: TILES + (dark ? 'dark' : 'positron'), interactive: false, attributionControl: false, maxPitch: 75, fadeDuration: 100 });
    real.addControl(new AttributionControl({ compact: false }), 'bottom-right');
    real.on('style.load', dress);
    real.on('error', () => { if (!told && !real?.isStyleLoaded()) { told = true; deps.toast(t('The real map could not be loaded')); } });
    follow(); map.on('move', follow);
    grip = new Marker({ element: handle() }).setLngLat(toLngLat(...mid)).addTo(map);
  }
  function close() {
    if (!real) return;
    map.off('move', follow); grip?.remove(); grip = null; real.remove(); real = null; below.remove(); below.replaceChildren();
    restore();
    city$().opacity = ''; el.hidden = true; document.body.classList.remove('real-on'); delete document.body.dataset.real; map.resize();
    const c = deps.city(); map.setMinZoom(zoomOut); map.setMaxBounds(bounds);
    if (c) { map.jumpTo({ bearing: getNorth(), pitch: 0 }); deps.whole(); }
  }
  /** both maps in one picture, with whose data it is */
  async function save() {
    const pixels = (m: MLMap) => new Promise<HTMLCanvasElement>((done) => {
      m.once('render', () => { const f = m.getCanvas(), c = document.createElement('canvas'); c.width = f.width; c.height = f.height; c.getContext('2d')!.drawImage(f, 0, 0); done(c); });
      m.triggerRepaint();
    });
    const [first, high] = await Promise.all([pixels(real!), pixels(map)]), side = mode === 'side', tall = innerWidth <= 640, k = high.width / map.getCanvas().clientWidth, low = side ? document.createElement('canvas') : first;
    if (side) { low.width = tall ? first.width : first.width + high.width; low.height = tall ? first.height + high.height : first.height; low.getContext('2d')!.drawImage(first, 0, 0); }
    const ctx = low.getContext('2d')!, said = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap · skylinemap.app';
    if (side) ctx.drawImage(high, tall ? 0 : first.width, tall ? first.height : 0); else if (mode === 'over') { ctx.globalAlpha = see; ctx.drawImage(high, 0, 0, low.width, low.height); ctx.globalAlpha = 1; }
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
    else if (b.dataset.a === 'here') { const c = real!.getCenter().wrap(); lay({ at: [c.lng, c.lat] }); elsewhere(); }
    else if (b.dataset.modeReal) { setMode(b.dataset.modeReal as Mode); el.querySelector<HTMLElement>(`[data-mode-real=${mode}]`)?.focus(); }
  });
  el.addEventListener('input', (e) => {
    const r = e.target as HTMLInputElement;
    if (r.name === 'turn') lay({ turn: +r.value });
    else if (r.name === 'see') city$().opacity = String((see = +r.value / 100));
    else if (r.name === 'place' && r.value) { const [, lng, lat] = PLACES[+r.value]; laid = { ...laid, at: [lng, lat] }; frame(); follow(); drawEdge(); }
  });
  return {
    open, close, isActive: () => !!real,
    /** the bearing with the real north at the top, however the city lies on it */
    north: () => -laid.turn,
    /** the map's look changed: what was hidden is shown again, and night has its own real map */
    refresh() { if (!real) return; clear(); if (dark !== deps.dark()) { dark = deps.dark(); real.setStyle(TILES + (dark ? 'dark' : 'positron')); } },
  };
}
