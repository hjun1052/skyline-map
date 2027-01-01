import { parseImageId, drawShield } from './shields';
import * as maplibregl from 'maplibre-gl';
import { type GeoJSONSource, type LayerSpecification, type MapGeoJSONFeature } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './app.css';
import './consent';
import mlWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { buildStyle, SOURCE_KEYS, type StyleOptions } from './style';
import { elevationAt, registerDemProtocol, setDem } from './dem';
import { addIcons, iconDataUrl } from './icons';
import type { BuiltCity, SearchEntry, FC } from './build';
import { fromLngLat, getNorth, HALF, setMapExtent, setNorth, toLngLat } from './geo';
import { createNorth } from './north-ui';
import { createDirections } from './directions';
import { letter } from './letter';
import { createNav } from './nav-ui';
import { createMeasure } from './measure';
import { createSketch } from './sketch';
import { createReach } from './reach-ui';
import { createTimelapse } from './timelapse';
import { createRealMap } from './realmap';
import { createDiscoveries } from './discover-ui';
import { createClosure, CLOSURE_ICON } from './closure-ui';
import { createSim, type TrafficMode, type TrafficStyle } from './sim-ui';
import { createSchematic } from './schematic-view';
import { createContextStore, createContextEditor, moneyField, parseMoney, describeRule } from './context-ui';
import { bottomSheet, isPhone } from './sheet';
import type { Standing } from './street/standing';
import { createStreet } from './street/ui';
import { createSatellite, liftOverlays } from './street/satellite';
import { mouseScrollRows } from './hscroll';
import { mountFindFile } from './findfile';
import { detectOS } from './findfile-os';
import { keptSize } from './street/keep';
import { forgetKept, onFolder, outlinesOf, typeFiles } from './street/models';
import type { Blocks } from './shapes';
import { cityOf as saveCity, saveOf } from './street/folder';
import { exportTime } from './history';
import { listRecent, rememberMap, rememberPicture, rememberSave, forget, listFolder, keepFolder, forgetFolder, pictureFolder, recentId, type Recent, type FromFolder, type MapFormat } from './recent';
import { createLineGroups } from './line-groups';
import { loadContext, saveContext, sanitizeContext, type CityContext } from './context';
import { showDistrictGlow, clearDistrictGlow } from './district-glow';
import { t, tn, initLang, setLang, onLang, applyStatic, getLang, LANGS, locale, fmtFixed, type Lang } from './i18n';
import { getUnits, setUnits, onUnits, imperial, fmtLength, fmtHeight, fmtWidth, fmtAreaSmall, fmtAreaLarge, fmtSpeed, type Units } from './units';

/** fares and toll prices that came with a city (Send to Phone, a .skysave): checked like an imported context file, and
 *  kept only if this browser has none for that city or older ones */
async function adoptContext(raw: unknown): Promise<void> {
  const r = raw as Partial<CityContext> | null;
  if (!r || typeof r.city !== 'string' || !r.city || r.city.length > 200 || typeof r.updated !== 'string') return;
  const ctx = sanitizeContext(r, r.city), mine = await loadContext(ctx.city);
  if (!(Date.parse(r.updated) <= Date.now() + 86_400_000)) return; // no date, or one that would win for ever
  if (!mine || mine.updated < r.updated) { await saveContext(ctx); if (state.city?.meta.name === ctx.city) await pricing.attach(state.city, shared?.groups, shared?.north); }
}
// Send to Phone is built in only when VITE_SEND_TO_PHONE=1 (it needs the relay of wrangler.relay.jsonc); otherwise the
// menu item stays hidden and pairing links are ignored
const SEND_TO_PHONE = import.meta.env.VITE_SEND_TO_PHONE === '1';
// accounts (worker/account.ts) are built in only when VITE_ACCOUNTS=1; otherwise the menu item stays hidden
const ACCOUNTS = import.meta.env.VITE_ACCOUNTS === '1';
/** the address of a shared city */
const LINK = /^\/c\/([A-Za-z0-9_-]{10})$/;
/** the address the site had before. Accounts work at the new one only, and shared cities are sent on to it (worker/index.ts) */
const HOME = 'https://skylinemap.app', OLD_ADDRESS = location.hostname === 'skyline.codz.me';
/** The server sends /c/* and /gallery with rules that keep a stranger's upload from running scripts, and without analytics
 *  (worker/city.ts, consent.ts). Only a page that came with them opens one shared city after another in place. */
const GUARDED = ACCOUNTS && /^\/(c\/|gallery$)/.test(location.pathname);
const atGallery = () => GUARDED && location.pathname === '/gallery';
type SharedCity = import('./share-ui').SharedCity;
const shareUi = () => (ACCOUNTS ? import('./share-ui') : Promise.reject(new Error('Sharing is not built in')));
/** cities being packed for a link, waiting for the worker */
const packed = new Map<number, (b: ArrayBuffer | null) => void>();
let packId = 0;
// a Send to Phone pairing link (#phone=…), read before the map takes over the URL hash for its position
const pairingHash = SEND_TO_PHONE && location.hash.startsWith('#phone=') ? location.hash : '';
if (pairingHash) history.replaceState(null, '', location.pathname + location.search);

initLang();
applyStatic();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
// the repo's GitHub stars, baked in by the deploy (vite.config.ts); shown beside the landing page's GitHub icon only once
// there are enough of them to mean something
declare const __GH_STARS__: number;
if (__GH_STARS__ >= 50) {
  const n = $('startGithub').querySelector<HTMLElement>('.start-gh-n')!;
  n.textContent = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(__GH_STARS__).toLowerCase();
  n.hidden = false;
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// ------------------------------------------------------------------ state
type Mode = 'map' | 'terrain' | 'satellite' | 'night';
const saved = (() => { try { return JSON.parse(localStorage.getItem('atlas:opts') ?? '{}'); } catch { return {}; } })();
const state = {
  mode: (saved.mode ?? 'map') as Mode,
  opts: { transit: true, bus: false, cycling: false, grid: false, labels: true, contours: false, neutralRoads: false, ...saved.opts, buildings3d: true } as Omit<StyleOptions, 'theme' | 'terrain'>,
  terrain3d: false,
  city: null as BuiltCity | null,
  selectedTransitLines: [] as number[],
  contoursLoaded: false,
  currentFile: '' as string,
  /** this map's entry in recent cities (recent.ts), or null when it isn't remembered (the sample city) */
  recentId: null as string | null,
};
/** traffic display mode (Layers menu), kept per browser: the game's value per road unless the viewer picks directions */
const TRAFFIC_MODE = 'atlas:trafficMode';
/** traffic colours (Layers menu, simulation panel), kept per browser: the gradient unless the viewer picks the simple view */
const TRAFFIC_STYLE = 'atlas:trafficStyle';
let trafficStyle: TrafficStyle = (() => { try { return localStorage.getItem(TRAFFIC_STYLE) === 'simple' ? 'simple' : 'gradient'; } catch { return 'gradient'; } })();
let trafficMode: TrafficMode = (() => { try { return localStorage.getItem(TRAFFIC_MODE) === 'directional' ? 'directional' : 'combined'; } catch { return 'combined'; } })();
/** the city's own buildings and trees on the tilted map, while they are shown */
let standing: Standing | null = null;
const persist = () => { try { localStorage.setItem('atlas:opts', JSON.stringify({ mode: state.mode === 'satellite' ? 'map' : state.mode, opts: state.opts })); } catch { /* private mode */ } };
const styleOpts = (): StyleOptions => ({ ...state.opts, selectedTransitLines: state.selectedTransitLines, ...(hasLanes() ? {} : { bikeFromSave: true }), theme: state.mode === 'night' ? 'dark' : 'light', satellite: state.mode === 'satellite', terrain: state.mode === 'terrain', contours: state.opts.contours || state.mode === 'terrain' });

// ------------------------------------------------------------------ map
const initialHash = location.hash; // a shared link's position wins over fit-to-city
maplibregl.setWorkerUrl(mlWorkerUrl);
registerDemProtocol();
const fontBase = new URL(import.meta.env.BASE_URL, location.href).href;
let currentStyle = buildStyle(styleOpts(), fontBase);
const map = new maplibregl.Map({
  container: 'map',
  style: currentStyle,
  center: [0, 0], zoom: 11, minZoom: 9.5, maxZoom: 21, maxPitch: 75,
  hash: true, attributionControl: false,
  canvasContextAttributes: { antialias: true },
  fadeDuration: 200,
});
// route shields are drawn the first time the map asks for one ("shield:<style>:<ref>", see shields.ts)
const shields = (map: maplibregl.Map) => map.setMissingStyleImageResolver((id) => {
  const s = parseImageId(id);
  if (!s || map.hasImage(id)) return;
  const img = drawShield(s, 2);
  if (img) map.addImage(id, img, { pixelRatio: 2 });
});
shields(map);
(window as any).__map = map;
const styleReady = new Promise<void>((res) => (map.loaded() ? res() : map.once('load', () => res())));
const scaleBar = new maplibregl.ScaleControl({ maxWidth: 110, unit: imperial() ? 'imperial' : 'metric' });
map.addControl(scaleBar, 'bottom-right');
// i18n-keys
void ['Road class']; // panel row label for .vellummap roads (row() translates it)
void ["Rendered from a Vellum Bridge export. Map data © the city's mayor. Fonts: Pretendard (OFL).", "Rendered from a CSLModernMap export. Map data © the city's mayor. Fonts: Pretendard (OFL).", "Rendered from a Cities: Skylines II save. Map data © the city's mayor. Fonts: Pretendard (OFL).", "Rendered from a Cities: Skylines save. Map data © the city's mayor. Fonts: Pretendard (OFL)."];
// end i18n-keys
/** the map corner credits the mod that exported the open map (CSLMapView before one is open) */
let attribution: maplibregl.AttributionControl | null = null;
const REPORT = '#report';
/** `by`: who shared the open city. Reporting it is offered here too, where maps have their "report a problem" */
function creditExporter(exporter: 'CSLMapView' | 'Vellum Bridge' | 'CSLModernMap' | 'save' | null, by?: string) {
  if (attribution) map.removeControl(attribution);
  attribution = new maplibregl.AttributionControl({ compact: true, customAttribution: `${exporter === 'save' ? 'Cities: Skylines' : exporter ? `Cities: Skylines · ${exporter}` : 'Cities: Skylines II'}${by ? ` · ${esc(t('Shared by {name}', { name: by }))} · <a href="${REPORT}">${esc(t('Report this city'))}</a>` : ''}` });
  map.addControl(attribution, 'bottom-right');
  const about = document.querySelector<HTMLElement>('#about [data-i18n]')!;
  about.dataset.i18n = about.dataset.i18nSrc = !exporter ? "Rendered from a Cities: Skylines II save. Map data © the city's mayor. Fonts: Pretendard (OFL)." : exporter === 'save' ? "Rendered from a Cities: Skylines save. Map data © the city's mayor. Fonts: Pretendard (OFL)." : exporter === 'CSLMapView' ? "Rendered from CSLMapView exports. Map data © the city's mayor. Fonts: Pretendard (OFL)."
    : exporter === 'CSLModernMap' ? "Rendered from a CSLModernMap export. Map data © the city's mayor. Fonts: Pretendard (OFL)." : "Rendered from a Vellum Bridge export. Map data © the city's mayor. Fonts: Pretendard (OFL).";
  about.textContent = t(about.dataset.i18n);
}
creditExporter('CSLMapView');
const credit = (city: BuiltCity) => creditExporter(city.meta.source?.format === 'cs2' ? null : city.meta.source?.format === 'save' ? 'save' : city.meta.source?.format === 'cmm' ? 'CSLModernMap' : city.meta.source ? 'Vellum Bridge' : 'CSLMapView', shared?.city.by);
map.touchZoomRotate.enableRotation();
// Shift+drag turns and tilts, as in Cities: Skylines II and Google Earth; Alt (Option)+drag zooms to a box.
// MapLibre has Ctrl and Shift for these and no setting for the keys, so it is shown the keys it knows.
map.getContainer().addEventListener('mousedown', (e) => {
  if (e.button === 0 && !e.ctrlKey && (e.shiftKey || e.altKey)) Object.defineProperties(e, { ctrlKey: { value: e.shiftKey }, shiftKey: { value: !e.shiftKey } });
}, true);
document.documentElement.dataset.theme = state.mode === 'night' ? 'dark' : 'light';

/** Apply option changes as targeted property updates (setStyle would deep-clone all data). */
function applyStyle() {
  // the style may still be loading (first seconds, or a background tab): apply once it's ready
  if (!(map as any).style?._loaded) { document.documentElement.dataset.theme = state.mode === 'night' ? 'dark' : 'light'; syncUi(); persist(); map.once('idle', () => applyStyle()); return; }
  timelapse.pause();
  const next = buildStyle(styleOpts(), fontBase);
  const prevLayers = new Map((currentStyle.layers as LayerSpecification[]).map((l) => [l.id, l]));
  for (const l of next.layers as any[]) {
    const p = prevLayers.get(l.id) as any;
    if (!p || !map.getLayer(l.id)) continue;
    for (const [kind, set] of [['paint', map.setPaintProperty.bind(map) as any], ['layout', map.setLayoutProperty.bind(map) as any]] as [string, (...a: any[]) => void][]) {
      const a = p[kind] ?? {}, b = l[kind] ?? {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) set(l.id, k, b[k] ?? (k === 'visibility' ? 'visible' : undefined));
      }
    }
    if (JSON.stringify(p.filter) !== JSON.stringify(l.filter)) map.setFilter(l.id, l.filter ?? null);
  }
  if (JSON.stringify(currentStyle.sky) !== JSON.stringify(next.sky)) map.setSky(next.sky!);
  if (JSON.stringify(currentStyle.light) !== JSON.stringify(next.light)) map.setLight(next.light!);
  currentStyle = next;
  extruded = null; updateExtrusion();
  drawGlow();
  reach.refresh();
  timelapse.refresh();
  realMap.refresh();
  closure.refresh();
  sim.refresh();
  lift();
  document.documentElement.dataset.theme = state.mode === 'night' ? 'dark' : 'light';
  if ((state.opts.contours || state.mode === 'terrain') && state.city && !state.contoursLoaded) requestContours();
  syncUi();
  persist();
}

// ------------------------------------------------------------------ worker / loading
const newWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const worker = newWorker();
let loadT0 = 0;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') { $('loadingStep').textContent = t(m.step) + '…'; $('loadingBar').style.width = m.pct + '%'; }
  else if (m.type === 'error') {
    away = false;
    const lost = !!arriving; parsing = false; pending = null; arriving = null; for (const no of packed.values()) no(null); packed.clear(); $('loading').hidden = true;
    const more = !!(after || waiting);
    if (!after) document.body.classList.remove('g-opening');
    if (atGallery() && !more) { beside(); return; } // its reader went back to the gallery meanwhile
    toast(t('Could not open map: {err}', { err: m.key ? t(m.key, m.params) : m.message }), m.params?.cs2 ? { label: t('Tell us'), href: cs2Issue(m.params.cs2) } : m.params?.save && { label: t('Tell us'), href: saveIssue(m.params.save) });
    if (more) goOn(); else if (lost || shared) stay(); else if (state.city) beside(); else startPage();
  }
  else if (m.type === 'city') { const c = m.city as BuiltCity; setMapExtent(c.dem.half); parsing = false; if (pending && m.kept) { pending.fresh = pending.blob === pending.save?.blob; pending.blob = new Blob([m.kept]); pending.better = looked; } showCity(c); addOutlines(); goOn(); }
  else if (m.type === 'route') { if (!schem.onRoute(m)) dir.onResult(m); }
  else if (m.type === 'schematic') schem.onMessage(m);
  else if (m.type === 'reach') reach.onResult(m);
  else if (m.type === 'closure' || m.type === 'closureReach') closure.onMessage(m);
  else if (m.type === 'sim' || m.type === 'simProgress' || m.type === 'skysave' || m.type === 'commute' || m.type === 'riders' || m.type === 'follow' || m.type === 'flow' || m.type === 'brief') { sim.onMessage(m); if (m.result?.ways) turnArrows(m.result.ways); }
  else if (m.type === 'share') { packed.get(m.id)?.(m.buffer); packed.delete(m.id); }
  else if (m.type === 'outlines') { outlined.get(m.id)?.(m.drawn); outlined.delete(m.id); }
  else if (m.type === 'scenery') street.onMessage(m);
  else if (m.type === 'contours') { (map.getSource('contours') as GeoJSONSource).setData(m.fc); state.contoursLoaded = true; }
};
/** puts an arrow back as the map had it */
let turned: (() => void)[] = [];
/** the one-way arrows the save has the other way round, or for certain; the rest are as the map had them */
function turnArrows(ways: [number, 1 | -1][]) {
  if (!state.city || !(ways.length || turned.length)) return;
  for (const back of turned) back();
  turned = [];
  const roads = state.city.sources.roads, by = new Map(ways);
  for (const { properties: p } of roads.features) { const way = by.get(p.id as number); if (way) { const { ow, owSure } = p; turned.push(() => { p.ow = ow; p.owSure = owSure; }); p.ow = way; p.owSure = 1; } }
  styleReady.then(() => (map.getSource('roads') as GeoJSONSource).setData(roads as any));
}
function requestContours() { state.contoursLoaded = true; worker.postMessage({ type: 'contours', interval: 10, major: 50 }); }

/** what is opened: a file's bytes, with what goes with them: `kept` in this browser, or a `link`'s city; `local`: its name on the development server */
interface Load { buf: ArrayBuffer; label: string; kept?: NonNullable<typeof pending>; link?: Shared; local?: string }
/** chosen while another was being read: that one is finished first, so that the page and the worker have the same one */
let waiting: Load | null = null;
/** counts what was chosen: only the last one is opened, however long the others take to arrive */
let choice = 0;
/** buildings that the map drew as plain blocks, as the player's own game files have them */
let outlining: Promise<void> = Promise.resolve();
const outlined = new Map<number, (drawn: [number, Blocks][]) => void>();
function addOutlines() {
  const city = state.city;
  // one after the other: the folder may open while the kept models are being read, and a building must not be replaced twice
  outlining = outlining.then(async () => {
    if (!city?.unshaped?.length || state.city !== city) return;
    const id = performance.now(), outlines = await outlinesOf(city.unshaped, () => state.city !== city);
    if (!outlines.length || state.city !== city) return;
    const got = new Set(outlines.map(([n]) => n)); city.unshaped = city.unshaped!.filter((n) => !got.has(n));
    const by = new Map(await new Promise<[number, Blocks][]>((done) => { outlined.set(id, done); worker.postMessage({ type: 'outlines', id, outlines }); }));
    if (state.city !== city) return;
    const { buildings } = city.sources;
    buildings.features = buildings.features.flatMap((f) => by.get(f.id!)?.map(({ h, coordinates }, up) => ({ ...f, properties: { ...f.properties, h, ...(up ? { up } : {}) }, geometry: { type: 'MultiPolygon', coordinates } })) ?? [f]);
    styleReady.then(() => { if (state.city === city) (map.getSource('buildings') as GeoJSONSource).setData(buildings as any); });
  }).catch((e) => console.warn('[atlas] building outlines failed; plain blocks stay', e));
}
onFolder(addOutlines);
function openBuffer(l: Load) {
  stopPictures(); // the city that is opened comes first
  $('loading').hidden = false; $('loadingTitle').textContent = l.label; $('loadingBar').style.width = '2%'; $('loadingStep').textContent = t('Reading file…');
  if (parsing) { waiting = l; return; }
  loadT0 = performance.now(); parsing = true;
  pending = l.kept ?? null; arriving = l.link ?? null; state.currentFile = l.local ?? '';
  // a save doesn't say what its types are: the game's folder does, if it was opened
  const found = SAVE.test(l.label) ? typeFiles() : undefined; looked = !!found;
  worker.postMessage({ type: 'load', buffer: l.buf, found, outlines: l.link?.outlines }, [l.buf]);
}
/** a map opened from a file (or a remembered one): kept in the browser once it opens */
/** `update`: the link that gets this map once it is open */
/** the types of the city that is open were looked up in the game's folder too */
let looked = false;
let pending: { blob: Blob; file: string; save?: Recent['save']; update?: string; /** read with the game's folder at hand */ better?: boolean; /** the save itself was read, not the map kept from it */ fresh?: boolean } | null = null;
/** the city of a link (/c/<id>) that is open, and the one on its way */
type Shared = { city: SharedCity } & Omit<import('./skycity').Shared, 'map'>;
let shared: Shared | null = null, arriving: Shared | null = null;
/** opening another map: a reload must not bring the sample or a link's city back */
const dropSample = () => { after = null; const u = new URL(location.href); u.searchParams.delete('sample'); if (LINK.test(u.pathname) || atGallery()) u.pathname = '/'; if (u.href !== location.href) history.replaceState(null, '', u); };
// first time a .vellummap is opened: what it carries compared with a .cslmap (unless turned off)
const VELLUM_NOTICE_OFF = 'atlas:vellumNoticeOff';
/** Ask before opening a .vellummap; resolves false when cancelled. Other files open straight away. */
async function vellumNotice(f: File): Promise<boolean> {
  try { if (localStorage.getItem(VELLUM_NOTICE_OFF) === '1') return true; } catch { /* storage blocked: ask every time */ }
  const head = await f.slice(0, 39).arrayBuffer().then((b) => new Uint8Array(b), () => null);
  if (!head) return true; // changed or gone: opening it says so
  if (/\.(cmm|cok)$/i.test(f.name) || new TextDecoder().decode(head.subarray(30)) === 'city.json') return true; // CSLModernMap's zip
  if (!/\.vellummap(\.gz)?$/i.test(f.name) && !(head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4)) return true;
  const dlg = document.createElement('dialog');
  dlg.className = 'card vellum-notice'; dlg.setAttribute('aria-labelledby', 'vnTitle');
  dlg.innerHTML = `<h2 id="vnTitle">${esc(t('Opening a .vellummap'))}</h2>
    <p>${esc(t('Vellum Bridge exports have no lane data, so Skyline Map estimates lanes, speeds and one-way streets from each road\'s type and width.'))}</p>
    <ul><li>${esc(t('Routes are approximate for now. Add the save (.crp) this map was made from to use its real lanes and one-way streets.'))}</li>
    <li>${esc(t('Lane counts, speed limits and bike lanes need that save too, and a few city discoveries are left out.'))}</li></ul>
    <p class="vn-hint">${esc(t('For the full map, open a .cslmap export of the same city.'))} <a href="/blog/cities-skylines-city-map.html" target="_blank" rel="noopener">${esc(t('How to export your city with CSLMapView'))}</a></p>
    <label class="vn-check"><input type="checkbox"> ${esc(t('Don\'t show this again'))}</label>
    <div class="vn-actions"><button type="button" class="pill" data-v="cancel">${esc(t('Cancel'))}</button><button type="button" class="pill primary" data-v="open" autofocus>${esc(t('Open map'))}</button></div>`;
  document.body.appendChild(dlg);
  return new Promise((resolve) => {
    const done = (open: boolean) => {
      try { if (dlg.querySelector<HTMLInputElement>('.vn-check input')!.checked) localStorage.setItem(VELLUM_NOTICE_OFF, '1'); } catch { /* private mode */ }
      dlg.close(); dlg.remove(); resolve(open);
    };
    dlg.addEventListener('click', (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v) done(v === 'open'); });
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); }); // Esc
    dlg.showModal();
  });
}
async function openFile(f: File, update?: string) { if (!(await vellumNotice(f))) return; await openKept({ blob: f, file: f.name, update, ...(SAVE.test(f.name) && { save: { file: f.name, blob: f } }) }); }
/** a save opened as a map is that map's city data too */
const SAVE = /\.crp$/i;
const openRecent = (r: Recent, update?: string) => openKept({ blob: r.map, file: r.file, save: r.save, update });
/** something else is opened now: whatever was on its way isn't any more */
const another = () => { fetching?.abort(); target = null; document.body.classList.remove('g-opening'); after = null; waiting = null; return ++choice; };
async function openKept(kept: NonNullable<typeof pending>) {
  const n = another();
  let buf: ArrayBuffer;
  try { buf = await kept.blob.arrayBuffer(); } catch { // the game wrote it again, or it was deleted: browsers then refuse the file that was chosen
    if (n !== choice) return;
    if (!parsing) { $('loading').hidden = true; stay(); }
    toast(t('Could not open map: {err}', { err: t('the file has changed or is gone. Choose it again.') })); return;
  }
  if (n !== choice) return;
  dropSample(); openBuffer({ buf, label: kept.file, kept });
}
async function openSample() {
  const n = another();
  $('loading').hidden = false; $('loadingTitle').textContent = t('Sample city'); $('loadingStep').textContent = t('Downloading…'); $('loadingBar').style.width = '1%';
  try {
    const r = await fetch('/samples/seorang.cslmap.gz');
    if (!r.ok) throw new Error(r.statusText);
    const buf = await r.arrayBuffer();
    if (n === choice) openBuffer({ buf, label: t('Sample city') });
  } catch (err) { if (n !== choice) return; $('loading').hidden = true; toast(t('Failed to load {file}: {err}', { file: t('Sample city'), err: (err as Error).message })); }
}
/** the city of a link: nothing of it is kept in this browser's recent cities */
let parsing = false, fetching: AbortController | null = null, target: string | null = null, after: SharedCity | string | null = null;
/** a city chosen while another was being read */
function goOn() { const l = waiting, c = after; waiting = null; after = null; if (l) openBuffer(l); else if (c) void openShared(c, true); }
/** its reader went elsewhere. One that is being read already still becomes the open map, behind the gallery */
let away = false;
function giveUp() { if (!target) return; away = parsing; fetching?.abort(); target = null; after = null; document.body.classList.remove('g-opening'); $('loading').hidden = true; if (!parsing) beside(); }
/** the panel is that of the city on the map again, not of the one that was on its way */
function beside() { if (shared) { const { city } = shared; void galleryUi().then((g) => { if (shared?.city === city && !target) g.opened(city); }); } else closeCity(); }
/** a shared city couldn't be opened: the one before stays */
function stay() {
  target = null; document.body.classList.remove('g-opening');
  beside();
  if (shared) history.replaceState(null, '', `/c/${shared.city.id}`);
  else { dropSample(); if (!state.city) startPage(); }
}
async function openShared(c: SharedCity | string, waited = false) {
  const id = typeof c === 'string' ? c : c.id;
  const n = another();
  target = id;
  // one that waited has its panel already, or its reader went on to the list
  if (typeof c !== 'string' && !waited) { document.body.classList.add('g-opening'); void galleryUi().then((g) => { if (target === id) g.about(c, true, 'peek'); }); }
  $('welcome').hidden = true; $('loading').hidden = false; $('loadingTitle').textContent = t('Shared city');
  if (parsing) { after = c; return; }
  const { signal } = fetching = new AbortController();
  $('loadingStep').textContent = t('Downloading…'); $('loadingBar').style.width = '1%';
  try {
    const { map: file, ...link } = await shareUi().then((m) => m.fetchShared(id, signal));
    if (n !== choice || signal.aborted || LINK.exec(location.pathname)?.[1] !== id) return; // another map was opened meanwhile
    openBuffer({ buf: file.buffer as ArrayBuffer, label: link.city.name, link });
  } catch (err) { if (n !== choice || signal.aborted || LINK.exec(location.pathname)?.[1] !== id) return; $('loading').hidden = true; stay(); toast(t('Could not open map: {err}', { err: (err as Error).message })); }
}
async function openLocal(file: string) {
  const n = another();
  $('loading').hidden = false; $('loadingTitle').textContent = file; $('loadingStep').textContent = t('Downloading…'); $('loadingBar').style.width = '1%';
  try {
    const r = await fetch('/api/maps/' + encodeURIComponent(file));
    if (!r.ok) throw new Error(r.statusText);
    const buf = await r.arrayBuffer();
    if (n !== choice) return;
    const u = new URL(location.href); u.searchParams.set('map', file); history.replaceState(null, '', u);
    openBuffer({ buf, label: file, local: file });
  } catch (err) { if (n !== choice) return; $('loading').hidden = true; toast(t('Failed to load {file}: {err}', { file, err: (err as Error).message })); }
}

function showCity(city: BuiltCity) {
  shared = arriving; arriving = null; if (!after) { target = null; document.body.classList.remove('g-opening'); }
  if (shared) city.meta.name = shared.city.name; // it may have been renamed since
  if (nav.isActive()) nav.stop();
  street.close();
  if (reach.isActive()) reach.close();
  if (measure.isActive()) measure.close();
  dir.reset();
  timelapse.reset(); realMap.close();
  void setReal(false); satellite.reset(); leaveSatellite(); // it needs the save of this one
  satellite.give(shared?.above ? { hour: shared.above.hour, tiles: shared.above.tiles.map((b) => new Blob([b as BlobPart], { type: 'image/webp' })) } : null);
  discoveries.set(city.discoveries ?? null);
  closure.reset();
  sim.reset();
  $('discoverBtn').hidden = !discoveries.count();
  state.selectedTransitLines = [];
  state.city = city; pricing.leave(shared?.north); northern.close(); followNorth(true); groups.close();
  state.contoursLoaded = false;
  setDem(city.dem);
  const apply = () => {
    for (const k of SOURCE_KEYS) (map.getSource(k) as GeoJSONSource).setData(city.sources[k] as any);
    (map.getSource('contours') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [] });
    (map.getSource('selection') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [] });
    // reload DEM tiles for the new heightmap
    const dem = map.getSource('dem') as any;
    if (dem?._options) dem._options.bounds = city.meta.bounds.flat(); // tiles beyond the map aren't asked for
    dem?.setTiles?.(['csldem://{z}/{x}/{y}?v=' + Date.now()]);
    const colors = [...new Set(city.sources.places.features.filter((f) => f.properties.kind === 'station').map((f) => String(f.properties.color)))];
    addIcons(map, colors);
    extruded = null; updateExtrusion();
    if ((state.opts.contours || state.mode === 'terrain')) requestContours();
  };
  styleReady.then(apply);

  const hashOk = /^#\d/.test(initialHash) && !document.body.dataset.loadedOnce;
  fitCity(!!shared, hashOk ? null : document.body.dataset.loadedOnce ? 800 : 0);
  document.body.dataset.loadedOnce = '1';

  $('welcome').hidden = !atGallery() && !away; away = false;
  // (not when another one is to be opened next: the address is that one's already)
  if (shared && !after && !waiting && $('welcome').hidden && LINK.exec(location.pathname)?.[1] !== shared.city.id) history.replaceState(null, '', `/c/${shared.city.id}`);
  $('startBack').hidden = false; $('loading').hidden = true;
  for (const id of ['topbar', 'layerSwitch', 'controls', 'dirFab']) $(id).hidden = false;
  cityTexts(city);
  credit(city);
  syncUi(); applyStyle(); // bike lanes from the file or from a save (bikeFromSave)
  for (const id of ['dirFab', 'dirBtn', 'reachBtn', 'closureMenu']) { $(id).classList.toggle('off', !canRoute()); $(id).setAttribute('aria-disabled', String(!canRoute())); }
  if (!hasLanes()) toast(canRoute() ? t('Directions on this map are approximate') : t('Directions are off for this map'));
  if (city.now) sim.give(city.now, city.arrivals, city.areas);
  renderDrawer(city);
  void pricing.attach(city, shared?.groups, shared?.north);
  if (schem.isOpen()) schem.close(); // it shows the city that was open
  schem.reset();
  shareLabel();
  setPins([]); setPhotoPins([]);
  if (shared) { const c = shared.city; void galleryUi().then((g) => { if (shared?.city === c && !target && !parsing) g.opened(c); }); } else closeCity();
  if (!shared || !$('panel').hidden) closePanel();
  state.recentId = null;
  let kept: ReturnType<typeof rememberMap> | undefined, update: string | undefined;
  const fresh = !!pending?.fresh;
  if (pending) {
    const p = pending; pending = null; update = p.update;
    const format: MapFormat = city.meta.source?.format ?? 'cslmap';
    state.recentId = recentId(format, city.meta.name);
    const stored = rememberMap(format, city.meta.name, p.file, city.meta.generated, p.blob, p.better);
    // drawn whole, before anything is moved: that is its picture on the start page
    const id = state.recentId;
    // (idle before the city's data is in would be an empty map)
    void styleReady.then(() => map.once('idle', () => { if (state.recentId === id) void picture(600, 315).then((b) => { if (b && state.recentId === id) void rememberPicture(id, b); }); }));
    if (p.save) void sim.load(new File([p.save.blob], p.save.file)); else kept = stored;
  }
  if (shared?.save) void sim.load(new File([shared.save as BlobPart], 'shared.skysave'));
  finding = findSave(kept);
  // said once, when the save is opened as a file, and after the word that its city data is in
  if (fresh && city.meta.source?.unnamed) { const u = city.meta.source.unnamed; void finding.then(() => sim.settled()).then(() => { if (state.city === city) toast(numbered(u), { label: t('How to export'), href: `/blog/cities-skylines-city-map${{ ko: '-ko', ru: '-ru' }[getLang() as string] ?? ''}` }); }); }
  if (!shared && city.meta.source?.unread) toast(notRead(), { label: t('Tell us'), href: cs2Issue(`Not read: ${city.meta.source.unread.join(', ')}`) });
  if (update) shareOpen({ id: update, go: true });
  console.info(`[atlas] ${city.meta.name} ready in ${Math.round(performance.now() - loadT0)} ms`, city.meta.stats);
}

function cityTexts(city: BuiltCity) {
  ($('search') as HTMLInputElement).placeholder = t('Search {city}', { city: city.meta.name });
  if (!atGallery()) document.title = `${city.meta.name} · Skyline Map`;
}

// ------------------------------------------------------------------ welcome screen
/** the exports on this computer, newest first, by city: cards among one's own cities. Those in the folder that is open, and the ones kept from it */
interface Export { file: string; mtime: number; open: (update?: string) => void; get?: () => Promise<ArrayBuffer> }
interface Found { name: string; maps: Export[]; kept: boolean; picture?: Blob; /** a save made after the newest export */ newer?: Export }
/** the saves in the folder, by city */
let savedCities = new Map<string, Export[]>();
let folder: Export[] = [], found: Found[] = [], shown: Export[] = [], arrived = false, byApp = false, mapless = false;
const cityOf = (file: string) => file.normalize('NFC').replace(/\.(cslmap(\.gz)?|vellummap|cmm(\.gz)?|cok|crp)$/i, '').replace(/-\d{8}-\d{6}$/, '');
const formatOf = (file: string): MapFormat => (/\.vellummap$/i.test(file) ? 'vellummap' : /\.cmm(\.gz)?$/i.test(file) ? 'cmm' : /\.cok$/i.test(file) ? 'cs2' : SAVE.test(file) ? 'save' : 'cslmap');
function findCities(kept: FromFolder[]): Found[] {
  const cities = new Map<string, Found>(), add = (name: string, m: Export) => { const c = cities.get(name) ?? { name, maps: [], kept: false }; cities.set(name, c); c.maps.push(m); return c; };
  for (const m of folder) add(cityOf(m.file), m);
  for (const k of kept) {
    const c = cities.get(k.name);
    const at = c?.maps.some((m) => m.file === k.file) ? c : add(k.name, { file: k.file, mtime: k.mtime, open: (update) => void openFile(new File([k.map], k.file), update) });
    at.kept = true; at.picture = k.picture;
  }
  for (const c of cities.values()) c.maps.sort((a, b) => b.mtime - a.mtime);
  // a city that was never exported opens from its save. (The mods export while the game saves: those of one moment are at most minutes apart)
  for (const [name, maps] of savedCities) { const c = cities.get(name); if (!c) cities.set(name, { name, maps, kept: false }); else if (maps[0].mtime > c.maps[0].mtime + 6e5) c.newer = maps[0]; }
  return [...cities.values()].sort((a, b) => b.maps[0].mtime - a.maps[0].mtime);
}
/** every export of one city, to open an older one */
function showHistory({ name, maps }: Found) {
  shown = maps;
  $('historyTitle').textContent = name;
  $('historyList').innerHTML = maps.map((m, i) => `<li><button type="button" data-export="${i}"><b>${esc(fmtDate(m.mtime))}</b><span>${esc(m.file)}</span></button></li>`).join('');
  $<HTMLDialogElement>('history').showModal(); $('historyList').scrollTop = 0;
}
$('history').onclick = (e) => {
  const el = e.target as HTMLElement, i = el.closest<HTMLElement>('[data-export]')?.dataset.export;
  if (i !== undefined || el === $('history') || el.closest('#historyClose')) $<HTMLDialogElement>('history').close();
  if (i !== undefined) shown[+i].open();
};
let saves: File[] = [], finding: Promise<void> = Promise.resolve();
/** loads the save the open map was exported with, when none is loaded: the one kept with the same export, else the one in the folder that was dropped */
async function findSave(kept?: ReturnType<typeof rememberMap>) {
  const city = state.city, save = await kept;
  await sim.settled();
  const f = save ? new File([save.blob], save.file) : city && sim.saveDate() === null && await saveOf(saves, city.meta.name, exportTime(city.meta.generated));
  // another map, or a save chosen by hand while this one was looked for, comes first
  if (f && city === state.city && !sim.busy() && sim.saveDate() === null) void sim.load(f);
}
/** the saves of the folder: the city data of the open map, and cities to open */
async function showSaves(l: File[], quiet: boolean) {
  saves = l; if (state.city) finding = findSave();
  const by = new Map<string, Export[]>();
  await Promise.all(l.map(async (f) => {
    const name = (await saveCity(f).catch(() => undefined))?.normalize('NFC'); // an asset, or cut off
    if (name) by.set(name, [...by.get(name) ?? [], { file: f.name, mtime: f.lastModified, open: (update) => void openFile(f, update) }]);
  }));
  if (l !== saves) return; // another folder was dropped meanwhile
  for (const maps of by.values()) maps.sort((a, b) => b.mtime - a.mtime);
  savedCities = by; arrived ||= !quiet && !$('welcome').hidden; void renderMine();
}
/** the maps of the folder that was dropped or chosen on the start screen. The newest of each city is kept in this browser */
async function showSteamMaps(maps: File[], quiet = false) {
  folder = maps.map((f) => ({ file: f.name, mtime: f.lastModified, open: (update?: string) => void openFile(f, update), get: () => f.arrayBuffer() }));
  byApp = quiet; arrived = !quiet; await renderMine();
  const newest = findCities([]).flatMap((c) => { const map = maps.find((f) => f.name === c.maps[0].file); return map ? [{ name: c.name, map }] : []; });
  if (await keepFolder(newest) && !$('welcome').hidden) void renderMine(); // now they can be removed, too
}
let autoOpened = false;
async function loadLocalList() {
  try {
    const r = await fetch('/api/maps');
    if (!r.ok) return;
    const { maps } = (await r.json()) as { maps: { file: string; mtime: number }[] };
    if (!maps.length) return;
    folder = maps.map((m) => ({ ...m, open: () => void openLocal(m.file), get: async () => { const r = await fetch('/api/maps/' + encodeURIComponent(m.file)); if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); } })); void renderMine();
    const want = new URL(location.href).searchParams.get('map');
    if (want && !autoOpened && maps.some((m) => m.file === want)) { autoOpened = true; openLocal(want); }
  } catch { /* static hosting: no local listing */ }
}

const forgetModels = () => { void setReal(false); satellite.reset(); leaveSatellite(); return forgetKept(); };
const fmtDate = (ms: number) => new Date(ms).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
let sharedByMe: SharedCity[] = [], linksMade: Record<string, string> = {}, drawn = 0, pictures: string[] = [];
/** the cities kept in this browser, and those the reader shared. One that is both is one card, and opens from this browser */
async function renderMine() {
  if (!me?.signedIn || !me.name) { sharedByMe = []; shareLabel(); } // signed out
  if (me && ACCOUNTS && !atGallery()) { const { signedIn } = me; void galleryUi().then((g) => g.loved(signedIn)); }
  const turn = ++drawn, [list, models, kept] = await Promise.all([listRecent(), keptSize(), listFolder()]);
  if (turn !== drawn) return;
  found = findCities(kept); drawMine(list, models);
  // whoever has cities knows what this is
  if (list.length || found.length) hideIntro();
  if (!me?.signedIn || !me.name) return;
  try {
    const m = await shareUi(), { cities } = await m.ask<{ cities: SharedCity[] }>('mine'), before = sharedByMe.length;
    if (turn !== drawn) return;
    sharedByMe = cities; linksMade = m.links(); shareLabel(); if (before || cities.length) drawMine(list, models);
  } catch { /* offline: what is in this browser is there */ }
}
const linkOnly = (c: SharedCity) => !c.listed && !c.declined && !c.doubted;
/** the shared city that was made from a map of this name: the same rule as in the dialog that shares one */
const sharedOf = (name: string) => sharedByMe.find((c) => c.id === linksMade[name]) ?? sharedByMe.find((c) => c.name === name);
function drawMine(list: Recent[], models: number) {
  for (const url of pictures) URL.revokeObjectURL(url);
  pictures = [];
  const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  /** the format when it is not a .cslmap: a .cslmap of the same city is a separate entry */
  const label = (r: Recent) => (r.format === 'cslmap' ? r.name : `${r.name} (${extOf(r.format)})`), extOf = (f: MapFormat) => (f === 'save' ? '.crp' : `.${f}`), fromSave = t('Opens from the save (experimental)');
  const local = (b: Blob) => { const url = URL.createObjectURL(b); pictures.push(url); return url; };
  /** `take`: what its picture can be taken of (takePictures) */
  const tile = (name: string, open: string, end: string, src: string | null, about: string[], more: string, take = '') => `<li data-name="${esc(name.normalize('NFC').toLowerCase())}">${open}<span class="shared-shot"${src || !take ? '' : ` ${take}`}>${src ? `<img src="${esc(src)}" alt="" decoding="async">` : letter(name)}</span><b>${esc(name)}</b>${end}<div><p>${about.filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</p>${more}</div></li>`;
  const theirs = (c: SharedCity) => (c.picture ? `/city/picture/${c.rev}` : null), manageBtn = (c: SharedCity) => `<button type="button" class="recent-models" data-manage="${esc(c.id)}" aria-label="${esc(`${t('Manage')}: ${c.name}`)}">${esc(t('Manage'))}</button>`;
  const forgetBtn = (name: string, r?: Recent, f?: Found) => `<button type="button" class="forget" data-forget="${esc(r?.id ?? '')}"${f ? ` data-from="${esc(f.name)}"` : ''} title="${esc(t('Forget'))}" aria-label="${esc(t('Forget {city}', { city: name }))}">${X}</button>`;
  /** a map that was exported after its city was shared last */
  const updateBtn = (c: SharedCity, at: number, from: string) => (at > c.updated ? `<button type="button" class="pill primary up" data-update="${esc(c.id)}" ${from} aria-label="${esc(`${t('Update')}: ${c.name}`)}">${esc(t('Update'))}</button>` : '');
  const sharedAs = (c: SharedCity, at: number) => (at > c.updated ? t('Newer than what you shared') : linkOnly(c) ? t('Shared, link only') : t('Shared by you'));
  // (the app has the folder open all the time: what is in it can't be removed from here)
  // a city that was opened here and is in the folder too is one card, and opens the newest export (a minute: the file is written after the time in it)
  const inFolder = found.map((f, i) => {
    const r = list.find((r) => r.name.normalize('NFC') === f.name && r.format === formatOf(f.maps[0].file)), at = r ? exportTime(r.generated) : 0, newer = at > f.maps[0].mtime + 6e4, c = sharedOf(r?.name ?? f.name), n = f.maps.length, last = newer ? at : f.maps[0].mtime, from = newer ? `data-recent="${esc(r!.id)}"` : `data-found="${i}"`, pic = newer ? r!.picture ?? f.picture : f.picture ?? r?.picture;
    return { r, c, when: Math.max(f.maps[0].mtime, r?.opened ?? 0, c?.updated ?? 0), html: tile(f.name, `<button type="button" class="tile" ${from}>`, '</button>', pic ? local(pic) : c ? theirs(c) : null,
      [t('Latest {date}', { date: fmtDate(last) }), formatOf(f.maps[0].file) === 'save' ? fromSave : '', c ? sharedAs(c, last) : ''],
      (c ? updateBtn(c, last, from) : '') + (f.newer ? `<button type="button" class="recent-models" data-newer="${i}" title="${esc(fmtDate(f.newer.mtime))}" aria-label="${esc(`${t('Open the newer save')}: ${f.name}`)}">${esc(t('Open the newer save'))}</button>` : '') + (n > 1 ? `<button type="button" class="recent-models" data-history="${i}" aria-label="${esc(`${t('History')}: ${f.name}`)}">${esc(tn(n, '{n} save', '{n} saves'))}</button>` : '') + (c ? manageBtn(c) : '') + ((r || f.kept) && !(byApp && f.maps.some((m) => m.get)) ? forgetBtn(f.name, r, f) : ''), f.kept ? `data-shoot-folder="${esc(f.name)}"` : r ? `data-shoot="${esc(r.id)}"` : '') };
  });
  const kept = list.filter((r) => !inFolder.some((f) => f.r === r)).map((r) => {
    const c = sharedOf(r.name), at = exportTime(r.generated);
    return { c, when: Math.max(r.opened, c?.updated ?? 0), html: tile(r.name, `<button type="button" class="tile" data-recent="${esc(r.id)}">`, '</button>', r.picture ? local(r.picture) : c ? theirs(c) : null,
      [t('Opened {date}', { date: fmtDate(r.opened) }), r.format === 'save' ? fromSave : r.save ? t('with save') : '', r.format === 'cslmap' || r.format === 'save' ? '' : `.${r.format}`, c ? sharedAs(c, at) : t('Only in this browser')],
      (c ? updateBtn(c, at, `data-recent="${esc(r.id)}"`) + manageBtn(c) : '') + forgetBtn(label(r), r), `data-shoot="${esc(r.id)}"`) };
  });
  const others = sharedByMe.filter((c) => ![...inFolder, ...kept].some((k) => k.c === c)).map((c) => ({ when: c.updated, html: tile(c.name, `<a class="tile" href="/c/${esc(c.id)}">`, '</a>', theirs(c), [sharedAs(c, 0)], manageBtn(c)) }));
  const tiles = () => [...$('mineList').querySelectorAll<HTMLElement>('.tile')], at = tiles().indexOf(document.activeElement as HTMLElement);
  $('mineList').innerHTML = [...inFolder, ...kept, ...others].sort((a, b) => b.when - a.when).map((k) => k.html).join('')
    + `<li class="tile-add"><button type="button" class="tile" data-open="${detectOS() ? 'steam' : 'file'}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><b>${esc(t('Open a city'))}</b><small>${esc(t('or drop a file here'))}</small></button></li>`;
  $('noMaps').hidden = !mapless || !!(inFolder.length + kept.length + others.length);
  $('modelsNote').hidden = !models;
  $('modelsNote').innerHTML = models ? `${esc(t('Models from your game, for street view and satellite: {size}.', { size: models < 1e9 ? `${Math.ceil(models / 1e6)} MB` : `${fmtFixed(models / 1e9, 1)} GB` }))} <button type="button" class="recent-models" data-models>${esc(t('Remove'))}</button>` : '';
  findMine();
  if (arrived) $('mine').scrollIntoView();
  if (arrived || at >= 0) tiles()[arrived ? 0 : at]?.focus({ preventScroll: true });
  arrived = false;
}
let shooting: AbortController | null = null;
/** the cities whose picture could not be taken: not again until the page is loaded anew */
const noPicture = new Set<string>();
/** pictures of the cities that show a letter, one after another from the top, for as long as the start page is shown */
async function takePictures() {
  if (shooting) return;
  const stop = shooting = new AbortController(), skip = new Set(noPicture);
  const wanted = (all = false) => [...$('mineList').querySelectorAll<HTMLElement>('[data-shoot], [data-shoot-folder]')].filter((x) => all || !x.closest('[hidden]'));
  const keyOf = (el: HTMLElement) => JSON.stringify([el.dataset.shoot, el.dataset.shootFolder]);
  try {
    for (let el; !stop.signal.aborted && !$('welcome').hidden && !atGallery() && (el = wanted().find((x) => !skip.has(keyOf(x))));) {
      const key = keyOf(el), { shoot: id, shootFolder: name } = el.dataset;
      const r = id ? (await listRecent()).find((x) => x.id === id) : undefined, f = name ? (await listFolder()).find((x) => x.name === name) : undefined, of = f ?? r;
      skip.add(key);
      if (!of) continue;
      const { shoot } = await import('./shot');
      const got = await shoot(of.map, newWorker, buildStyle({ ...styleOpts(), satellite: false, selectedTransitLines: [] }, fontBase), shields, (m, c) => picture(600, 315, m, c.meta.bounds), stop.signal)
        .catch((err) => { if (!stop.signal.aborted) { noPicture.add(key); console.warn('[atlas] no picture', err); } return null; });
      if (stop.signal.aborted || !got) continue;
      if (f) await pictureFolder(f, got); else await rememberPicture(r!.id, got);
      // the list may have been drawn again meanwhile
      const now = wanted(true).find((x) => keyOf(x) === key);
      if (now) { const url = URL.createObjectURL(got); pictures.push(url); now.innerHTML = `<img src="${url}" alt="" decoding="async">`; delete now.dataset.shoot; delete now.dataset.shootFolder; }
    }
  } finally { if (shooting === stop) shooting = null; }
}
/** the start page is left: the picture that is being taken is given up */
function stopPictures() { shooting?.abort(); shooting = null; }
$('mine').onclick = async (e) => {
  const el = e.target as HTMLElement, of = (what: string) => el.closest<HTMLElement>(`[data-${what}]`)?.dataset[what];
  const gone = of('forget'), open = of('recent'), own = of('manage'), here = of('found'), older = of('history'), update = of('update'), newer = of('newer');
  if (gone !== undefined) { const from = of('from'); if (gone) await forget(gone); if (from !== undefined) await forgetFolder(from); if (!(await listRecent()).length && !(await listFolder()).length) await forgetModels(); void renderMine(); }
  else if (el.closest('[data-models]')) { await forgetModels(); void renderMine(); }
  else if (here !== undefined) found[+here].maps[0].open(update);
  else if (newer !== undefined) found[+newer].newer!.open();
  else if (older !== undefined) showHistory(found[+older]);
  else if (own) manage(sharedByMe.find((c) => c.id === own)!);
  else if (open !== undefined) { const r = (await listRecent()).find((x) => x.id === open); if (r) void openRecent(r, update); }
  // a city that is only shared opens like one of the gallery's
  else { const a = el.closest('a'), c = a && sharedByMe.find((x) => a.getAttribute('href') === `/c/${x.id}`); if (c && GUARDED && plain(e)) { e.preventDefault(); history.pushState(null, '', `/c/${c.id}`); void openShared(c); } }
};
/** what is typed at the top narrows one's own cities right away; the gallery follows (gallery.ts) */
const findField = $('startFind').querySelector('input')!;
/** all of one's own cities are shown, not only the last ones: the gallery below them would be far away */
let allMine = false;
function findMine() {
  const q = findField.value.trim().normalize('NFC').toLowerCase(), list = $('mineList'), cities = list.childElementCount - 1;
  // two rows, with the card that opens a city; on a phone, where a row is one card, three
  const few = Math.max(3, (getComputedStyle(list).gridTemplateColumns.match(/[\d.]+px/g)?.length ?? 3) * 2 - 1), more = $('mineAll');
  $('welcome').classList.toggle('finding', !!q);
  let n = 0, i = 0;
  for (const li of list.children as HTMLCollectionOf<HTMLElement>) { li.hidden = q ? !li.dataset.name?.includes(q) : !allMine && i++ >= few && li !== list.lastElementChild; if (!li.hidden) n++; }
  more.hidden = !!q || cities <= few; more.setAttribute('aria-expanded', String(allMine)); more.textContent = allMine ? t('Show fewer') : t('Show all {n} cities', { n: cities });
  if (q) $('mine').hidden = !n && ACCOUNTS; else syncMine(); // the gallery says that there is nothing
  void takePictures();
}
$('mineAll').onclick = () => {
  const first = $('mineList').querySelector<HTMLElement>('li[hidden] .tile');
  allMine = !allMine; findMine();
  if (allMine) first?.focus({ preventScroll: true }); else $('mine').scrollIntoView();
};
let listWide = 0;
new ResizeObserver(([e]) => { if (e.contentRect.width !== listWide) { listWide = e.contentRect.width; requestAnimationFrame(findMine); } }).observe($('mineList'));
$('startFind').addEventListener('input', findMine);
$('startFind').addEventListener('submit', (e) => e.preventDefault());
/** a click that stays in this tab */
const plain = (e: MouseEvent) => !(e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

// the ways to open a city: the banner, the + menu, the last card, the guide. On a computer the folder comes first: it has
// the maps and the models. Phones and tablets have no game
const banner = $('startHero'), INTRO = 'atlas:intro', guide = $<HTMLDialogElement>('guide');
if (!detectOS()) { document.querySelectorAll<HTMLElement>('[data-open=steam]').forEach((b) => (b.hidden = true)); banner.querySelector<HTMLElement>('[data-open=file]')!.hidden = false; }
try { banner.hidden = localStorage.getItem(INTRO) === 'closed'; } catch { /* storage blocked: it stays */ }
/** without a city of one's own, the banner already says how to open one */
const syncMine = () => { $('mine').hidden = !banner.hidden && $('noMaps').hidden && $('modelsNote').hidden && !$('mineList').querySelector(':scope > :not(.tile-add)'); };
function hideIntro() { banner.hidden = true; findMine(); try { localStorage.setItem(INTRO, 'closed'); } catch { /* closed for now */ } }
$('introClose').onclick = () => { hideIntro(); findField.focus({ preventScroll: true }); };
$('guideClose').onclick = () => guide.close();
const openSampleCity = () => { dropSample(); const u = new URL(location.href); u.searchParams.set('sample', ''); history.replaceState(null, '', u); void openSample(); };
$('welcome').addEventListener('click', (e) => {
  const how = (e.target as HTMLElement).closest<HTMLElement>('[data-open]')?.dataset.open;
  if (!how) return;
  guide.close();
  if (how === 'steam') void street.askFolder(); else if (how === 'file') $('fileInput').click(); else if (how === 'sample') openSampleCity(); else guide.showModal();
});
// the account at the top right: on the start page, and the same over the map
const meAt = document.querySelector<HTMLElement>('.me-at')!, meOnMap = meAt.cloneNode(true) as HTMLElement;
meOnMap.querySelector('.lang-switch')!.remove(); // the map has its settings in the menu
const mine = <T extends HTMLElement>(part: string) => [meAt, meOnMap].map((x) => x.querySelector<T>(`[data-me=${part}]`)!);
// on a phone they stand where there is room: the account in the search field, the others first in the row under it
const phone = matchMedia('(max-width: 640px)');
const placeTools = () => {
  const [share, all] = [$('shareCity'), $('galleryChip')];
  if (phone.matches) $('chips').prepend(share, all); else $('mapTools').prepend(all, share);
  $(phone.matches ? 'searchbox' : 'mapTools').append(meOnMap);
};
phone.addEventListener('change', placeTools); placeTools();
const startMenus = [[$('addBtn'), $('addMenu')], ...mine('btn').map((b, i) => [b, mine('menu')[i]])];
function showStartMenu(which?: HTMLElement) { for (const [b, m] of startMenus) { m.hidden = b !== which || !m.hidden; b.setAttribute('aria-expanded', String(!m.hidden)); } }
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('#addBtn, [data-me=btn]'), own = b?.dataset.me;
  if (own) askMe();
  if (own && !(me?.signedIn && me.name)) { showStartMenu(); openMe(); } else showStartMenu(b ?? undefined);
});
/** Esc: whether a menu was open */
function closeStartMenu() { const open = startMenus.find(([, m]) => !m.hidden); showStartMenu(); open?.[0].focus(); return !!open; }
$('startHome').onclick = (e) => { if (plain(e)) { e.preventDefault(); findField.value = ''; goHome(); } };
for (const a of [...mine('page'), ...mine('liked')]) a.onclick = (e) => { if (GUARDED && plain(e)) { e.preventDefault(); goGallery(a.getAttribute('href')!); } };
$('footGallery').onclick = (e) => { if (GUARDED && plain(e)) { e.preventDefault(); goGallery(); } };
$('footGallery').hidden = !ACCOUNTS;
for (const b of mine('account')) b.onclick = () => openMe();
for (const b of mine('cities')) b.onclick = () => void Promise.all([shareUi(), accountUi()]).then(([x, a]) => x.openMine(() => void a.whoAmI().then(accountChanged, () => {}), undefined, cityChanged));
// Send to Phone: a page opened from the desktop's QR code receives the city and opens it like a recent one
const receiveDeps = {
  open: (map: Blob, file: string, save?: Recent['save']) => openKept({ blob: map, file, save }),
  settings: (raw: CityContext) => adoptContext(raw),
};
// loaded only when used, so the app without Send to Phone (or before anyone uses it) carries none of its code
const phoneUi = () => (SEND_TO_PHONE ? import('./phone/ui') : Promise.reject(new Error('Send to Phone is not built in')));
const receiving = !!pairingHash;
if (receiving) void phoneUi().then((m) => m.receiveFromHash(pairingHash, receiveDeps));
// a browser keeps cities apart by address: whoever has some at the old one stays and is told, everyone else goes on to the new one
else if (OLD_ADDRESS) void listRecent().then((kept) => { if (kept.length) $('moved').hidden = false; else location.replace(HOME + location.pathname + location.search + location.hash); });
// the page may already be open in this tab when the QR code is scanned: the browser then only changes the hash
if (SEND_TO_PHONE) window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#phone=') || document.getElementById('receivePhone')) return;
  const h = location.hash;
  history.replaceState(null, '', location.pathname + location.search);
  void phoneUi().then((m) => m.receiveFromHash(h, receiveDeps));
});
const link = ACCOUNTS && LINK.exec(location.pathname);
if (link) void openShared(link[1]);
else if (!receiving && new URL(location.href).searchParams.has('sample')) void openSample();

mountFindFile($('findFile'));
$('fileInput').addEventListener('change', (e) => { const el = e.target as HTMLInputElement, f = el.files?.[0]; el.value = ''; if (f) openFile(f); });
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('dropOverlay').hidden = false; });
window.addEventListener('dragleave', (e) => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('dropOverlay').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('dropOverlay').hidden = true;
  if (e.dataTransfer?.files.length) { street.close(); if (nav.isActive()) nav.stop(); } // what opens now would be hidden behind them
  if (street.dropped(e.dataTransfer)) return;
  const f = e.dataTransfer?.files?.[0];
  // a save (or .skysave) dropped on an open map loads over it; anything else opens as a map
  if (f && secondGame() && /\.skysave$/i.test(f.name)) toast(t('A .skysave only goes with a map of the first game.'));
  else if (f && state.city && !secondGame() && (/\.skysave$/i.test(f.name) || ($('welcome').hidden && /\.crp$/i.test(f.name)))) { sim.open(); void sim.load(f); }
  else if (f) openFile(f);
});

// ------------------------------------------------------------------ drawer
const fmtGenerated = (raw: string) => { const d = new Date(raw); return isNaN(+d) ? raw : d.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }); };
/** opens the save again, now with the folder that knows the types of its Workshop items */
async function readTypes() {
  const id = state.recentId;
  closeDrawer(); await saveIn();
  const r = (await listRecent()).find((x) => x.id === id);
  if (!r?.save || state.recentId !== id) { toast(t('Open the save file again, after your Steam folder.')); return; }
  if (!typeFiles() && !(await street.askFolder(t('Open your Steam folder'), 0, t('What the roads and buildings from the Workshop are is read from your own game files. Then the city opens again.')))) return;
  if (state.recentId === id) void openKept({ blob: r.save.blob, file: r.save.file, save: r.save });
}
/** a map from a save: areas whose name the game made up have none in it */
const numbered = (u: { n: number; like: string }) => tn(u.n, 'The game made up the name of {n} area. It isn\'t in the save, so it shows as a number: {name}.', 'The game made up the names of {n} areas. They aren\'t in the save, so they show as numbers, like {name}.', { name: u.like });
/** a save of the second game with parts in a layout that isn't known here */
const notRead = () => t('Some of this save couldn\'t be read, so parts of the city may be missing here.');
/** a map from a save: how much of it is of types that aren't known here */
function guessNote(city: BuiltCity) {
  const g = city.meta.source?.guessed, u = city.meta.source?.unnamed;
  if (!g) return '';
  const n = [g.roads && tn(g.roads, '{n} road segment', '{n} road segments'), g.buildings && tn(g.buildings, '{n} building', '{n} buildings')].filter(Boolean).join(', ');
  return `${u ? `<br>${esc(numbered(u))} ${esc(t('To see them, open a map exported with the CSLMapView mod.'))}` : ''}${n ? `<br>${esc(t('Estimated, because their type is not in our list yet: {list}.', { list: n }))}${state.recentId && !looked && detectOS() ? ` <button type="button" class="link-btn" data-read-types>${esc(t('Read them from your Steam folder'))}</button><br>` : ''}` : ''} <a class="link-btn" href="${esc(saveIssue())}" target="_blank" rel="noopener">${esc(t('Something wrong? Tell us'))}</a>`;
}
/** the groups the list was drawn with */
let grouped = '';
function renderDrawer(city: BuiltCity) {
  grouped = JSON.stringify(pricing.groups);
  const s = city.meta.stats;
  const n = (v: number | undefined) => (v ?? 0).toLocaleString(locale());
  $('cityInfo').innerHTML = `
    <div class="city-title">${esc(city.meta.name)}</div>
    ${shared ? `<div class="city-meta">${esc(t('Shared by {name}', { name: shared.city.by }))} <button type="button" class="recent-models" data-report>${esc(cities?.own() === shared.city.id ? t('Manage') : t('Report this city'))}</button></div>` : ''}
    <div class="city-meta">${t('Saved {date}', { date: esc(fmtGenerated(city.meta.generated)) })}${state.currentFile ? ' · ' + esc(state.currentFile) : ''}</div>
    ${city.meta.source ? `<div class="city-source">${esc(city.meta.source.format === 'cs2' ? t('Opened from a Cities: Skylines II save') : city.meta.source.format === 'save' ? t('Opened from a save') : city.meta.source.format === 'cmm' ? t('Opened from {producer} (.cmm)', { producer: city.meta.source.producer }) : t('Opened from {producer} (.vellummap)', { producer: city.meta.source.producer || 'Vellum' }))}${city.meta.source.format !== 'vellummap' ? ` <span class="exp-tag">${esc(t('Experimental'))}</span>` : ''}${city.meta.source.lanes ? '' : ` <button class="link-btn" data-why-no-route>${esc(!city.meta.source.approxRoutes ? t('Directions are off for this map') : sim.savedLanes() !== null ? t('Directions use lanes from your save') : t('Directions on this map are approximate'))}</button>`}${guessNote(city)}${city.meta.source.unread ? `<br>${esc(notRead())}` : ''}</div>` : ''}
    <div class="city-meta">${esc([tn(s.buildings, '{n} building', '{n} buildings'), tn(s.stations, '{n} station', '{n} stations'), t('Highest point {height} above sea level', { height: fmtHeight(city.meta.elevation.max) })].join(' · '))}</div>`;
  const order = ['train', 'metro', 'monorail', 'tram', 'ferry', 'cablecar', 'bus', 'tour', 'air', 'other'];
  const drawn = city.meta.lines.filter((l) => l.bbox), whole = groupRows();
  const lines = [...drawn.filter((l) => !pricing.groupOf(l.id)).map((l) => ({ at: `data-line="${l.id}"`, name: l.name, type: l.type, color: l.color })), ...whole.map((g) => ({ ...g, at: `data-group="${g.at}"` }))]
    .sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  $('lineList').innerHTML = lines.length ? `<details><summary>${t('Transit lines')} <span>${n(lines.length)}</span></summary>${lines.map((l) => `<button class="line-item" ${l.at}><span class="bullet" style="background:${l.color}"></span><span class="lname">${esc(l.name)}</span><span class="lmode">${esc(modeName(l.type))}</span></button>`).join('')}</details>` : '';
}
$('lineList').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('.line-item');
  if (!b || !state.city) return;
  closeDrawer();
  if (b.dataset.group) selectGroup(+b.dataset.group, true); else selectLine(+b.dataset.line!, true);
});
const openDrawer = () => { $('drawer').hidden = false; $('scrim').hidden = false; };
const closeDrawer = () => { $('drawer').hidden = true; $('scrim').hidden = true; };
// who is signed in is asked for when the account's button is pressed, once a minute at most: opening the map alone asks the server nothing
type Me = import('./account').Me;
let me: Me | null = null, meAsked = 0;
/** somebody has been signed in here: only then is the server asked without that */
const SIGNED = 'atlas:signed-in', signedHere = () => { try { return localStorage.getItem(SIGNED) === '1'; } catch { return false; } };
const accountUi = () => (ACCOUNTS ? import('./account') : Promise.reject(new Error('Accounts are not built in')));
const accountLabel = (now: Me | null) => {
  const other = who(now) !== who(me); me = now;
  if (other) cities?.relang(); // which cities are the reader's own
  const signed = !!me?.signedIn, news = me?.signedIn ? me.news ?? 0 : 0;
  if (now) try { if (signed) localStorage.setItem(SIGNED, '1'); else localStorage.removeItem(SIGNED); } catch { /* storage blocked: asked when the button is pressed */ }
  // a letter when signed in, with a menu under it
  const btns = mine('btn'), name = me?.signedIn ? me.name : null;
  for (const b of btns) b.hidden = !ACCOUNTS;
  if (!name) for (const b of btns) { b.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-8a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 10c-4.4 0-9 2.2-9 6v2h18v-2c0-3.8-4.6-6-9-6zm-7 6c.2-1.9 3.5-4 7-4s6.8 2.1 7 4z"/></svg><span>${esc(t('Sign in'))}</span>`; b.classList.add('add'); b.removeAttribute('aria-label'); b.title = ''; }
  else void import('./gallery').then((g) => {
    if (me !== now) return;
    for (const b of btns) { b.innerHTML = g.face(name); b.classList.remove('add'); b.setAttribute('aria-label', name); b.title = name; }
    for (const a of mine<HTMLAnchorElement>('page')) a.href = g.mayorLink(name);
  });
  const say = (part: string, text: string) => { for (const x of mine(part)) (x.querySelector('span') ?? x).textContent = text; };
  say('name', name ?? ''); say('cities', t('Your cities') + (me?.signedIn && me.todo ? ` (${me.todo})` : '')); say('news', t('Notifications') + (news ? ` (${news})` : ''));
  $('newsStart').hidden = !signed;
  for (const b of [btns[1], $('newsStart')]) if (news) b.dataset.news = String(news); else delete b.dataset.news;
};
/** whose cities are shown. It may change in another tab */
const who = (m: Me | null) => (m?.signedIn ? m.name : null);
function askMe(every = 60_000) {
  if (!ACCOUNTS || (meAsked && Date.now() - meAsked < every)) return;
  meAsked = Date.now();
  accountUi().then((m) => m.whoAmI()).then((now) => { const before = me, other = who(now) !== who(me); accountLabel(now); if (other) { void renderMine(); if (before) reloadLiked(); } if (now.signedIn && now.todo !== undefined && atGallery()) cities?.relang(); }).catch(() => { meAsked = 0; accountLabel(me); });
}
if (signedHere()) askMe(); else accountLabel(null);
document.addEventListener('visibilitychange', () => { if (!document.hidden && signedHere()) askMe(300_000); });
for (const b of [...mine('news'), $('newsStart')]) b.onclick = () => {
  // under what was pressed; the menu closes, so under the button it hangs from
  const at = b.closest('.start-menu')?.previousElementSibling as HTMLElement ?? b;
  void shareUi().then((m) => m.openNews(at, {
    apart: !GUARDED && !!state.city, seen: () => { if (me?.signedIn) accountLabel({ ...me, news: 0 }); },
    open: (id, comment, updated = 0) => {
      if (!GUARDED) return false;
      const at = `/c/${id}${comment ? `?comment=${comment}` : ''}`;
      const here = !!shared && id === shared.city.id && !target;
      // the city that is open, unless its map is newer than what is shown
      if (shared && here && updated <= shared.city.updated) { closeStart(); history.replaceState(null, '', at + location.hash); cities?.about(shared.city, false, 'half'); talks?.again(); }
      else { closeCity(); history[here ? 'replaceState' : 'pushState'](null, '', at); void openShared(id); }
      return true;
    },
  }));
};
// the link in a mail
if (ACCOUNTS && new URL(location.href).searchParams.has('news')) { history.replaceState(null, '', location.pathname); if (signedHere()) void accountUi().then((a) => a.whoAmI()).then((now) => { accountLabel(now); if (now.signedIn) $('newsStart').click(); else openMe(); }, () => {}); else openMe(); }
/** what the button over the map does: share this city, show that it is shared, or copy the link of somebody else's. The sample isn't anyone's to share */
function shareLabel() {
  const b = $('shareCity'), own = shared ? cities?.own() === shared.city.id : !!state.city && !!sharedOf(state.city.meta.name);
  b.hidden = !ACCOUNTS || !state.city || new URL(location.href).searchParams.has('sample');
  b.classList.toggle('primary', !own && !shared);
  b.querySelector('span')!.textContent = b.title = shared && !own ? t('Copy link') : t('Share');
}
$('galleryChip').hidden = !ACCOUNTS;
function openMe() {
  // an account belongs to the main address: Google sends people back there only. A new tab keeps the open city
  if (OLD_ADDRESS) { window.open(HOME, '_blank', 'noopener'); return; }
  void accountUi().then((m) => m.openAccount(accountChanged));
}
// in the menu, and in the corner of the map
document.addEventListener('click', (e) => {
  if (!shared || !(e.target as HTMLElement).closest(`#cityInfo [data-report], .maplibregl-ctrl-attrib [href="${REPORT}"]`)) return;
  e.preventDefault(); const { city } = shared; closeDrawer();
  if ((e.target as HTMLElement).closest('[data-report]') && cities?.own() === city.id) manage(city); else void shareUi().then((m) => m.openReport(city));
});
/** nobody has moved the map since it showed the whole city */
let whole = false;
map.on('movestart', () => { whole = false; });
/** the whole city, in what the panel on the right leaves free. `duration` null: only how far the map can be moved */
function fitCity(panel: boolean, duration: number | null) {
  const [sw, ne] = state.city!.meta.bounds, pad = 0.02, beside = panel && innerWidth > 900;
  // the panel is on the right of the screen, which is the east only with the north at the top
  const a = (getNorth() * Math.PI) / 180, more = beside ? 0.75 : 0, x = Math.cos(a) * more * (ne[0] - sw[0]), y = -Math.sin(a) * more * (ne[1] - sw[1]);
  map.setMaxBounds([[sw[0] - pad + Math.min(0, x), sw[1] - pad + Math.min(0, y)], [ne[0] + pad + Math.max(0, x), ne[1] + pad + Math.max(0, y)]]);
  if (duration === null) return;
  map.fitBounds([sw, ne], { padding: beside ? { top: 70, bottom: 40, left: 60, right: 456 } : 40, duration });
  whole = true;
}
/** the reader's own city, in the dialog that also lists the others */
const manage = (c: SharedCity) => void Promise.all([shareUi(), accountUi()]).then(([s, a]) => s.openMine(() => void a.whoAmI().then(accountChanged, () => {}), c.id, cityChanged));
/** the account dialogs were used: someone may have signed in, or deleted a comment there */
const accountChanged = (now: Me, entered = false) => { accountLabel(now); if (entered && now.signedIn && now.name) toast(t('Welcome, {name}!', { name: now.name })); talks?.again(); void renderMine(); reloadLiked(); };
/** the page with the cities somebody likes is somebody else's now */
const reloadLiked = () => { if (atGallery() && new URLSearchParams(location.search).has('liked')) void showGallery().catch(() => {}); };
/** one's own city was renamed or deleted in "Your cities", or went into the gallery or out of it: the page shows it too */
function cityChanged(id: string, name: string | null) {
  const listed = cities?.find(id); if (listed && name) listed.name = name;
  if (!$('welcome').hidden) showGallery().catch(() => {});
  if (shared?.city.id !== id || !state.city) return;
  if (name) { shared.city.name = state.city.meta.name = name; cityTexts(state.city); if (!$('cityPanel').hidden && !$('cityPanelBody').querySelector('.g-list')) cities?.about(shared.city); return; }
  shared = null; closeCity(); dropSample(); shareLabel(); renderDrawer(state.city); credit(state.city); // what is left is a map that nobody else sees
}
/** the places that comments name, on the map as long as the panel beside it is open */
let pins: maplibregl.Marker[] = [], lines: import('./talk').Pin[] = [];
const sketch = createSketch(map);
/** the lines among them; that of the pin that was pressed stands out */
const drawLines = () => { const on = pins.find((m) => m.getElement().classList.contains('on'))?.getElement().dataset.n; sketch.show(lines.map(({ n, place }) => ({ n, line: place.line!, on: String(n) === on }))); };
// where people would like to live shows once single buildings do
const near = () => { $('map').classList.toggle('far', map.getZoom() < 14.5); };
map.on('zoom', near); near();
function setPins(list: import('./talk').Pin[]) {
  const on = pins.find((m) => m.getElement().classList.contains('on'))?.getLngLat().toString(); // its number may change
  for (const m of pins) m.remove();
  pins = ($('cityPanel').hidden ? [] : list).map(({ n, place, note, who, faces }) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `t-pin${note ? ' note' : ''}${n ? '' : ' draft'}`; b.textContent = n ? String(n) : ''; b.dataset.n = String(n);
    b.title = place.name; b.setAttribute('aria-label', n ? `${n}: ${place.name}` : place.name);
    if (faces) { b.classList.add('home'); b.innerHTML = faces; if (who) { b.title = `${who.join(', ')}: ${place.name}`; b.setAttribute('aria-label', b.title); } }
    b.onclick = (e) => { e.stopPropagation(); if (aim()!.pointing() || (caret && talks!.begun())) aim()!.put(place); else if (n) openPin(n); };
    return new maplibregl.Marker({ element: b, anchor: 'bottom', offset: [0, -6] }).setLngLat(toLngLat(place.x, place.z)).addTo(map);
  });
  pins.find((m) => m.getLngLat().toString() === on)?.getElement().classList.add('on');
  lines = $('cityPanel').hidden ? [] : list.filter((p) => p.place.line); drawLines();
}
/** the photos of the city that have a place, as pictures on the map */
let photoPins: maplibregl.Marker[] = [];
function setPhotoPins(list: Parameters<import('./photos').PhotoDeps['pins']>[0]) {
  for (const m of photoPins) m.remove();
  photoPins = ($('cityPanel').hidden ? [] : list).map(({ photo, place, on }) => {
    const b = document.createElement('button'), i = new Image(), name = photo.text || place.name || t('Photos');
    b.type = 'button'; b.className = `ph-pin${on ? ' on' : ''}`; b.dataset.photo = String(photo.id); b.title = name; b.setAttribute('aria-label', name);
    i.src = `/city/photo/${photo.rev}`; i.alt = ''; i.decoding = 'async'; b.append(i);
    b.onclick = (e) => {
      e.stopPropagation();
      if (aim()?.pointing()) { aim()!.put(place); return; }
      if (!$('cityPanelBody').querySelector('[data-g=photos]')) cities?.about(shared!.city, false, 'half'); // the list of cities is there
      markPin(0); markPhoto(photo.id); bring(snaps!.show(photo.id));
    };
    return new maplibregl.Marker({ element: b, anchor: 'bottom', offset: [0, -7] }).setLngLat(toLngLat(place.x, place.z)).addTo(map);
  });
}
function markPhoto(id: number) { for (const m of photoPins) m.getElement().classList.toggle('on', m.getElement().dataset.photo === String(id)); }
/** the pin that was pressed; 0: none */
function markPin(n: number | string) {
  markPhoto(0);
 for (const m of pins) m.getElement().classList.toggle('on', !!n && m.getElement().dataset.n === String(n));
 if (lines.length) drawLines();
}
/** a pin on the map was pressed: the comments about it */
function openPin(n: number | string) {
  markPin(n);
  if (!$('cityPanelBody').querySelector('.g-talk')) cities?.about(shared!.city, false, 'half'); // the list of cities is there
  const li = talks!.find(n);
  if (li) bring(li);
}
function bring(li: HTMLElement) {
  const box = $('cityPanel');
  citySheet.to('full'); // on a phone: only there it scrolls
  box.scrollTop += li.getBoundingClientRect().top - box.getBoundingClientRect().top - 90;
}
/** "Comment" or "Move in" in the panel of a place: the comment that is being written gets it */
async function commentOn(to: NonNullable<typeof panelPlace>, home: boolean) {
  const [x, z] = fromLngLat(...to.lot ?? to.ll), c = shared?.city;
  if (!c) return;
  if ($('cityPanel').hidden || !$('cityPanelBody').querySelector('.g-talk')) (await galleryUi()).about(c, false, 'full');
  const ui = await talkUi();
  if (shared?.city === c) ui.about({ name: to.label, x, z }, home);
}
/** the map goes to a place that a comment or a photo names */
function flyToPlace(p: { x: number; z: number; line?: [number, number][] }) {
  citySheet.to('peek');
  if (isPhone()) $('cityPanel').scrollTop = 0; // its title is what shows there
  // into the middle of what the panel leaves free; as `padding` it would stay for every later movement
  const beside = isPhone() ? 0 : innerWidth - $('cityPanel').getBoundingClientRect().left;
  if (p.line) { // all of it, not only its pin
    const b = new maplibregl.LngLatBounds(); for (const c of p.line) b.extend(toLngLat(c[0], c[1]));
    const to = map.cameraForBounds(b, { padding: { top: 110, left: 60, right: 60 + (beside && beside + 60), bottom: isPhone() ? 200 : 80 }, maxZoom: 16, bearing: getNorth() });
    if (to) { map.flyTo({ ...to, speed: 1.6 }); return; }
  }
  map.flyTo({ center: toLngLat(p.x, p.z), zoom: Math.max(map.getZoom(), 15.5), speed: 1.6, offset: [-beside / 2, 0] });
}
/** "Add a place": the map's next click is for a comment, a poll or a photo. `before`: how high the sheet was */
let before: 'peek' | 'half' | 'full' = 'half';
function pointAt(on: boolean, home = false) {
  document.body.classList.toggle('moving', on && home);
  if (on) { before = citySheet.snap; toast(home ? t('Choose the building you want to live in') : t('Choose a place on the map')); } else $('toast').hidden = true;
  citySheet.to(on ? 'peek' : before === 'peek' ? 'half' : before); map.getCanvas().style.cursor = on ? 'crosshair' : '';
}
/** which of them gets it */
const aim = () => (snaps?.pointing() ? snaps : talks);
/** the photos of the shared city that is open */
let snaps: ReturnType<typeof import('./photos').photos> | null = null;
async function photoUi() {
  const { photos } = await import('./photos');
  return (snaps ??= photos({
    go: (p, id) => { flyToPlace(p); markPin(0); markPhoto(id); }, pins: setPhotoPins, point: (on) => { if (on) talks?.stop(); pointAt(on); },
    report: (p) => void shareUi().then((m) => m.openReport(p)), covered: (id, rev) => { if (shared?.city.id === id) shared.city.cover = rev; cities?.covered(id, rev); },
    resized: () => citySheet.refresh(),
  }));
}
/** likes and comments under the shared city that is open */
let talks: ReturnType<typeof import('./talk').talk> | null = null;
async function talkUi() {
  const { talk } = await import('./talk');
  return (talks ??= talk({
    signIn: () => void accountUi().then((m) => m.openAccount(accountChanged)),
    report: (c) => void shareUi().then((m) => m.openReport(c)),
    counted: (id, likes, comments, own, poll) => {
      const was = cities?.own(); cities?.counted(id, likes, comments, own, poll);
      if (state.city && was !== cities?.own()) { renderDrawer(state.city); shareLabel(); }
    },
    resized: () => citySheet.refresh(), bring, signed: () => { if (!me) askMe(); },
    wanted: () => { const u = new URL(location.href), c = +(u.searchParams.get('comment') ?? 0); if (c) { u.searchParams.delete('comment'); history.replaceState(null, '', u); } return c; },
    known: () => (state.city?.search ?? []).map((s) => { const [x, z] = fromLngLat(...s.center); return { name: s.name.replace(/\s+/g, ' ').trim(), kind: kindOf(s), x, z }; }).filter((s) => s.name),
    pins: setPins,
    go: (p, n) => { markPin(n); flyToPlace(p); },
    point: (on, home) => { if (on) snaps?.stop(); pointAt(on, home); },
    draw: (done) => {
      if (!done) { sketch.stop(); return; }
      snaps?.stop(); if (measure.isActive()) measure.close(); before = citySheet.snap; citySheet.to('peek');
      sketch.draw((line) => { citySheet.to(before === 'peek' ? 'half' : before); done(line); });
    },
    photos: (id, list, owner, adds) => void photoUi().then((x) => x.set(id, list, owner, adds)),
  }));
}
// the cities people shared: on the start page, at /gallery, and beside the map
let cities: ReturnType<typeof import('./gallery').gallery> | null = null;
async function galleryUi() {
  const { gallery } = await import('./gallery');
  return (cities ??= gallery({
    section: $('gallery'), liked: $('liked'), search: $<HTMLFormElement>('startFind'), body: $('cityPanelBody'), inPlace: GUARDED, all: goGallery, isAll: atGallery, toast,
    open: (c) => {
      if (atGallery()) galleryTop = $('welcome').scrollTop;
      if (c.id === (target ?? shared?.city.id)) { closeStart(); if (!target) cities!.about(c, false, 'half'); return; }
      history.pushState(null, '', `/c/${c.id}`); void openShared(c);
    },
    report: (c) => void shareUi().then((m) => m.openReport(c)), manage, me: () => who(me),
    helper: () => (me?.signedIn && me.todo !== undefined ? (name, on) => shareUi().then((m) => m.ask('helper', { name, on })) : null),
    photos: (host, c) => { if (snaps) snaps.mount(host, c); else void photoUi().then((x) => { if (host.isConnected) x.mount(host, c); }); },
    talk: (host, c) => { if (talks) talks.mount(host, c); else void talkUi().then((x) => { if (host.isConnected) x.mount(host, c); }); },
    panel: (html, refresh, snap) => {
      if (narrow() && !$('panel').hidden) closePanel();
      const wasOpen = !$('cityPanel').hidden;
      $('cityPanelBody').innerHTML = html; $('cityPanel').hidden = false; cityRefresh = refresh;
      if (!$('cityPanelBody').querySelector('[data-g=talk]')) { talks?.stop(); snaps?.stop(); } // the list: nothing is being written there
      if (!wasOpen && whole && state.city) fitCity(true, 400);
      if (!wasOpen) citySheet.show(snap); else if (snap) citySheet.to(snap); else citySheet.refresh();
    },
    current: () => shared?.city ?? null,
    figures: () => ({ buildings: state.city?.meta.stats.buildings ?? null, population: sim.population() }),
  }));
}
const showGallery = async () => (await galleryUi()).show();
const TITLE = location.pathname === '/' ? document.title : 'Skyline Map';
/** the start page with the gallery, if there is one, or the gallery alone at its own address */
function startPage() {
  $('welcome').hidden = false; $('welcome').classList.toggle('only-gallery', atGallery());
  if (atGallery()) {
    const at = location.search, p = new URLSearchParams(at);
    findField.value = p.has('by') || p.has('liked') ? '' : p.get('q') ?? '';
    void import('./gallery').then((g) => { if (atGallery() && location.search === at) document.title = `${g.titleOf(at)} · Skyline Map`; });
  } else if (state.city) cityTexts(state.city); else document.title = TITLE;
  if (ACCOUNTS) showGallery().catch(() => {});
}
/** the start page, from wherever the reader is */
function goHome() { giveUp(); if (location.pathname !== '/') history.pushState(null, '', '/'); openStart(); }
function goGallery(at = '/gallery') { giveUp(); if (location.pathname + location.search !== at) history.pushState(null, '', at); openStart(); }
/** how far the gallery was read before a city was opened from it */
let galleryTop = 0;
/** from the start page back to the open map */
function closeStart() {
  stopPictures();
  $('welcome').hidden = true;
  if (away) { away = false; beside(); } // one is still being read: until it is there, this map has its own panel
  if (atGallery() || (shared && location.pathname === '/')) history.pushState(null, '', shared ? `/c/${shared.city.id}` : '/');
  if (state.city) cityTexts(state.city);
}
if (GUARDED) window.addEventListener('popstate', () => {
  const id = LINK.exec(location.pathname)?.[1];
  if (id && id === target) return;
  const here = !!shared && !parsing && id === shared.city.id;
  if (id && !here) { void openShared(cities?.find(id) ?? id); return; }
  giveUp();
  // "/" with a shared city open: that was the start page
  if (!here && (shared || atGallery() || !state.city)) openStart(atGallery() ? galleryTop : 0); else closeStart();
});
$('galleryChip').onclick = () => {
  const open = !$('cityPanel').hidden;
  if (open && $('cityPanelBody').querySelector('.g-list')) leaveCity();
  else if (shared && !open) cities?.about(shared.city, false, 'half'); // its panel was closed: back to what is said there
  else void galleryUi().then((g) => g.browse());
};
if (!$('welcome').hidden) startPage();
/** the map as it is on screen, cut to a size. What lies beside the city is left out */
const picture = (w: number, h: number, m = map, bounds = state.city!.meta.bounds) => new Promise<Blob | null>((done) => {
  // as for the PNG: the pixels can be read only inside the render event
  m.once('render', () => {
    const from = m.getCanvas(), to = document.createElement('canvas'), dpr = from.width / from.clientWidth, [[x0, y0], [x1, y1]] = bounds;
    const at = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map((c) => m.project(c as [number, number]));
    /** what of the city is on screen: from, to */
    const seen = (v: number[], size: number) => { const a = Math.max(0, Math.min(...v) * dpr), b = Math.min(size, Math.max(...v) * dpr); return b - a > size / 10 ? [a, b] : [0, size]; };
    const [l, r] = seen(at.map((p) => p.x), from.width), [t, b] = seen(at.map((p) => p.y), from.height), k = Math.max(w / (r - l), h / (b - t)), sw = w / k, sh = h / k;
    to.width = w; to.height = h;
    const ctx = to.getContext('2d')!; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(from, (l + r - sw) / 2, (t + b - sh) / 2, sw, sh, 0, 0, w, h);
    to.toBlob(done, 'image/jpeg', 0.82);
  });
  m.triggerRepaint();
});
$('shareCity').onclick = () => {
  if (OLD_ADDRESS) { window.open(HOME, '_blank', 'noopener'); return; }
  if (shared) {
    if (cities?.own() === shared.city.id) manage(shared.city);
    else { const at = `${location.origin}/c/${shared.city.id}`; void navigator.clipboard.writeText(at).then(() => toast(t('Link copied')), () => toast(at)); }
    return;
  }
  shareOpen();
};
/** a link that waits for the save its map was exported from */
let waits: { city: BuiltCity; id: string } | null = null;
/** the dialog that shares the open city, or updates its link */
function shareOpen(now?: { id: string; go: boolean }) {
  const city = state.city!; waits = null;
  void shareUi().then((m) => m.openShare({
    city: city.meta.name, hasSave: sim.hasSave, secondGame, ownSave: async () => sim.saveDate() !== null && !!await street.scene(), buildings: city.meta.stats.buildings ?? null, population: sim.population, changed: accountLabel,
    ready: async () => { await saveIn(); await new Promise<void>((done) => { map.once('idle', () => done()); map.triggerRepaint(); setTimeout(done, 10_000); }); }, // (`loaded` is true for a moment before the city is drawn)
    supply: (id, save) => { if (save) { waits = { city, id }; sim.pick(); } else void street.able(t('Satellite')).then((ok) => { if (ok && state.city === city) shareOpen({ id, go: false }); }); },
    canPhotograph: street.atHand, time: new Date(2000, 0, 1, satellite.hour).toLocaleTimeString(locale(), { hour: 'numeric' }),
    photograph: async (go) => { const p = await satellite.whole(go); return p && { hour: p.hour, tiles: await Promise.all(p.tiles.map(async (b) => new Uint8Array(await b.arrayBuffer()))) }; },
    pack: async (save, name, above, groups, outlines, north) => {
      await outlining;
      if (state.city !== city) throw new Error('another map was opened');
      const id = ++packId, b = await new Promise<ArrayBuffer | null>((done) => { packed.set(id, done); worker.postMessage({ type: 'share', id, save, name, above, groups: pricing.toShare(groups), north: pricing.northToShare(north), outlines }); });
      if (!b) throw new Error('could not pack');
      return b;
    },
    picture: () => picture(1200, 630), made: () => { void renderMine(); if (!$('welcome').hidden) showGallery().catch(() => {}); },
  }, now));
}
$('menuBtn').onclick = openDrawer; $('drawerClose').onclick = closeDrawer; $('scrim').onclick = closeDrawer;
$('sendPhone').hidden = !SEND_TO_PHONE;
$('sendPhone').onclick = () => {
  closeDrawer();
  void phoneUi().then((m) => m.openSendDialog({
    current: async () => (state.recentId ? (await listRecent()).find((r) => r.id === state.recentId) ?? null : null),
    settings: async () => (state.city ? loadContext(state.city.meta.name) : null),
    // the loaded save as a .skysave (a fraction of the .crp; fares and tolls go separately, as ticked)
    skysave: () => sim.skysave(false),
  }));
};
const openStart = (at = 0) => { if (nav.isActive()) nav.stop(); street.close(); closeDrawer(); void renderMine(); $('startBack').hidden = !state.city; startPage(); if (state.city) $('startBack').focus({ preventScroll: true }); $('welcome').scrollTop = at; };
$('openOther').onclick = () => openStart();
// reopened over a map: a way back to it (button or Esc)
$('startBack').onclick = closeStart;
$('fitCity').onclick = () => { closeDrawer(); if (state.city) map.fitBounds(state.city.meta.bounds, { padding: 40, pitch: 0 }); };
$('exportPng').onclick = () => {
  closeDrawer();
  const name = (state.city?.meta.name ?? 'map') + '.png';
  // preserveDrawingBuffer is off, so read pixels synchronously inside the render event
  map.once('render', () => {
    const a = document.createElement('a');
    a.href = map.getCanvas().toDataURL('image/png'); a.download = name; a.click();
  });
  map.triggerRepaint();
};

// ------------------------------------------------------------------ selection / info panel
// i18n-keys
const LABELS: Record<string, string> = {
  motorway: 'Highway', motorway_link: 'Highway ramp', trunk: 'Expressway', primary: 'Major arterial', secondary: 'Arterial road', tertiary: 'Collector road', minor: 'Local street', service: 'Service road / alley', track: 'Gravel road', raceway: 'Race track', pedestrian: 'Pedestrian street', footway: 'Footpath', trail: 'Trail', runway: 'Runway', taxiway: 'Taxiway', rail: 'Railway', subway: 'Metro track', tram: 'Tram track', monorail: 'Monorail', cablecar: 'Cable car', ferry: 'Ferry route', canal: 'Canal',
  residential: 'Low-density residential', residential_high: 'High-density residential', commercial: 'Commercial', office: 'Office', industrial: 'Industrial', education: 'Education', health: 'Healthcare', civic: 'Public service', landmark: 'Landmark', transport: 'Transport facility', park_building: 'Park structure', plaza: 'Plaza', cemetery: 'Cemetery', sports: 'Sports & recreation', utility: 'Utility', utility_open: 'Utility', apron: 'Aircraft apron', other: 'Building',
  toll: 'Toll booth', hospital: 'Hospital / clinic', school: 'School', police: 'Police', fire: 'Fire station', prison: 'Prison', park: 'Park', nature: 'Nature reserve', amusement: 'Amusement park', zoo: 'Zoo', airport: 'Airport', industry: 'Industry area', campus: 'Campus',
  metro: 'Metro', train: 'Train', bus: 'Bus', ferry_mode: 'Ferry',
};
const MODES: Record<string, string> = { bus: 'Bus', tram: 'Tram', metro: 'Metro', train: 'Train', monorail: 'Monorail', ferry: 'Ferry', cablecar: 'Cable car', tour: 'Walking tour', air: 'Air', other: 'Other' };
const BOOTH_KINDS = ['One-way toll booth (small)', 'One-way toll booth (medium)', 'One-way toll booth (large)', 'Two-way toll booth (small)', 'Two-way toll booth (medium)', 'Two-way toll booth (large)', 'Toll lanes (no booth in the export)'];
const GENERIC_NAMES = ['Toll booth', 'Toll lanes', 'Airport concourse', 'Dropped pin', 'Unnamed stop'];
const ERRORS = ['Not a Skyline Map context file'];
void ERRORS;
// end i18n-keys
/** translated label, or undefined when there is none (so `??` fallbacks still work) */
const L = (k: string | undefined) => (k && Object.hasOwn(LABELS, k) ? t(LABELS[k]) : undefined);
const modeName = (m: string) => (Object.hasOwn(MODES, m) ? t(MODES[m]) : m);
/** names the export leaves generic ("Toll booth") are shown in the UI language */
const nameOf = (p: { name?: string; named?: number }) => (p.name && !p.named && GENERIC_NAMES.includes(p.name) ? t(p.name) : p.name ?? '');
void BOOTH_KINDS;
const INTERACTIVE = ['station', 'toll', 'poi', 'park-label', 'district-label', 'busstop', 'transit-line', 'building-3d', 'building', 'bridge-fill', 'road-fill', 'tunnel-fill', 'ground-rail', 'bridge-rail', 'ground-subway', 'bridge-subway', 'runway', 'lots'];
const interactive = () => INTERACTIVE.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');

function setTransitSelection(ids: number[]) {
  const selected = [...new Set(ids)].sort((a, b) => a - b);
  if (selected.length === state.selectedTransitLines.length && selected.every((id, i) => id === state.selectedTransitLines[i])) return;
  state.selectedTransitLines = selected;
  if (!map.getLayer('transit-line') || !map.getLayer('transit-casing')) return;
  const next = buildStyle(styleOpts(), fontBase);
  timelapse.pause();
  for (const layerId of ['transit-casing', 'transit-line']) {
    const layer = next.layers.find(l => l.id === layerId) as any;
    const before = currentStyle.layers.findIndex(l => l.id === layerId);
    if (!layer || before < 0) continue;
    for (const name of ['line-color', 'line-width'] as const) map.setPaintProperty(layerId, name, layer.paint[name]);
    map.setLayoutProperty(layerId, 'line-sort-key', layer.layout['line-sort-key'] ?? null);
    map.setFilter(layerId, layer.filter);
    currentStyle.layers[before] = layer;
  }
  timelapse.refresh();
}

function setSelection(features: { type: 'Feature'; geometry: any; properties: any }[], transitLines: number[] = []) {
  setTransitSelection(transitLines);
  (map.getSource('selection') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
  glowDistrict = null; clearDistrictGlow(map);
}

// place shown in the panel, offered as a directions target
let panelPlace: { label: string; ll: [number, number]; seg?: number; /** the middle of the building it is */ lot?: [number, number] } | null = null;
const quick = (at: string, icon: string, label: string, first = false) => `<button class="q-btn${first ? ' primary' : ''}" ${at}><span><svg viewBox="0 0 24 24"><path d="${icon}"/></svg></span>${t(label)}</button>`;
function panel(html: string, accent?: string) {
  // a new panel replaces the one whose commute lines are on the map
  sim.hideCommute();
  $('panelBody').innerHTML = (accent ? `<div class="p-hero" style="background:${accent}"></div>` : '') + html;
  if (panelPlace) {
    const buttons = [
      ...(canRoute() ? [quick('data-dir="to"', 'M21.7 11.3l-9-9a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4zM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5z', 'Directions', true),
        quick('data-dir="from"', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 3h-2.1A7 7 0 0 0 13 5.1V3h-2v2.1A7 7 0 0 0 5.1 11H3v2h2.1a7 7 0 0 0 5.9 5.9V21h2v-2.1a7 7 0 0 0 5.9-5.9H21v-2zm-9 6a5 5 0 1 1 0-10 5 5 0 0 1 0 10z', 'Start here')] : []),
      ...(shared && (talks?.open() ?? true) ? [quick('data-say="place"', 'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8l-4.3 3.4A1 1 0 0 1 2 20.6V5a2 2 0 0 1 2-2zm0 2v13.5L7.3 16H20V5z', 'Comment')] : []),
      ...(shared && panelPlace.lot && (talks?.open() ?? true) ? [quick('data-say="home"', 'M12 3 2.5 11.3l1.3 1.5L5 11.8V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8.2l1.2 1 1.3-1.5zm5 16h-3v-5h-4v5H7v-8.900l5-4.400 5 4.400z', 'Move in')] : []),
    ];
    if (buttons.length) $('panelBody').querySelector('.p-head')?.insertAdjacentHTML('afterend', `<div class="p-quick">${buttons.join('')}</div>`);
  }
  if (narrow()) closeCity();
  const wasOpen = !$('panel').hidden;
  $('panel').hidden = false;
  if (wasOpen) panelSheet.refresh(); else panelSheet.show(isPhone() && innerHeight < 700 ? 'peek' : 'half');
}
/** re-renders the open panel when prices change */
let panelRefresh: (() => void) | null = null;
function closePanel() { if (narrow() && $('panel').hidden) closeCity(); $('panel').hidden = true; panelSheet.hide(); setSelection([]); panelRefresh = null; sim.hideCommute(); }
// phones: the info panel is a draggable sheet that peeks with the title and actions
const panelSheet = bottomSheet($('panel'), {
  scroll: $('panel'), snaps: ['peek', 'half', 'full'], publish: true,
  peek: () => { const q = $('panel').querySelector<HTMLElement>('.p-quick, .flow > .p-actions') ?? $('panel').querySelector<HTMLElement>('.p-head'); return q ? q.offsetTop + q.offsetHeight + 16 : 140; },
  top: () => 0,
});
$('panelClose').onclick = closePanel;
// the open shared city and the gallery stand on the right, so that a place can be open on the left at the same time. Where
// there is no room for both, one takes the other's place
const narrow = () => innerWidth <= 1100;
let cityRefresh: (() => void) | null = null;
function closeCity() { if ($('cityPanel').hidden) return; $('cityPanel').hidden = true; citySheet.hide(); cityRefresh = null; talks?.stop(); snaps?.stop(); setPins([]); setPhotoPins([]); }
/** closed by the reader: the city moves into the room that this leaves, if it was shown whole */
function leaveCity() { closeCity(); if (whole && state.city) fitCity(false, 400); }
const citySheet = bottomSheet($('cityPanel'), {
  scroll: $('cityPanel'), snaps: ['peek', 'half', 'full'], publish: true,
  peek: () => { const q = $('cityPanel').querySelector<HTMLElement>('.p-head'); return q ? q.offsetTop + q.offsetHeight + 16 : 140; },
});
$('cityPanelClose').onclick = leaveCity;
const row = (k: string, v: string | number | undefined | null) => (v === undefined || v === null || v === '' ? '' : `<div class="p-row"><span>${esc(t(k))}</span><span>${typeof v === 'number' ? v.toLocaleString(locale()) : esc(String(v))}</span></div>`);
const head = (title: string, sub: string, icon?: string) => `<div class="p-head">${icon ? `<img src="${icon}" alt="">` : ''}<div><div class="p-title">${esc(title)}</div><div class="p-sub">${esc(sub)}</div></div></div>`;

function stopList(line: BuiltCity['meta']['lines'][number]) {
  const names = line.stopNames ?? [];
  if (!names.some(Boolean)) return '';
  let unnamed = 0;
  const items = names.map((n) => n ? `<li><button class="stop-btn" data-stop="${esc(n)}" data-of="${esc(line.name)}"><i style="border-color:${line.color}"></i>${esc(n)}</button></li>` : `<li class="muted"><i style="border-color:${line.color}"></i>${t('Stop {n}', { n: ++unnamed })}</li>`).join('');
  return `<div class="stops"><div class="stops-head">${line.shape === 'both' ? t('Stops · runs both ways') : t('Stops · circular route')}</div><ol style="--c:${line.color}">${items}</ol></div>`;
}
function fareRow(line: BuiltCity['meta']['lines'][number]) {
  if (line.type === 'tour' || line.type === 'air') return '';
  const r = pricing.lineRule(line.id);
  return `<div class="p-row"><span>${t('Fare')}</span><span>${r.rule ? esc(describeRule(r.rule, pricing.currency())) + (r.source === 'default' ? ` <small class="muted">${t('(default)')}</small>` : '') : `<span class="muted">${t('Not set')}</span>`} <button class="link-btn" data-edit-fare="${line.id}">${r.rule ? t('Edit') : t('Set fare')}</button></span></div>`;
}
/** when the drawn path is not (all) the game's own: part rebuilt from the network (.cmm), or none in the file */
function pathNote(line: BuiltCity['meta']['lines'][number]) {
  const note = line.estimated ? t("Part of this line's path is estimated from the network it runs on, because the export doesn't include it.")
    : !line.bbox && line.type !== 'tour' ? t("The export has no path for this line, so it isn't drawn on the map.") : '';
  return note ? `<p class="p-note">${esc(note)}</p>` : '';
}
/** the groups of lines there are on this map, as one line each */
const groupRows = () => pricing.groups.map((g) => { const ls = groups.linesOf(g.lines); return { at: g.at, name: g.name, type: ls[0].type, color: ls[0].color, lines: ls }; });
/** several of the game's lines as one: all of them on the map, and the list of them */
function selectGroup(at: number, fit: boolean) {
  const g = groupRows()[at];
  if (!g) return closePanel();
  if (fit) groups.close();
  panelPlace = null;
  if (!state.opts.transit || (g.type === 'bus' && !state.opts.bus)) { state.opts.transit = true; if (g.type === 'bus') state.opts.bus = true; applyStyle(); }
  const drawn = g.lines.filter(l => l.bbox), b = drawn.map(l => l.bbox!);
  setSelection([], drawn.map(l => l.id));
  if (fit && b.length) map.fitBounds([[Math.min(...b.map((x) => x[0])), Math.min(...b.map((x) => x[1]))], [Math.max(...b.map((x) => x[2])), Math.max(...b.map((x) => x[3]))]], { padding: { top: 90, bottom: 60, left: innerWidth > 700 ? 420 : 40, right: 60 }, maxZoom: 15.5 });
  const first = g.lines[0].id;
  panelRefresh = () => { const now = pricing.groupOf(first); if (now) selectGroup(now.at, false); else selectLine(first, false); };
  panel(head(g.name, `${t('{mode} line', { mode: modeName(g.type) })} · ${tn(g.lines.length, '{n} service', '{n} services')}`, iconDataUrl(g.type, g.color)) + groups.groupHtml(at), g.color);
}
function selectLine(id: number, fit: boolean) {
  if (fit) groups.close();
  panelPlace = null;
  const c = state.city!;
  const line = c.meta.lines.find((l) => l.id === id);
  if (!line) return;
  if (!state.opts.transit) { state.opts.transit = true; applyStyle(); }
  if (line.type === 'bus' && !state.opts.bus) { state.opts.bus = true; applyStyle(); }
  setSelection([], line.bbox ? [id] : []);
  if (fit && line.bbox) map.fitBounds([[line.bbox[0], line.bbox[1]], [line.bbox[2], line.bbox[3]]], { padding: { top: 90, bottom: 60, left: innerWidth > 700 ? 420 : 40, right: 60 }, maxZoom: 15.5 });
  const stations = c.sources.places.features.filter((f) => (f.properties.kind === 'station' || f.properties.kind === 'busstop') && String(f.properties.lines).split(' · ').includes(line.name)).length;
  panelRefresh = () => selectLine(id, false);
  panel(head(line.name, t('{mode} line', { mode: modeName(line.type) }), iconDataUrl(line.type, line.color)) + `<div class="p-rows">${row('Mode', modeName(line.type))}${row('Stops', line.stops)}${row('Stations on map', stations || null)}${fareRow(line)}<div class="p-row"><span>${t('Colour')}</span><span><i class="swatch" style="background:${line.color}"></i>${line.color}</span></div></div>${pathNote(line)}${groups.lineHtml(line)}${sim.lineHtml(id)}${stopList(line)}`, line.color);
}

/** what a building is; medium density is known only from the second game, and drawn like the others */
const buildingKind = (p: any) => (/^Medium Residential/.test(p.icls ?? '') ? t('Medium-density housing') : L(p.cat));
const labelOf = (p: any, layer: string) => nameOf(p) || L(p.cls) || buildingKind(p) || (layer === 'busstop' ? t('Bus stop') : t('Dropped pin'));
function describe(f: MapGeoJSONFeature, lng: number, lat: number) {
  panelRefresh = () => describe(f, lng, lat); // units or language changed: redraw in place (line/toll panels set their own)
  const p = f.properties as any;
  const layer = f.layer.id;
  const geom = (f.geometry as any);
  const lot = lotOf(layer, p.id);
  panelPlace = { label: labelOf(p, layer), ll: geom.type === 'Point' ? geom.coordinates : [lng, lat], ...(lot && { lot: middle(lot) }) };
  if (layer === 'transit-line') return selectLine(p.line, false);
  if (layer === 'station' || layer === 'busstop') {
    const names = String(p.lines ?? p.name).split(' · ').filter(Boolean);
    // lines of one group are one line here
    const here = [...new Map(names.map((n) => {
      const l = state.city!.meta.lines.find((x) => x.name === n), g = l && pricing.groupOf(l.id);
      return [g ? `group ${g.at}` : n, { name: g?.name ?? n, l: g ? groups.linesOf(g.lines)[0] : l, at: !l ? '' : g ? `data-group="${g.at}"` : `data-line="${l.id}"` }] as const;
    })).values()];
    panel(head(layer === 'busstop' ? t('Bus stop') : p.name || t('{mode} station', { mode: modeName(p.poi) }), `${modeName(p.poi)} · ${names.length ? tn(here.length, '{n} line', '{n} lines') : t('No line stops here')}`, iconDataUrl(p.poi, p.color)) +
      `<div class="p-rows">${here.map(({ name, l }) => (`<div class="p-row"><span><i class="swatch" style="background:${l?.color ?? '#999'}"></i>${esc(name)}</span><span>${esc(l ? modeName(l.type) : '')}</span></div>`)).join('')}</div>${sim.arrivalsHtml(String(p.sids ?? '').split(',').filter(Boolean).map(Number))}` +
      `<div class="p-actions">${here.map(({ name, at }) => (at ? `<button class="pill" ${at}>${esc(t('Show {name}', { name }))}</button>` : '')).join('')}${!names.length ? '' : closeBtn({ kind: 'station', name: layer === 'station' ? p.name || undefined : undefined, at: fromLngLat(geom.coordinates[0], geom.coordinates[1]), scope: layer === 'busstop' ? 'road' : 'stretch', stops: ownStops(p, layer) })}</div>`, p.color);
    setSelection([{ type: 'Feature', geometry: geom, properties: {} }]);
    return;
  }
  if (layer === 'district-label') { showDistrict(p.name); return; }
  if (layer === 'park-label') { panel(head(p.name, L(p.poi) ?? t('Park area'), iconDataUrl(p.poi)) + `<div class="p-rows">${row('Type', L(p.poi))}${row('Position', coordText(lng, lat))}</div>${sim.parkHtml(Number(p.pid))}`, '#34a05a'); return; }
  if (layer === 'toll') { showToll(p); panelRefresh = () => showToll(p); return; }
  if (layer === 'poi') {
    // the label stands for its building (the main one of its asset): same selection and save rows as a click on it
    const n = Number(selectAsset(Number(p.id))?.properties.nparts);
    panel(head(p.name, L(p.poi) ?? t('Point of interest'), iconDataUrl(p.poi)) + `<div class="p-rows">${row('Buildings in asset', n > 1 ? n : null)}${row('Lot area', p.area ? fmtAreaSmall(p.area) : null)}${row('Position', coordText(lng, lat))}</div>${sim.buildingHtml(Number(p.id))}`);
    return;
  }
  describeRest(f, p, layer, geom, lng, lat);
}
/** the middle of a building's lot */
function middle(lot: { geometry: unknown }): [number, number] {
  const ring = (lot.geometry as any).coordinates[0].slice(1) as [number, number][];
  return [ring.reduce((s, q) => s + q[0], 0) / ring.length, ring.reduce((s, q) => s + q[1], 0) / ring.length];
}
function showToll(p: any) {
  {
    const roads = String(p.roads || '').split(' · ').filter(Boolean), types = String(p.roadTypes || '').split(' · ').filter(Boolean);
    panel(head(nameOf(p), t(p.boothKind), iconDataUrl('toll')) + `<div class="p-rows">${row('On road', roads[0] || types[0] || null)}${roads.length > 1 ? row('Also connects', roads.slice(1).join(', ')) : ''}${row('Road types', types.join(', '))}${row('Toll lanes', p.gates ? tn(p.gates, '{n} gate segment', '{n} gate segments') : t('none found'))}</div>${tollFeeEditor(+p.id, !!p.unconfirmed)}${p.unconfirmed ? `<p class="muted small" style="padding:0 22px 14px;margin:0">${t('These toll lanes have no booth building in the export (it may have been removed in game), so they may not charge. Directions still flag them.')}</p>` : ''}`, '#d9822b');
  }
}
function tollFeeEditor(id: number, unconfirmed: boolean) {
  const f = pricing.tollFee(id), def = pricing.ctx?.tollDefault ?? null;
  const ph = def !== null && !unconfirmed ? t('{fee} default', { fee: pricing.money(def) }) : t('Not set');
  return `<div class="p-fee"><div><b>${t('Toll fee')}</b><div class="muted small">${f.source === 'own' ? t('Set for this booth') : f.source === 'default' ? t('Using the city default') : t('Not in the export: add your own')}</div></div>${moneyField(pricing, `data-panel-booth="${id}" aria-label="${esc(t('Toll fee'))}"`, f.source === 'own' ? f.fee : null, ph)}</div>
    <div class="p-fee-foot"><button class="link-btn" data-open-pricing="tolls">${t('All toll fees & currency')}</button></div>`;
}
/** selects the building's asset as a whole (station halls, stadium stands…); returns the building's own lot */
function selectAsset(id: number) {
  const lots = state.city!.sources.lots.features as any[], lot = lots.find((x) => x.properties.id === id);
  const parts = Number(lot?.properties.nparts) > 1 ? lots.filter((x) => (x.properties.grp ?? x.properties.id) === lot.properties.grp) : lot ? [lot] : [];
  setSelection(parts.map((x) => ({ type: 'Feature', geometry: x.geometry, properties: {} })));
  return lot;
}
function describeRest(f: MapGeoJSONFeature, p: any, layer: string, geom: any, lng: number, lat: number) {
  if (layer.startsWith('building') || layer === 'lots') {
    const c = state.city!;
    const bld = c.sources.buildings.features.filter((x) => x.properties.id === p.id).at(-1) as any; // a tower comes after its base
    selectAsset(p.id);
    const level = /Level ?(\d)/.exec(p.icls ?? '')?.[1];
    panel(head(nameOf(p) || buildingKind(p) || t('Building'), buildingKind(p) ?? p.cat) + `<div class="p-rows">${row('District', p.district)}${row('This part', p.part ? p.asset : null)}${row('Buildings in asset', Number(p.nparts) > 1 ? p.nparts : null)}${p.named && !p.part ? row('Asset', p.asset) : ''}${row('Level', level)}${row('Lot area', p.area ? fmtAreaSmall(p.area) : null)}${row('Est. height', bld?.properties.h ? fmtHeight(bld.properties.h) : null)}</div>${sim.buildingHtml(Number(p.id))}`);
    return;
  }
  if (layer === 'water') { panel(head(t('Water'), t('Lake, river or sea')) + `<div class="p-rows">${row('Position', coordText(lng, lat))}</div>`, '#a2cdf3'); return; }
  // roads / rails
  if (f.source === 'roads' && p.id !== undefined && panelPlace) panelPlace.seg = Number(p.id); // directions start on this very road
  const name = p.name || L(p.cls) || p.type;
  let sel: any[] = [{ type: 'Feature', geometry: geom, properties: {} }];
  if (p.name) {
    const all = state.city!.sources.roads.features.filter((x) => x.properties.name === p.name) as any[];
    sel = all.map((x) => ({ type: 'Feature', geometry: x.geometry, properties: {} }));
  }
  setSelection(sel);
  const totalLen = p.name ? Math.round(sel.reduce((s, x) => s + lineLen(x.geometry.coordinates), 0)) : p.len;
  panel(head(name, (L(p.cls) ?? p.cls) + (p.brunnel === 'bridge' ? ' · ' + t('Bridge / elevated') : p.brunnel === 'tunnel' ? ' · ' + t('Tunnel') : '')) +
    `<div class="p-rows">${row(hasLanes() ? 'Road type' : 'Road class', p.type)}${row('District', p.district)}${row('Lanes', (p.driven ?? p.lanes) || null)}${row('Speed limit', p.speed ? fmtSpeed(p.speed) : null)}${row('Bike lane', p.bike ? t('Yes') : null)}${row('Carriageway', p.w ? fmtWidth(p.w) : null)}${row('One-way', p.oneway ? t('Yes') : null)}${row(p.name ? t('Total length') : t('Segment length'), totalLen ? panelLen(totalLen) : null)}${row('Elevation', p.z !== undefined ? fmtHeight(p.z) : null)}</div>${hasLanes() ? '' : `<p class="p-note">${esc(p.id !== undefined && sim.roadFact(Number(p.id)) ? t('Road class is from the .vellummap file, which has no lanes. The road type, lanes and speed limit below come from your save.') : t('Road class is from the .vellummap file; the drawn style also uses the road width. The file has no lanes, speed limits or one-way streets.'))}</p>`}${p.id !== undefined && !/rail|subway|monorail|tram|cablecar/.test(p.cls) ? sim.roadHtml(Number(p.id), !!p.oneway || !!sim.roadFact(Number(p.id))?.oneway) : ''}${p.id !== undefined && !['runway', 'taxiway', 'canal', 'ferry'].includes(p.cls) ? `<div class="p-actions">${closeBtn({ kind: /rail|subway|monorail|tram|cablecar/.test(p.cls) ? 'rail' : 'road', seg: Number(p.id) })}</div>` : ''}`);
}
/** The district shown as a soft region (estimated: no district shapes in the export), redrawn on theme changes. */
let glowDistrict: number | null = null;
function drawGlow() {
  const f = state.city?.districtField;
  if (glowDistrict === null || !f) return;
  showDistrictGlow(map, f, glowDistrict, state.mode === 'night' ? '#b7a6e8' : '#7d5fc4', state.mode === 'night');
}
function showDistrict(name: string) {
  panelRefresh = () => showDistrict(name);
  const c = state.city!;
  const dl = c.sources.places.features.find((f) => f.properties.kind === 'district' && f.properties.name === name);
  panelPlace = dl ? { label: name, ll: (dl.geometry as any).coordinates } : null;
  const areas = c.sources.districts.features.filter((f) => f.properties.name === name) as any[];
  setSelection([]);
  glowDistrict = dl ? Number(dl.properties.did) : null;
  drawGlow();
  let area = 0;
  for (const f of areas) area += Math.abs(ringAreaLL(f.geometry.coordinates[0]));
  const blds = c.sources.lots.features.filter((f) => f.properties.district === name);
  const by = (cat: string) => blds.filter((f) => String(f.properties.cat).startsWith(cat)).length;
  const stations = c.sources.places.features.filter((f) => f.properties.kind === 'station' && f.properties.name && areas.some((a) => inPoly((f.geometry as any).coordinates, a.geometry.coordinates))).map((f) => String(f.properties.name));
  const exact = !!c.meta.source?.exactDistricts, dp = dl?.properties ?? {};
  const about = (v: number | null) => (v ? (exact ? String(v) : '≈ ' + v) : null);
  const num = (v: unknown) => (typeof v === 'number' ? v.toLocaleString(locale()) : null);
  panel(head(name, exact ? t('District, from the game\'s district map') : t('District, estimated area')) + `<div class="p-rows">${row('Area', area ? (exact ? '' : '≈ ') + fmtAreaLarge(area) : null)}${row('Population', num(dp.pop))}${row('Homes', num(dp.homes))}${row('Jobs', num(dp.jobs))}${row('Specializations', dp.spec ? String(dp.spec) : null)}${row('Buildings', about(blds.length))}${row('Residential', about(by('residential')))}${row('Commercial / office', about(by('commercial') + by('office')))}${row('Industrial', about(by('industrial')))}${row('Stations', stations.join(', ') || null)}</div>
    <p class="p-note">${exact ? (c.meta.source?.format === 'cs2' || c.meta.source?.format === 'save' ? t('Boundaries come from the save itself.') : c.meta.source?.format === 'cmm' ? t('Boundaries come from the game itself (CSLModernMap export).') : t('Boundaries and figures come from the game itself (Vellum Bridge export).')) : t('The export has no district boundaries. This area is estimated from the district label and the transit stops that record it, so its edges and counts are approximate.')}</p>`, '#7d5fc4');
}
function ringAreaLL(r: [number, number][]) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const p = fromLngLat(r[i][0], r[i][1]), q = fromLngLat(r[j][0], r[j][1]); a += (q[0] - p[0]) * (q[1] + p[1]); } return a / 2; }
function inPoly(pt: [number, number], rings: [number, number][][]) {
  const inside = (r: [number, number][]) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { if ((r[i][1] > pt[1]) !== (r[j][1] > pt[1]) && pt[0] < ((r[j][0] - r[i][0]) * (pt[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; } return c; };
  return inside(rings[0]) && !rings.slice(1).some(inside);
}
/** "Close a road or station" button for a panel */
/** a named station's stops, so that closing it leaves another one of that name open */
const ownStops = (p: Record<string, unknown>, layer: string) => (layer === 'station' && p.name && p.sids ? String(p.sids).split(',').map(Number) : undefined);
function closeBtn(p: import('./closure').ClosurePick) {
  if (!canRoute()) return '';
  return `<button class="pill" data-close-pick="${esc(JSON.stringify(p))}"><svg viewBox="0 0 24 24" width="16" height="16"><path fill-rule="evenodd" d="${CLOSURE_ICON}"/></svg>${t('Close a road or station')}</button>`;
}
function lineLen(c: [number, number][]) { let l = 0; for (let i = 1; i < c.length; i++) { const a = fromLngLat(c[i - 1][0], c[i - 1][1]), b = fromLngLat(c[i][0], c[i][1]); l += Math.hypot(a[0] - b[0], a[1] - b[1]); } return l; }
/** road lengths in panels: metric exactly as before (2 decimals over 1 km), else feet/miles */
const panelLen = (m: number) => (imperial() ? fmtLength(m) : m > 1000 ? (m / 1000).toFixed(2) + ' km' : m + ' m');
function coordText(lng: number, lat: number) { const [x, z] = fromLngLat(lng, lat); return `x ${Math.round(x)}, z ${Math.round(z)}`; }

$('panelBody').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const cp = (t.closest('[data-close-pick]') as HTMLElement | null)?.dataset.closePick;
  if (cp) return needRouting(() => closure.open(JSON.parse(cp)))();
  const dd = (t.closest('[data-dir]') as HTMLElement | null)?.dataset.dir;
  if (dd && panelPlace) { const pl = panelPlace; return needRouting(() => { closePanel(); dd === 'to' ? dir.setTo(pl) : dir.setFrom(pl); })(); }
  const say = t.closest<HTMLElement>('[data-say]')?.dataset.say;
  if (say && panelPlace) return void commentOn(panelPlace, say === 'home');
  const id = (t.closest('[data-line]') as HTMLElement | null)?.dataset.line;
  if (id) return selectLine(+id, true);
  const group = t.closest<HTMLElement>('[data-group]')?.dataset.group;
  if (group) return selectGroup(+group, true);
  const fare = (t.closest('[data-edit-fare]') as HTMLElement | null)?.dataset.editFare;
  if (fare) return pricingEd.open('fares', { line: +fare });
  const tab = (t.closest('[data-open-pricing]') as HTMLElement | null)?.dataset.openPricing;
  if (tab) return pricingEd.open(tab as 'tolls');
  const stop = (t.closest('[data-stop]') as HTMLElement | null)?.dataset.stop;
  const called = stop ? state.city!.sources.places.features.filter((x) => x.properties.kind === 'station' && x.properties.name === stop) : [], of = (t.closest('[data-stop]') as HTMLElement | null)?.dataset.of;
  const f = called.find((x) => String(x.properties.lines).split(' · ').includes(of!)) ?? called[0];
  if (f) map.flyTo({ center: (f.geometry as any).coordinates, zoom: Math.max(map.getZoom(), 16), speed: 1.4 });
});

$('panelBody').addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.matches('[data-panel-booth]')) void pricing.setTollFee(+t.dataset.panelBooth!, parseMoney(pricing, t.value), 'panel');
});
$('panelBody').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target as HTMLElement).matches('[data-panel-booth]')) (e.target as HTMLInputElement).blur(); });

/** what a click there is about */
function featureAt(e: maplibregl.MapMouseEvent): MapGeoJSONFeature | undefined {
  const r = 6;
  const feats = map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: interactive() });
  // a model hides what is behind it, but for the names and symbols over it
  const model = feats.some((f) => f.layer.type === 'symbol') ? null : standing?.at(e.point.x, e.point.y) ?? null, lot = model !== null && state.city!.sources.lots.features.find((f) => f.properties!.id === model);
  if (lot) return { ...lot, layer: { id: 'lots' }, source: 'lots' } as unknown as MapGeoJSONFeature;
  // prefer symbols, then lines, then polygons
  const pri = (f: MapGeoJSONFeature) => INTERACTIVE.indexOf(f.layer.id);
  return feats.sort((a, b) => pri(a) - pri(b))[0];
}
const lotOf = (layer: string, id: unknown) => (/^(building|lots)/.test(layer) ? state.city!.sources.lots.features.find((x) => x.properties.id === id) : undefined);
/** the same for a comment: its name, and where it is; a road or line where it was clicked */
function placeAt(e: maplibregl.MapMouseEvent): import('./talk').Place | null {
  const f = featureAt(e), p = f?.properties as any, g = f?.geometry as any, layer = f?.layer.id ?? '';
  if (!f) { // bare ground gets a pin of its own, but only with "Add a place"
    const [x, z] = fromLngLat(e.lngLat.lng, e.lngLat.lat);
    return aim()!.pointing() && Math.max(Math.abs(x), Math.abs(z)) <= HALF ? { name: t('Pin'), x, z } : null;
  }
  const lot = lotOf(layer, p.id);
  const [x, z] = fromLngLat(...(lot ? middle(lot) : g.type === 'Point' ? g.coordinates as [number, number] : [e.lngLat.lng, e.lngLat.lat] as [number, number]));
  return { name: (layer === 'transit-line' && state.city!.meta.lines.find((l) => l.id === p.line)?.name) || labelOf(p, layer), x, z };
}
/** the same for "Move in": the building there, whatever else lies over it */
function homeAt(e: maplibregl.MapMouseEvent): import('./talk').Place | null {
  const f = map.queryRenderedFeatures(e.point, { layers: interactive().filter((l) => /^(building|lots)/.test(l)) })[0], id = standing?.at(e.point.x, e.point.y) ?? f?.properties.id;
  const lot = state.city!.sources.lots.features.find((x) => x.properties!.id === id);
  if (!lot) return null;
  const [x, z] = fromLngLat(...middle(lot));
  return { name: labelOf(lot.properties, 'lots'), x, z };
}
/** the pointer went down on the map while a comment was being written: the click that follows puts the place in it */
let caret = false;
map.getCanvasContainer().addEventListener('pointerdown', () => { caret = !isPhone() && !!talks?.typing(); }, true);
map.on('click', (e) => {
  if (!state.city || nav.isActive()) return;
  if (sketch.isActive()) { sketch.click(e, fromLngLat); return; }
  hideCtx(); markPin(0);
  if (street.click(e)) return;
  { const to = aim(); if (to && (caret || to.pointing())) { const home = to === talks && to.moving(), p = home ? homeAt(e) : placeAt(e); if (home && !p) toast(t('Zoom in and choose a building')); if (p) to.put(p); if (p || to.pointing()) return; } }
  { const n = sketch.hit(e); if (n) { openPin(n); return; } }
  if (realMap.isActive()) return;
  if (measure.isActive()) { measure.click(e); return; }
  if (reach.isActive()) { reach.click([e.lngLat.lng, e.lngLat.lat]); return; }
  if (discoveries.isActive()) return;
  if (closure.isActive()) { closurePickAt(e.point); return; }
  if (dir.isOpen()) { dir.mapClick([e.lngLat.lng, e.lngLat.lat], placeLabelAt(e.point), roadAt(e.point).seg); return; }
  if (sim.openPin(e.point)) return;
  if (sim.isOpen()) sim.close();
  const f = featureAt(e);
  if (f) describe(f, e.lngLat.lng, e.lngLat.lat); else closePanel();
});
let hoverRaf = 0;
map.on('mousemove', (e) => {
  sketch.move(e, fromLngLat);
  if (!state.city || hoverRaf || sketch.isActive() || measure.isActive() || reach.isActive()) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    const hit = map.queryRenderedFeatures(e.point, { layers: interactive().filter((l) => l !== 'lots' && l !== 'water') }).length > 0;
    map.getCanvas().style.cursor = hit ? 'pointer' : aim()?.pointing() ? 'crosshair' : '';
  });
});

// ------------------------------------------------------------------ pricing (user-supplied context)
const pricing = createContextStore();
const pricingEd = createContextEditor(pricing, {
  // on a phone the lower half is under the sheet
  flyTo: (x, z) => map.flyTo({ center: toLngLat(x, z), zoom: Math.max(map.getZoom(), 16.5), speed: 1.4, offset: [0, isPhone() ? -innerHeight / 4 : 0] }),
  toast,
  onOpen: () => { closeDrawer(); if (measure.isActive()) measure.close(); if (reach.isActive()) reach.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); },
});
const groups = createLineGroups({ store: pricing, lines: () => state.city?.meta.lines ?? [], redraw: () => panelRefresh?.(), raise: () => panelSheet.to('full'), show: (i) => selectGroup(i, true), line: (id) => { panelRefresh = () => selectLine(id, false); } });
groups.wire($('panelBody'));
pricing.on(() => { if (state.city && JSON.stringify(pricing.groups) !== grouped) renderDrawer(state.city); });
pricing.on((origin) => { if (origin !== 'panel' && !$('panel').hidden) panelRefresh?.(); });
$('pricingBtn').onclick = () => { closeDrawer(); pricingEd.open(); };

// ------------------------------------------------------------------ schematic transit map
const schem = createSchematic({
  worker, pricing,
  cityName: () => state.city?.meta.name ?? '',
  showStation: (p) => {
    const far = (x: SearchEntry) => Math.hypot(x.center[0] - p.ll[0], x.center[1] - p.ll[1]);
    const se = state.city?.search.filter((x) => x.kind === 'station' && x.name === p.label).sort((a, b) => far(a) - far(b))[0];
    if (se) choose(se); else map.flyTo({ center: p.ll, zoom: 16.5, speed: 1.6 });
  },
  showLine: (id, whole) => { const g = whole && pricing.groupOf(id); if (g) selectGroup(g.at, true); else selectLine(id, true); },
  directions: (from, to) => { if (!canRoute()) schem.close(); needRouting(() => dir.open({ from, to, mode: 'transit' }))(); },
  onOpen: () => { closeDrawer(); closePanel(); if (measure.isActive()) measure.close(); },
  onClose: () => {},
});
$('schemChip').onclick = () => schem.open();

// ------------------------------------------------------------------ directions
const dir = createDirections({
  approx: approxRoutes, savedLanes: () => sim.savedLanes(),
  map, worker, city: () => state.city, kindOf: (s) => kindOf(s),
  pricing, editPricing: (tab, focus) => pricingEd.open(tab, focus),
  showOnSchematic: (route) => schem.open({ route }),
  simTraffic: () => sim.hasTraffic(),
  simTrafficDir: () => sim.hasTrafficDir(),
  simulate: (r, to) => { if (!nav.start(r, to)) toast(t('This route is too short to simulate')); },
  simulating: () => nav.isActive(),
  onOpen: () => { closePanel(); sim.close(); if (measure.isActive()) measure.close(); if (reach.isActive()) reach.close(); discoveries.close(); closure.close(); $('topbar').hidden = true; document.body.classList.add('dir-open'); },
  onClose: () => { $('topbar').hidden = false; document.body.classList.remove('dir-open'); },
});
$('dirBtn').onclick = $('dirFab').onclick = needRouting(() => dir.open());
const nav = createNav({
  map, roadLabel: (cls) => L(cls),
  onOpen: () => { closePanel(); hideCtx(); $('layerPop').hidden = true; },
  onClose: () => {},
});

const measure = createMeasure(map, {
  onOpen: () => { sketch.stop(); closePanel(); sim.close(); pricingEd.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); discoveries.close(); closure.close(); },
});
$('measureBtn').onclick = () => measure.toggle();

const reach = createReach(map, {
  approx: approxRoutes, savedLanes: () => sim.savedLanes(),
  worker,
  land: () => state.city?.districtField ?? null,
  night: () => state.mode === 'night',
  traffic: () => dir.trafficOn(),
  onOpen: () => { closeDrawer(); closePanel(); sim.close(); pricingEd.close(); if (dir.isOpen()) dir.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); discoveries.close(); closure.close(); },
});
$('reachBtn').onclick = needRouting(() => { closeDrawer(); const c = map.getCenter(); reach.open([c.lng, c.lat]); });

const timelapse = createTimelapse(map, {
  worker, city: () => state.city, toast, openSave: () => sim.open(),
  dated: () => !secondGame(), // (Cities: Skylines II gives everything another id in each save: what is new can't be told)
  // not for somebody else's city or the sample: another city of the same name would do
  folder: () => LINK.test(location.pathname) || new URL(location.href).searchParams.has('sample') ? [] : folder.flatMap((m) => (m.get && cityOf(m.file) === state.city?.meta.name.normalize('NFC') ? [{ name: m.file, get: m.get }] : [])),
  onOpen: () => { realMap.close(); $('toast').hidden = true; leaveSatellite(); closeDrawer(); closePanel(); sim.close(); pricingEd.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); discoveries.close(); closure.close(); },
});
$('timelapseBtn').onclick = () => timelapse.open();
const realMap = createRealMap(map, {
  city: () => state.city, dark: () => state.mode === 'night', drawn: (id) => currentStyle.layers.find((l) => l.id === id), toast, whole: () => { fitCity(!$('cityPanel').hidden, 0); pointNorth(); },
  onOpen: () => { leaveSatellite(); void setReal(false); closeDrawer(); closePanel(); sim.close(); pricingEd.close(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); discoveries.close(); closure.close(); },
});
$('realBtn').onclick = () => realMap.open();

const discoveries = createDiscoveries(map, {
  onOpen: () => { sim.close(); closeDrawer(); closePanel(); hideCtx(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); closure.close(); },
});
$('discoverBtn').onclick = () => (discoveries.isActive() ? discoveries.close() : discoveries.open());

const closure = createClosure(map, {
  approx: approxRoutes, savedLanes: () => sim.savedLanes(),
  worker, toast,
  land: () => state.city?.districtField ?? null,
  night: () => state.mode === 'night',
  traffic: () => dir.trafficOn(),
  onOpen: () => { sim.close(); closeDrawer(); closePanel(); hideCtx(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); discoveries.close(); },
});
$('closureMenu').onclick = needRouting(() => closure.open());

const sim = createSim(map, {
  openMap: (f) => void openFile(f),
  worker, toast, city: () => state.city, groupName: (line) => pricing.groupOf(line)?.name,
  onRules: () => dir.rulesChanged(),
  // a save was loaded, replaced or cleared: panels, the cycling chip and layer follow it
  onData: () => { timelapse.reset(); /* the save may tell another order, or none */ turnArrows([]); street.newSave(); void setReal(false); satellite.reset(); leaveSatellite(); syncUi(); if (state.city) renderDrawer(state.city); if (!$('panel').hidden) panelRefresh?.(); cityRefresh?.(); },
  onLoaded: (f) => { if (state.recentId) void rememberSave(state.recentId, f.name, f); if (waits?.city === state.city) shareOpen({ id: waits!.id, go: false }); }, // the entry of the map it was loaded on
  context: async () => (state.city ? loadContext(state.city.meta.name) : null),
  onTrafficStyle: (s) => setTrafficStyle(s),
  onTrafficMode: (m) => setTrafficMode(m),
  // a stranger's file brings no prices: they would replace one's own for a city of the same name
  adoptContext: async (raw) => { if (!shared) await adoptContext(raw); },
  onPanelResize: () => panelSheet.refresh(),
  openPanel: (title, sub, body, refresh, low) => { panelPlace = null; setSelection([]); panelRefresh = refresh; panel(head(title, sub) + body); if (low) panelSheet.to('peek'); },
  closePanel: () => closePanel(),
  placeName: ({ properties: p }: { properties: any }) => nameOf(p) || buildingKind(p) || t('Building'),
  modeName,
  openPlace: (f, layer) => {
    const c = layer === 'lots' ? middle(f) : (f.geometry as any).coordinates as [number, number];
    describe({ ...f, layer: { id: layer }, source: layer === 'lots' ? 'lots' : 'places' } as unknown as MapGeoJSONFeature, c[0], c[1]);
    // the place in the part of the map its panel leaves free
    map.flyTo({ center: c, zoom: Math.max(map.getZoom(), layer === 'lots' ? 16.5 : 15), speed: 1.6, offset: isPhone() ? [0, -innerHeight * 0.2] : [200, 0] });
  },
  selectLine: (id) => selectLine(id, true),
  onOpen: () => { closeDrawer(); closePanel(); hideCtx(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); discoveries.close(); closure.close(); },
});
/** resolves once a save on its way is there, or has failed */
async function saveIn() { await finding; await sim.settled(); }
const secondGame = () => state.city?.meta.source?.format === 'cs2';
$('issuesLink').addEventListener('click', (e) => { (e.currentTarget as HTMLAnchorElement).href = secondGame() ? cs2Issue() : 'https://github.com/hjun1052/skyline-map/issues/new/choose'; });
const street = createStreet(map, $('streetBtn'), {
  secondGame,
  worker, toast, city: () => state.city?.meta.name ?? null, saved: saveIn, saveDate: () => sim.saveDate(), openSave: () => sim.pick(), onModels: () => { satellite.reset(); leaveSatellite(); },
  onSaves: (l, quiet = false) => { if (atGallery() && !quiet && !state.city) goHome(); void showSaves(l, quiet); },
  atStart: () => !$('welcome').hidden, onMaps: (maps, quiet) => { if (atGallery() && !quiet) goHome(); void showSteamMaps(maps, quiet); },
  onGuide: () => guide.showModal(), onMapless: (none) => { if (none !== mapless) { mapless = none; void renderMine(); } },
  onOpen: () => { sim.close(); closeDrawer(); closePanel(); hideCtx(); if (dir.isOpen()) dir.close(); if (reach.isActive()) reach.close(); if (measure.isActive()) measure.close(); if (timelapse.isActive()) timelapse.close(); realMap.close(); discoveries.close(); closure.close(); },
});
const satellite = createSatellite(map, { able: () => street.able(t('Satellite')), scene: async () => { const s = await street.scene(); if (!s) street.explain(t('Satellite')); return s; }, busy: street.isOpen, onHour: () => syncStanding(), toast });
const baseLayers = new Set((currentStyle.layers as LayerSpecification[]).map((l) => l.id).filter((id) => id !== 'contours')), lifted = new Map<string, string | undefined>();
/** what lies over the map's areas (traffic, contours, travel times) goes over the satellite pictures too */
function lift() { if (state.mode === 'satellite' || lifted.size) liftOverlays(map, baseLayers, state.mode === 'satellite', lifted); }
map.on('styledata', lift);
let standingAsked = 0;
/** puts the models on the map, or takes them off; false when that isn't possible here (the reason was said) or something else was chosen meanwhile */
async function setReal(on: boolean): Promise<boolean> {
  const mine = ++standingAsked;
  if (!on) { if (standing) { if (map.getLayer('standing')) map.removeLayer('standing'); standing = null; satellite.stand(null); syncUi(); } return true; }
  if (standing) return true;
  await saveIn();
  if (mine !== standingAsked || !await street.able(t('Real models'))) return false;
  const [s, mod] = await Promise.all([street.scene(), import('./street/standing')]);
  if (mine !== standingAsked) return false;
  if (!s) { street.explain(t('Real models')); return false; }
  standing = new mod.Standing(s, new Set(state.city!.sources.buildings.features.map((f) => f.properties!.id as number)), standingLook());
  const order = map.getLayersOrder(); map.addLayer(standing, order.slice(order.indexOf('satellite') + 1).find((l) => map.getLayer(l)?.type === 'symbol'));
  syncStanding(); syncUi();
  return true;
}
const standingLook = () => ({ hour: state.mode === 'satellite' ? satellite.hour : null, night: state.mode === 'night', lift: state.terrain3d ? groundOfMap : null });
const groundOfMap = (x: number, z: number) => (elevationAt(x, z) ?? 0) * TERRAIN;
/** the light and the ground follow the map; from far away, where there are no models, the pictures show the buildings themselves */
function syncStanding() {
  standing?.set(standingLook());
  satellite.stand(standing && state.mode === 'satellite' && map.getZoom() >= 15 ? standing : null);
}
map.on('zoomend', syncStanding);
map.on('webglcontextlost', () => void setReal(false));
let wanted: Mode | null = null;
async function setMode(m: Mode) {
  wanted = m;
  if (m === 'satellite') { await saveIn(); if (wanted !== m || state.mode === m || !await satellite.enter()) return; } else satellite.off();
  state.mode = m; applyStyle(); syncStanding();
}
function leaveSatellite() { if (state.mode === 'satellite') void setMode('map'); }
$('openSave').onclick = () => sim.pick();
$('simChip').onclick = () => sim.toggle();
/** What a click while closing picks: a station, a railway, or a road (nearest of each in a small box). */
function closurePickAt(pt: { x: number; y: number }) {
  const r = 8, box: [[number, number], [number, number]] = [[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]];
  const layers = (ids: string[]) => ids.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
  // stations first (small targets on top of track), then whatever is drawn on top
  const st = map.queryRenderedFeatures(box, { layers: layers(['station', 'busstop']) })[0];
  if (st) { const c = (st.geometry as any).coordinates as [number, number]; return closure.pick({ kind: 'station', name: st.layer.id === 'station' ? (st.properties.name || undefined) : undefined, at: fromLngLat(c[0], c[1]), scope: st.layer.id === 'busstop' ? 'road' : 'stretch', stops: ownStops(st.properties, st.layer.id) }); }
  const RAIL = ['ground-rail', 'bridge-rail', 'tunnel-rail', 'ground-subway', 'bridge-subway', 'ground-tram', 'bridge-tram', 'tunnel-tram'];
  // a drawn transit line is also the only way to reach metro tunnels (they aren't drawn): it closes the track under it
  for (const f of map.queryRenderedFeatures(box, { layers: layers([...RAIL, 'transit-line', 'bridge-fill', 'road-fill', 'tunnel-fill']) })) {
    if (f.layer.id === 'transit-line') { if (f.properties.seg !== undefined && !['bus', 'tour'].includes(String(f.properties.mode))) return closure.pick({ kind: 'rail', seg: Number(f.properties.seg) }); continue; }
    if (f.properties.id !== undefined) return closure.pick({ kind: RAIL.includes(f.layer.id) ? 'rail' : 'road', seg: Number(f.properties.id) });
  }
}

/** the road segment drawn on top at a point (what a click there would pick), so directions start or end on the
 *  road the user clicked even where roads overlap (issue #16); the router uses it for motorways, ramps and highways */
function roadAt(pt: { x: number; y: number }): { seg?: number } {
  const layers = ['bridge-fill', 'road-fill', 'tunnel-fill'].filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');
  const f = map.queryRenderedFeatures([[pt.x - 3, pt.y - 3], [pt.x + 3, pt.y + 3]], { layers })[0];
  return f?.properties.id !== undefined ? { seg: Number(f.properties.id) } : {};
}
/** Name of whatever labelled thing is under a screen point, else a generic pin label. */
function placeLabelAt(pt: { x: number; y: number }): string {
  const order = ['station', 'poi', 'park-label', 'building', 'lots'];
  const f = map.queryRenderedFeatures([[pt.x - 10, pt.y - 10], [pt.x + 10, pt.y + 10]], { layers: order.filter((l) => map.getLayer(l)) })
    .filter((x) => x.properties.name && (!x.layer.id.match(/^(building|lots)$/) || x.properties.named))
    .sort((a, b) => order.indexOf(a.layer.id) - order.indexOf(b.layer.id))[0];
  return f ? nameOf(f.properties as any) : t('Dropped pin');
}

// right-click menu (Google's "Directions from / to here")
const ctx = document.createElement('div');
ctx.id = 'ctxMenu'; ctx.className = 'card'; ctx.hidden = true;
document.body.appendChild(ctx);
let ctxPlace: { label: string; ll: [number, number]; seg?: number } | null = null;
function hideCtx() { ctx.hidden = true; }
map.on('contextmenu', (e) => {
  if (!state.city || nav.isActive() || realMap.isActive()) return;
  e.preventDefault();
  if (sketch.isActive()) return; // a slow tap
  ctxPlace = { label: placeLabelAt(e.point), ll: [e.lngLat.lng, e.lngLat.lat], ...roadAt(e.point) };
  const [x, z] = fromLngLat(e.lngLat.lng, e.lngLat.lat);
  ctx.innerHTML = `<div class="ctx-title">${esc(ctxPlace.label === t('Dropped pin') ? `x ${Math.round(x)}, z ${Math.round(z)}` : ctxPlace.label)}</div>
    ${canRoute() ? `<button data-c="from">${t('Directions from here')}</button>${dir.canAddStop() ? `<button data-c="stop">${t('Add stop here')}</button>` : ''}<button data-c="to">${t('Directions to here')}</button>` : ''}<button data-c="measure">${t('Measure distance')}</button>${canRoute() ? `<button data-c="reach">${t('Travel range from here')}</button>` : ''}${sim.saveDate() !== null && !isPhone() ? `<button data-c="street">${t('Street view here')}</button>` : ''}`;
  const r = map.getContainer().getBoundingClientRect();
  ctx.style.left = Math.min(e.point.x + r.left, innerWidth - 230) + 'px';
  ctx.style.top = Math.min(e.point.y + r.top, innerHeight - 210) + 'px';
  ctx.hidden = false;
});
ctx.addEventListener('click', (e) => {
  const c = ((e.target as HTMLElement).closest('[data-c]') as HTMLElement | null)?.dataset.c;
  if (!c || !ctxPlace) return;
  hideCtx();
  if (c === 'measure') return measure.open(ctxPlace.ll);
  if (c === 'reach') return reach.open(ctxPlace.ll);
  if (c === 'street') return void street.enter(ctxPlace.ll);
  if (c === 'stop') { dir.addStop(ctxPlace); return; }
  c === 'from' ? dir.setFrom(ctxPlace) : dir.setTo(ctxPlace);
});
map.on('movestart', hideCtx);

// ------------------------------------------------------------------ search
const KIND_ORDER: Record<string, number> = { district: 0, station: 1, park: 2, line: 3, road: 4, poi: 5 };
let results: SearchEntry[] = [];
let active = -1;
const searchInput = $('search') as HTMLInputElement;
/** what something found in search is, in words */
const kindOf = (s: SearchEntry) => s.kind === 'station' ? t('{mode} station', { mode: modeName(s.sub) }) : s.kind === 'district' ? t('District') : s.kind === 'road' ? t(s.sub) : s.kind === 'line' ? t('{mode} line', { mode: modeName(s.sub) }) : s.kind === 'park' ? (s.sub === 'Generic' ? t('Park') : L(s.sub.toLowerCase()) ?? s.sub.replace(/([a-z])([A-Z])/g, '$1 $2')) : L(s.sub) ?? s.sub;
function runSearch() {
  const q = searchInput.value.trim().toLowerCase();
  $('searchClear').hidden = !q;
  const box = $('results');
  if (!q || !state.city) { results = []; active = -1; $('searchbox').classList.remove('open'); return; }
  const scored: [number, SearchEntry][] = [];
  const seen = new Set<string>();
  for (const s of [...groupRows().map((g, i): SearchEntry => ({ name: g.name, kind: 'line', sub: g.type, center: [0, 0], zoom: 15, group: i })), ...state.city.search]) {
    const n = s.name.toLowerCase();
    const i = n.indexOf(q);
    if (i < 0 && !kindOf(s).toLowerCase().includes(q)) continue; // "park" finds the parks, whatever they are called
    const key = s.kind + s.name + (s.kind === 'station' ? s.center : ''); // two stations can have one name
    if (seen.has(key)) continue;
    seen.add(key);
    scored.push([(i === 0 ? 0 : i > 0 ? 10 : 30) + (KIND_ORDER[s.kind] ?? 5) * 2 + n.length / 100, s]);
  }
  scored.sort((a, b) => a[0] - b[0]);
  results = scored.slice(0, 12).map((x) => x[1]);
  active = results.length ? 0 : -1;
  const hl = (name: string) => { const i = name.toLowerCase().indexOf(q); return i < 0 ? esc(name) : esc(name.slice(0, i)) + '<mark>' + esc(name.slice(i, i + q.length)) + '</mark>' + esc(name.slice(i + q.length)); };
  const pin = '<svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 0-7 7c0 5.3 7 13 7 13s7-7.7 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>';
  const road = '<svg viewBox="0 0 24 24"><path d="M11 4h2v3h-2zm0 6h2v4h-2zm0 7h2v3h-2zM4 20 8 4h2L6.5 20zm16 0h-2.5L14 4h2z"/></svg>';
  box.innerHTML = results.length ? results.map((s, i) => {
    const line = s.group !== undefined ? groupRows()[s.group] : s.kind === 'line' ? state.city!.meta.lines.find((l) => l.name === s.name) : null;
    const icon = s.kind === 'station' ? `<img src="${iconDataUrl(s.sub)}" alt="">` : s.kind === 'poi' ? `<img src="${iconDataUrl(s.sub)}" alt="">` : s.kind === 'park' ? `<img src="${iconDataUrl(/Nature/.test(s.sub) ? 'nature' : /Airport/.test(s.sub) ? 'airport' : 'park')}" alt="">` : line ? `<img src="${iconDataUrl(line.type, line.color)}" alt="">` : `<span class="ricon">${s.kind === 'road' ? road : pin}</span>`;
    return `<div class="result${i === active ? ' active' : ''}" data-i="${i}" role="option">${icon}<div style="min-width:0"><div class="rname">${hl(s.name)}</div><div class="rsub">${esc(kindOf(s))}</div></div></div>`;
  }).join('') : `<div class="result-empty">${esc(t('No results for “{q}”', { q: searchInput.value }))}</div>`;
  $('searchbox').classList.add('open');
}
/** A whole road picked in search: every segment selected, with its total length. Redraws in place (units, language). */
function showSearchedRoad(name: string) {
  const all = state.city!.sources.roads.features.filter((x) => x.properties.name === name) as any[];
  setSelection(all.map((x) => ({ type: 'Feature', geometry: x.geometry, properties: {} })));
  const f = all[0];
  if (!f) return;
  panelRefresh = () => showSearchedRoad(name);
  const p = f.properties;
  const len = Math.round(all.reduce((t, x) => t + lineLen(x.geometry.coordinates), 0));
  const line = f.geometry.coordinates; panelPlace = { label: name, ll: line[line.length >> 1], seg: Number(p.id) };
  panel(head(name, L(p.cls) ?? t('Road')) + `<div class="p-rows">${row('Road type', p.type)}${row('Total length', panelLen(len))}${row('Segments', all.length)}</div>`);
}
/** the layer that a place found by search is drawn in */
const LABEL: Record<string, string> = { poi: 'poi', station: 'station', park: 'park-label' };
function choose(s: SearchEntry) {
  $('searchbox').classList.remove('open');
  searchInput.value = s.name; searchInput.blur();
  // the panel opens where these cards are; a tool in use keeps its place, and the map just goes there
  sim.close(); discoveries.close();
  const tool = measure.isActive() || reach.isActive() || closure.isActive();
  if (s.group !== undefined) { if (!tool) selectGroup(s.group, true); return; }
  if (s.kind === 'line' && !tool) { const l = state.city!.meta.lines.find((x) => x.name === s.name); if (l) return selectLine(l.id, true); }
  const go = () => { if (s.bbox) map.fitBounds([[s.bbox[0], s.bbox[1]], [s.bbox[2], s.bbox[3]]], { padding: { top: 100, bottom: 60, left: innerWidth > 700 ? 420 : 40, right: 60 }, maxZoom: 16.5 }); else map.flyTo({ center: s.center, zoom: s.zoom, speed: 1.6 }); };
  if (tool || s.kind === 'road') { go(); if (!tool) showSearchedRoad(s.name); }
  else {
    map.stop(); // the end of a movement still going on isn't this one's
    map.once('moveend', () => {
      const pt = map.project(s.center);
      // its own place, found by position: its label may be hidden behind another one, or not drawn yet
      const poi = LABEL[s.kind] && state.city?.sources.places.features.find((x) => x.properties.kind === s.kind && x.properties.name === s.name && String((x.geometry as any).coordinates) === String(s.center));
      const f = poi ? { ...poi, layer: { id: LABEL[s.kind] }, source: 'places' } as unknown as MapGeoJSONFeature : map.queryRenderedFeatures([[pt.x - 20, pt.y - 20], [pt.x + 20, pt.y + 20]], { layers: ['district-label', 'park-label', 'poi', 'station'].filter((l) => map.getLayer(l)) }).find((x) => x.properties.name === s.name);
      if (s.kind === 'district') showDistrict(s.name);
      else if (f) describe(f, s.center[0], s.center[1]);
      else { panelPlace = { label: s.name, ll: s.center }; panel(head(s.name, s.kind === 'district' ? t('District') : L(s.sub) ?? s.sub)); }
    });
    go(); // after the listener: with reduced motion the map is there at once
  }
}
searchInput.addEventListener('input', runSearch);
searchInput.addEventListener('focus', runSearch);
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!results.length) return; active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length; $('results').querySelectorAll('.result').forEach((el, i) => el.classList.toggle('active', i === active)); }
  else if (e.key === 'Enter' && active >= 0) choose(results[active]);
  else if (e.key === 'Escape') { $('searchbox').classList.remove('open'); searchInput.blur(); }
});
$('results').addEventListener('mousedown', (e) => { const el = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null; if (el) { e.preventDefault(); choose(results[+el.dataset.i!]); } });
searchInput.addEventListener('blur', () => setTimeout(() => $('searchbox').classList.remove('open'), 120));
$('searchClear').onclick = () => { searchInput.value = ''; runSearch(); searchInput.focus(); closePanel(); };
window.addEventListener('keydown', (e) => {
  if (e.key === '/' && !(e.target as HTMLElement).closest?.('input, textarea, select') && state.city) { e.preventDefault(); searchInput.focus(); }
  if (e.key === 'Escape') {
    if (document.querySelector('dialog[open], .news-pop')) return; // it closes itself, and only itself
    if (closeStartMenu()) return;
    // the start screen reopened over a map: Esc goes back to it (not while a map is loading)
    if (!$('welcome').hidden && state.city && $('loading').hidden) { closeStart(); return; }
    if (sketch.isActive()) { sketch.stop(); return; }
    if (aim()?.pointing()) { aim()!.stop(); return; }
    if ($('panel').hidden) leaveCity();
    closePanel(); closeDrawer(); hideCtx(); $('layerPop').hidden = true; showTools(false);
    // tool panels close too when focus is on the map (their own Esc handling covers focus inside them); not while
    // navigating (nav has its own Esc) or typing
    if (!document.body.classList.contains('nav-on') && !(document.activeElement instanceof HTMLInputElement)) {
      if (closure.isActive()) closure.close();
      if (reach.isActive()) reach.close();
      realMap.close();
      if (sim.isOpen()) sim.close();
      discoveries.close();
    }
  }
});

// ------------------------------------------------------------------ chips, layers, controls
function syncUi() {
  document.querySelectorAll<HTMLInputElement>('#layerPop [data-opt]').forEach((c) => {
    const k = c.dataset.opt as keyof typeof state.opts;
    c.disabled = k === 'contours' && state.mode === 'terrain'; // part of that map
    c.checked = !!state.opts[k] || c.disabled;
    if (k === 'cycling') { c.closest('label')!.classList.toggle('off', !canCycle()); c.setAttribute('aria-disabled', String(!canCycle())); }
  });
  document.querySelectorAll<HTMLElement>('.layer-opt').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  $('layerThumb').className = 'thumb ' + (state.mode === 'night' ? 't-map' : state.mode === 'terrain' ? 't-map' : 't-terrain');
  ($('opt3dTerrain') as HTMLInputElement).checked = state.terrain3d;
  // traffic comes from a save: without one the switch explains where to get it
  const traffic = sim.hasTraffic(), box = $('optTraffic') as HTMLInputElement;
  box.checked = traffic && sim.trafficShown(); $('optTrafficRow').classList.toggle('off', !traffic); box.setAttribute('aria-disabled', String(!traffic)); $('optTrafficHint').hidden = traffic;
  // display mode, under the switch while traffic is shown; a save without directions says it shows the combined value
  $('optTrafficMode').hidden = !box.checked;
  document.querySelectorAll<HTMLElement>('#optTrafficMode [data-tmode]').forEach((b) => { const on = b.dataset.tmode === trafficMode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  ($('optTrafficSimple') as HTMLInputElement).checked = trafficStyle === 'simple';
  $('optTrafficModeCombined').hidden = trafficMode !== 'combined';
  const dirHint = $('optTrafficModeDirectional');
  dirHint.hidden = trafficMode !== 'directional';
  dirHint.textContent = sim.hasTrafficDir() ? secondGame() ? t('Zoomed in, each side of a two-way road has its own colour.') : t("Estimated per direction where your save's vehicles show it; other roads keep the combined value.") : t("This save can't tell the directions apart, so each road shows the combined value.");
  const tilted = map.getPitch() > 5, view = standing ? 'real' : tilted ? 'boxes' : 'flat';
  $('tilt').classList.toggle('on', tilted);
  document.querySelectorAll<HTMLElement>('#tiltPop [data-view]').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
}
mouseScrollRows(); // chip and tab rows: mouse drag (and the wheel over the top chips and transit modes) scroll them sideways (#34)
const toolPop = $('toolPop'), toolsBtn = $('toolsBtn');
function showTools(on: boolean) {
  toolPop.hidden = !on; toolsBtn.setAttribute('aria-expanded', String(on));
  if (!on) return;
  toolPop.style.left = Math.max(12, Math.min(toolsBtn.getBoundingClientRect().left, innerWidth - toolPop.offsetWidth - 12)) + 'px';
  toolPop.querySelector('button')!.focus({ preventScroll: true });
}
// its button opens and closes it; a tool chosen, or a click elsewhere, closes it
document.addEventListener('click', (e) => { const on = toolPop.hidden && toolsBtn.contains(e.target as Node); if (on || !toolPop.hidden) showTools(on); });
toolPop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); showTools(false); toolsBtn.focus(); } });
$('layerPop').addEventListener('change', (e) => {
  const c = e.target as HTMLInputElement, k = c.dataset.opt as keyof typeof state.opts | undefined;
  if (!k) return;
  if (k === 'cycling' && !canCycle()) { c.checked = false; $('layerPop').hidden = true; return needLanes(() => {})(); } // bike lanes are lane data (a .vellummap gets them from a matched save)
  (state.opts as any)[k] = c.checked;
  if (k === 'bus' && state.opts.bus) state.opts.transit = true;
  if (k === 'transit' && !state.opts.transit) state.opts.bus = false;
  applyStyle();
  if (k === 'cycling' && state.opts.cycling && !hasLanes()) cyclingNote();
});
$('layerBtn').onclick = () => { syncUi(); $('layerPop').hidden = !$('layerPop').hidden; };
document.addEventListener('click', (e) => { if (!$('layerSwitch').contains(e.target as Node)) $('layerPop').hidden = true; });
document.querySelectorAll<HTMLElement>('.layer-opt').forEach((b) => (b.onclick = () => void setMode(b.dataset.mode as Mode)));
$('opt3dTerrain').onchange = (e) => { state.terrain3d = (e.target as HTMLInputElement).checked; set3dTerrain(); };
// traffic display mode (Layers): the game's value per road by default; per direction is an opt-in estimate
sim.setTrafficMode(trafficMode);
sim.setTrafficStyle(trafficStyle);
$('optTrafficSimple').onchange = (e) => setTrafficStyle((e.target as HTMLInputElement).checked ? 'simple' : 'gradient');
/** the traffic layer's colours: from the Layers menu or the simulation panel, remembered for next time */
function setTrafficStyle(s: TrafficStyle) {
  trafficStyle = s;
  try { localStorage.setItem(TRAFFIC_STYLE, s); } catch { /* storage blocked: this visit only */ }
  sim.setTrafficStyle(s); syncUi();
}
$('optTrafficMode').addEventListener('click', (e) => {
  const m = ((e.target as HTMLElement).closest('[data-tmode]') as HTMLElement | null)?.dataset.tmode as TrafficMode | undefined;
  if (m && m !== trafficMode) setTrafficMode(m);
});
/** traffic for each direction on its own or together: from the Layers menu or the City data panel */
function setTrafficMode(m: TrafficMode) {
  trafficMode = m;
  try { localStorage.setItem(TRAFFIC_MODE, m); } catch { /* storage blocked: this visit only */ }
  sim.setTrafficMode(m); syncUi();
  if (!$('panel').hidden) panelRefresh?.(); // a road panel open shows the directions or not
}
$('optTraffic').onchange = (e) => {
  const box = e.target as HTMLInputElement;
  if (!sim.hasTraffic()) { box.checked = false; $('layerPop').hidden = true; sim.open(); return; } // no save yet: open where it is added
  sim.showTraffic(box.checked); syncUi();
};
/** how much steeper the 3D terrain is than the game's */
const TERRAIN = 1.2;
function set3dTerrain() {
  map.setTerrain(state.terrain3d ? { source: 'dem', exaggeration: TERRAIN } : null);
  if (state.terrain3d && map.getPitch() < 30) map.easeTo({ pitch: 60, duration: 800 });
  syncStanding(); syncUi();
}
$('zoomIn').onclick = () => map.zoomIn();
$('zoomOut').onclick = () => map.zoomOut();
// whatever is shown whole (a city, a route, a line) is shown with the city's own north at the top
const fit = map.fitBounds.bind(map);
map.fitBounds = (b, o, e) => fit(b, { bearing: getNorth(), ...o }, e);
/** what the compass shows and goes to: the city's north, on the real map the real one */
const upright = () => (realMap.isActive() ? realMap.north() : getNorth());
const northern = createNorth(map, {
  city: () => state.city, upright, original: () => pricing.givenNorth, paint: (id, prop) => (currentStyle.layers.find((l) => l.id === id) as any)?.paint?.[prop],
  set: (deg, done) => {
    setNorth(deg); pointNorth(); northern.sync();
    if (!done) { map.jumpTo({ bearing: deg }); return; }
    fitCity(!$('cityPanel').hidden, null); // how far it can be moved: first, as this stops a turn under way
    map.easeTo({ bearing: deg });
    if (deg !== pricing.north) void pricing.setNorth(deg);
  },
});
/** the north this city has, as its owner or the reader set it. `opening`: the map is about to be fitted to it anyway */
let saidNorth = 0;
function followNorth(opening = false) {
  const deg = pricing.north;
  if (deg !== getNorth()) { setNorth(deg); if (!opening) fitCity(!$('cityPanel').hidden, whole ? 0 : null); }
  pointNorth(); northern.sync();
  if (deg === saidNorth) return;
  saidNorth = deg; worker.postMessage({ type: 'north', north: deg });
  if (opening) return;
  // "Head north" and "Heading north" are said by it
  dir.relang(); sim.relang(); closure.refresh(); panelRefresh?.();
}
pricing.on(() => followNorth());
// how the city stands up: a menu, as there is more than on and off
const tiltPop = $('tiltPop'), closeTilt = () => { tiltPop.hidden = true; $('tilt').setAttribute('aria-expanded', 'false'); };
$('tilt').onclick = () => { if (!tiltPop.hidden) return closeTilt(); syncUi(); tiltPop.hidden = false; $('tilt').setAttribute('aria-expanded', 'true'); tiltPop.querySelector<HTMLElement>('.on')?.focus({ preventScroll: true }); };
document.addEventListener('click', (e) => { if (!tiltPop.contains(e.target as Node) && !$('tilt').contains(e.target as Node)) closeTilt(); });
tiltPop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTilt(); $('tilt').focus(); } });
tiltPop.addEventListener('click', async (e) => {
  const v = (e.target as HTMLElement).closest<HTMLElement>('[data-view]')?.dataset.view;
  if (!v) return;
  closeTilt();
  if (!await setReal(v === 'real')) return;
  if (v === 'flat' ? map.getPitch() > 0 : map.getPitch() < 30 || map.getZoom() < 15.2) map.easeTo({ pitch: v === 'flat' ? 0 : 55, ...(v === 'real' && map.getZoom() < 15.2 ? { zoom: 15.6 } : {}), duration: 700 });
});
// Google-style: the compass only shows once the map is turned or tilted (phones)
const syncNorth = () => document.body.classList.toggle('north-up', Math.abs(((map.getBearing() - upright() + 540) % 360) - 180) < 0.5 && map.getPitch() < 1);
const pointNorth = () => { ($('compassIcon') as unknown as SVGElement).style.transform = `rotate(${upright() - map.getBearing()}deg)`; syncNorth(); };
map.on('rotate', pointNorth);
map.on('pitch', syncNorth);
syncNorth();
// phones: attribution starts collapsed to its (i) button
map.once('load', () => { if (isPhone()) document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); });
map.on('pitchend', syncUi);
// Google-style: footprints stay flat top-down, extrude once the camera tilts
let extruded: boolean | null = null;
function updateExtrusion() {
  const want = state.opts.buildings3d && state.mode !== 'satellite' && (map.getPitch() > 8 || state.terrain3d);
  if (want === extruded || !map.getLayer('building-3d')) return;
  extruded = want;
  map.setLayoutProperty('building-3d', 'visibility', want ? 'visible' : 'none');
}
map.on('pitch', updateExtrusion);

let toastT = 0;
/** lane data in the file itself: bike lanes, save files and lane facts need it (.vellummap has none) */
function hasLanes() { return state.city?.meta.source?.lanes !== false; }
/** routing runs on lanes estimated from road types (.vellummap): every route, area and closure result is approximate */
function approxRoutes() { return !!state.city?.meta.source?.approxRoutes; }
/** directions, travel-time areas and closures: on with the file's lanes, or approximately with estimated ones */
function canRoute() { return hasLanes() || approxRoutes(); }
/** the cycling layer: the file's bike lanes, or on a .vellummap those of the roads a matched save names */
function canCycle() { return hasLanes() || sim.bikeShare() !== null; }
/** .vellummap: which roads the cycling layer can show */
function cyclingNote() {
  const s = sim.bikeShare();
  if (s !== null) toast(s >= 1 ? t('Bike lanes from your save.') : t('Bike lanes are known for {pct}% of the roads. Others may have them too.', { pct: Math.floor(100 * s) }));
}
/** run `f`, or, on a map without lanes, explain why it is off */
function needLanes(f: () => unknown) { return () => { if (hasLanes()) return void f(); closeDrawer(); explainNoLanes(true); }; }
function needRouting(f: () => unknown) { return () => { if (canRoute()) return void f(); closeDrawer(); explainNoLanes(); }; }
function explainNoLanes(laneFeature = false) {
  panelPlace = null;
  const saved = sim.savedLanes();
  panel(approxRoutes()
    ? head(laneFeature ? t('This needs a .cslmap export or a save') : saved !== null ? t('Directions use lanes from your save') : t('Directions on this map are approximate'), '.vellummap') + `<p class="p-note">${esc(saved !== null && saved >= 1
      ? t("Lanes, one-way streets and bike lanes come from the save you added. Routes can differ a little from the game.")
      : saved !== null
      ? t("Lanes, one-way streets and bike lanes come from your save on {pct}% of the roads. The rest are estimated, so routes and times may be a little off.", { pct: Math.floor(100 * saved) })
      : t("This map file has no lane data, so routes and times are estimates and may go the wrong way down a one-way street. Add the save (.crp) this map was made from for its real lanes, one-way streets and bike lanes. For all lane data, open a .cslmap file of the same city."))}</p>`
    : head(t('Directions are off for this map'), '.vellummap') + `<p class="p-note">${esc(t("This map file has no lane data, so routes can't be worked out. For directions and the bike map, open a .cslmap file of the same city."))}</p>`);
}
$('cityInfo').addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-why-no-route]')) { closeDrawer(); explainNoLanes(); } else if ((e.target as HTMLElement).closest('[data-read-types]')) void readTypes(); });
/** a line at the bottom; with a link it stays longer, and can be closed */
// A part of the page that is fetched when it is first used isn't there: usually because a newer version went live since the page was opened.
// Said after whoever asked for the part has said that it failed
window.addEventListener('vite:preloadError', () => setTimeout(() => toast(t('Part of the page could not be loaded. There may be a new version: reload the page.'), { label: t('Reload'), href: '', go: () => location.reload() })));
function toast(msg: string, link?: { label: string; href: string; go?: () => void }) {
  const el = $('toast'), hide = () => (el.hidden = true);
  const text = document.createElement('span'); text.textContent = msg;
  el.replaceChildren(text); el.classList.toggle('has-link', !!link);
  if (link) {
    const a = document.createElement('a'), x = document.createElement('button');
    a.textContent = link.label; a.href = link.href; a.target = '_blank'; a.rel = 'noopener'; a.onclick = (e) => { hide(); if (link.go) { e.preventDefault(); link.go(); } };
    x.textContent = '×'; x.type = 'button'; x.ariaLabel = t('Close'); x.onclick = hide;
    el.append(a, x);
  }
  // above the cookie question, where a first visitor still has it in the way
  el.style.bottom = ''; el.hidden = false;
  const ask = document.querySelector('.cc')?.getBoundingClientRect(), at = el.getBoundingClientRect();
  if (ask && at.left < ask.right && at.bottom > ask.top) el.style.bottom = `${innerHeight - ask.top + 12}px`;
  clearTimeout(toastT); toastT = window.setTimeout(hide, link ? 30000 : 4500);
}
/** the form for Cities: Skylines II saves on GitHub, filled in with what the reader said; the save itself stays here */
const saveIssue = (error = '') => `https://github.com/hjun1052/skyline-map/issues/new?template=save_map.yml${error ? `&error=${encodeURIComponent(error)}` : ''}`;
const cs2Issue = (error = '') => `https://github.com/hjun1052/skyline-map/issues/new?template=cs2_save.yml${error ? `&error=${encodeURIComponent(error)}` : ''}`;

map.on('error', (e) => { if (!String(e.error?.message ?? '').includes('csldem')) console.warn('[map]', e.error?.message ?? e); });

// ------------------------------------------------------------------ language
function renderLangSwitches() {
  document.querySelectorAll<HTMLElement>('.lang-switch').forEach((box) => {
    box.innerHTML = LANGS.map((l) => `<button role="radio" aria-checked="${l.id === getLang()}" class="${l.id === getLang() ? 'on' : ''}" data-lang="${l.id}">${l.name}</button>`).join('');
  });
}
document.addEventListener('click', (e) => {
  const l = ((e.target as HTMLElement).closest('[data-lang]') as HTMLElement | null)?.dataset.lang as Lang | undefined;
  if (l && l !== getLang()) setLang(l);
});
worker.postMessage({ type: 'lang', lang: getLang() });
onLang(() => {
  worker.postMessage({ type: 'lang', lang: getLang() });
  applyStatic(); renderLangSwitches(); renderUnitSwitches(); applyStyle();
  if (state.city) { renderDrawer(state.city); cityTexts(state.city); credit(state.city); shareLabel(); }
  cities?.relang(); cityRefresh?.();
  if (!$('panel').hidden) { if (panelRefresh) panelRefresh(); else closePanel(); }
  dir.relang(); nav.relang(); sim.relang(); measure.refresh(); sketch.refresh(); pricingEd.refresh(); schem.relang(); discoveries.refresh(); closure.refresh();
  if (!$('welcome').hidden) void renderMine();
  accountLabel(me);
});
renderLangSwitches();

// ------------------------------------------------------------------ units
function renderUnitSwitches() {
  const focused = (document.activeElement as HTMLElement | null)?.closest('.unit-switch');
  document.querySelectorAll<HTMLElement>('.unit-switch').forEach((box) => {
    box.innerHTML = (['metric', 'imperial'] as Units[]).map((u) => `<button role="radio" aria-checked="${u === getUnits()}" class="${u === getUnits() ? 'on' : ''}" data-units="${u}">${t(u === 'metric' ? 'Metric' : 'Imperial')}</button>`).join('');
  });
}
document.addEventListener('click', (e) => {
  const u = ((e.target as HTMLElement).closest('[data-units]') as HTMLElement | null)?.dataset.units as Units | undefined;
  if (u) setUnits(u);
});
// every number with a unit is redrawn: the menu, scale bar, contour labels, panels and open tools (directions, reach,
// closures and the time-lapse listen themselves)
onUnits(() => {
  renderUnitSwitches(); scaleBar.setUnit(imperial() ? 'imperial' : 'metric'); applyStyle();
  if (state.city) renderDrawer(state.city);
  if (!$('panel').hidden) { if (panelRefresh) panelRefresh(); else closePanel(); }
  measure.refresh(); sketch.refresh(); discoveries.refresh(); nav.relang(); schem.relang(); sim.relang();
});
renderUnitSwitches();

syncUi();
loadLocalList();
void renderMine();

export type { FC };
