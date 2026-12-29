// City data: an optional Cities: Skylines save (.crp) laid over the open map. The worker reads the save
// and checks it shows the same city state (sim/validate.ts); this module shows the outcome, the map overlays
// (traffic, land value, noise, pollution, crime) and the extra rows in the info panels. Values appear only
// on objects the check matched; city-wide figures are labelled as covering the whole save.
import { trafficColor, drawnFrom, legendBackground, type TrafficStyle } from './traffic-style';
import { fmtSpeed, fmtDist, fmtAreaLarge } from './units';
import type { Map as MLMap, ExpressionSpecification } from 'maplibre-gl';
import type { BuiltCity, FC } from './build';
import { ZONES, type CityNow, type RoadNow } from './parse';
import type { SimResult, SimData, SimFailure, SimLine, Arrival } from './sim';
import { fmtTime } from './directions';
import type { Commute, CommuteKind } from './sim/people';
import type { LineRiders } from './sim/riders';
import type { Flow, Follow } from './sim/follow';
import { createFollow } from './follow-ui';
import { createSaves } from './saves-ui';
import type { Brief } from './sim/brief';
import { createFlow } from './flow-ui';
import { busyPlaces, touristPlaces, parkFee, VISIT_PARKS, type BusyPlace, type TouristPlace } from './sim/visit';
import { kindsOf, problemName, SERIOUS } from './sim/problems';
import { iconDataUrl } from './icons';

type Feature = FC['features'][number];
type TmSeg = NonNullable<SimData['tmpe']>['segs'][number];
import { toLngLat, COMPASS } from './geo';
import { AREA_CELL, AREA_LAYERS, AREA_MIN, AREA_RES, areaAverage, areaValue, type AreaLayer, type Areas } from './sim/areas';
import { roadWidth } from './style';
import { t, tn, locale } from './i18n';
import { bottomSheet, isPhone } from './sheet';

/** the card's tabs; 'visit' and 'problems' share one, "Places" */
type View = 'moves' | 'layers' | 'stats' | 'visit' | 'problems';
type Layer = 'none' | 'traffic' | 'zones' | 'landValue' | 'noise' | 'pollution' | 'crime' | AreaLayer;
const LAYERS: Layer[] = ['none', 'traffic', 'zones', 'landValue', 'noise', 'pollution', 'crime'];
const TRAFFIC = 'sim-traffic', RASTER = 'sim-grid', COVER = 'sim-cover', COMMUTE = 'sim-commute', VISIT = 'sim-visit';
/** how many places the tourist ranking lists and pins */
const TOP = 10;
/** Citizen.TouristType names, in enum order */
const TOURIST_NAMES = ['General', 'Sightseeing', 'Shopping', 'Business', 'Nature'];
/** the ranking's pins and bars (the same in light and dark themes) */
const PIN = '#c5221f';
/** building problems: the ones the game shows as major, and the rest */
const MAJOR = '#c5221f', MINOR = '#f29900';
/** the services whose visitors are out shopping, sightseeing or at a park (not patients, prisoners or air passengers) */
const FUN = new Set(['Commercial', 'Monument', 'Beautification', 'Museums', 'VarsitySports', 'Race']);
/** show how full a place is from this size: the number that fits can be 4 too many */
const CAP_MIN = 50;
const PARK_NAMES: Record<string, string> = { park: 'Park', amusement: 'Amusement park', zoo: 'Zoo', nature: 'Nature reserve' };
/** commute lines: work trips orange, school trips blue (the same in light and dark themes) */
const COMMUTE_COLOR: Record<CommuteKind, string> = { workers: '#e8710a', jobs: '#e8710a', students: '#1a73e8', schools: '#1a73e8' };
/** a line's riders: where they set off, where they are going */
const RIDE_FROM = '#1a73e8', RIDE_TO = '#d93025';
/** from this zoom, two-way roads with a directional estimate show one line per direction */
const DIR_ZOOM = 14;
/** around when the second game sums up its traffic */
const TIMES = ['0:00', '6:00', '12:00', '18:00'];
const IMM_HALF = 128 * 38.4; // immaterial grid: 256 cells of 38.4 m, central 25 tiles only
const NAT_HALF = 256 * 33.75; // natural grid: 512 cells of 33.75 m, the whole map
// sequential ramps (low → high); index 0 is the colour at the bottom of the scale
/** ZONES' colours, near the game's own: green homes, blue shops, brown industry (its yellow is the main roads' here), purple offices */
const ZONE_COLORS = ['#a5d86e', '#55b04a', '#1f7a3a', '#7cc4f0', '#2b7cc9', '#b5713a', '#a26bd0'];
const RAMPS: Record<Exclude<Layer, 'none' | 'traffic' | 'zones'>, string[]> = {
  landValue: ['#f7fcb9', '#c2e699', '#78c679', '#31a354', '#006837'],
  noise: ['#efe7f6', '#cbb7e3', '#9e86c8', '#7350ae', '#4a1486'],
  pollution: ['#fff1d6', '#f3c78a', '#d9904a', '#a8582a', '#6e3510'],
  crime: ['#fff3c4', '#fdc77a', '#f88d4f', '#e04a3a', '#a50f2d'],
  population: ['#fee0b6', '#fdb072', '#f27a4a', '#cf3524', '#7f0d0d'],
  young: ['#e0f3f0', '#a2d9ce', '#5fb8a8', '#2a8c7c', '#00584c'],
  senior: ['#f3e6f5', '#d9b3e0', '#b57cc4', '#8b479f', '#571d6b'],
  graduates: ['#fddfe6', '#f9aac2', '#ec669d', '#b8227f', '#650a5c'],
  wealthy: ['#fbf1cf', '#f0d480', '#d9ae3c', '#a87a1c', '#66470c'],
  happy: ['#d7483b', '#f0a35e', '#f3e08a', '#93cb74', '#2b9348'],
  day: ['#4b3f9e', '#9a92cf', '#eeeaf0', '#f4b26a', '#d95f0e'],
};
/** the shares at the two ends of a resident layer's colours (population: 0 to nearly the city's fullest square) */
const AREA_RANGE: Record<Exclude<AreaLayer, 'population'>, [number, number]> = { young: [0.2, 0.6], senior: [0, 0.3], graduates: [0, 1], wealthy: [0, 1], happy: [0.6, 1], day: [0, 1] };
const AREA_NAMES: Record<AreaLayer, string> = { population: 'Where people live', young: 'Children and teens', senior: 'Seniors', graduates: 'Highly educated', wealthy: 'High wealth', happy: 'Happiness', day: 'Day and night' };
const isArea = (l: Layer): l is AreaLayer => (AREA_LAYERS as Layer[]).includes(l);
// i18n-keys
void ['Low-density housing', 'Medium-density housing', 'High-density housing', 'Low-density shops', 'High-density shops', 'Industry', 'Offices', 'Zones', 'Passengers aboard', 'Vehicles'];
void ['Burned down or collapsed', 'Abandoned', 'On fire', 'No electricity', 'No water', 'Sewage backing up', 'No heating', 'Garbage piling up', 'Crime', 'Dead waiting to be collected', 'Pollution, dirty water or noise', 'Flooded', 'Can\'t be reached', 'Not enough workers', 'Not enough educated workers', 'Not enough customers', 'Not enough goods to sell', 'Not enough raw materials', 'No room for products', 'No fuel', 'Storage full', 'Taxes too high', 'Low land value or too few services', 'Other', 'Problem', 'Serious problem', 'Visitors now, whole place'];
void ['City data', 'Close', 'Enhance your map with real traffic, population, transit, and other data from your Cities: Skylines save.',
  'Choose a save (.crp)', 'Tip: in the CSLMapView mod options, turn on “Auto export on saving game”. Every time you save, the mod writes a map export of the same moment, so the save and the export always match.',
  'Saves are in the game\'s Saves folder:', 'Your files are read on this computer. Nothing is uploaded unless you share the city.',
  'Reading save file', 'Checking it matches this map', 'Reading city data', 'Reading {file}…',
  'Matches this map', 'Every road, junction and building on the map was found in the save, unchanged.',
  'Close match', 'Some objects differ between the two files: they were built, removed or changed in between. Simulation values appear only where the two match exactly.',
  '{roads} of {nroads} roads and {blds} of {nblds} buildings match.',
  'This save is from a different city', 'None of this map\'s roads or junctions appear in it. Open this save\'s own map export, or choose the save that belongs to this map.',
  'This save is too far apart in time', 'It is the same city, but only {pct}% of the map\'s roads and buildings are unchanged in the save. Choose the save made at the same time as this export.',
  'This map has nothing to compare against.',
  'This isn\'t a Cities: Skylines save', 'Choose a .crp file from the game\'s Saves folder.',
  'This .crp file isn\'t a saved game', 'It may be an asset, a map or a scenario. Choose a file from the Saves folder.',
  'This save is from an untested game version', 'Skyline Map reads saves from the current and the previous version of the game. This one uses save format {n}.',
  'This save file is incomplete', 'It may not have finished copying or downloading. Try the original file.',
  'This save file is damaged', 'Its contents don\'t match the checksum the game wrote into it. Try the original file, or save again in the game.',
  'This save couldn\'t be read', 'It may be damaged, or a mod changed how the game stores this data.',
  'This .skysave belongs to another export', 'It was made for a different export of this map. Open the export it was made from, or load the save (.crp) instead.',
  'This .skysave couldn\'t be read', 'It may be damaged or incomplete. Make it again from the save (.crp).', 'This .skysave is from a newer version of Skyline Map', 'Reload the page to update Skyline Map, then open it again.',
  'Export .skysave', 'Exported {file}', 'A .skysave keeps what Skyline Map uses from this save (and your fares and toll prices) in a small file that opens with this map export.',
  'Choose another save', 'Remove city data', 'Save: {city}', 'In game {date}', 'Saved {date}',
  'Off', 'Traffic', 'Land value', 'Noise', 'Ground pollution', 'Crime',
  'Free-flowing', 'Jammed', 'Low', 'High', 'None', 'Matched roads only. The game\'s traffic view shows the same value.',
  'The game records this only for the central 25 tiles.', 'Whole map.',
  'Whole city, from the save', 'Population', 'Workers', 'Jobs', 'Unemployment', 'Education', 'Uneducated', 'Educated', 'Well educated', 'Highly educated',
  'Tourists', 'Happiness', 'Crime rate', 'Average land value', 'Taxes', 'Residential', 'Commercial', 'Industrial', 'Office', 'low', 'high',
  'Transit ridership', 'Passengers per week, as the game\'s line panel shows them.',
  'Some data couldn\'t be read from this save: {list}.', 'building occupancy', 'transit ridership', 'traffic rules', 'city statistics', 'map layers', 'traffic by direction',
  'From your save', 'This object doesn\'t match the save, so no city data is shown for it.',
  'Residents', 'Households', 'Workers now', 'Students', 'Visitors now', 'Happiness', 'Traffic', 'Speed limit (TM:PE)', 'Default speed for this road type (TM:PE)', 'Parking', 'Not allowed', 'One side only', 'No limit',
  'Passengers per week', '{res} residents · {tour} tourists', 'Last full week', 'Car trips saved', 'as the game shows it',
  'City data loaded', 'City data removed', 'Used for directions',
  'General', 'Sightseeing', 'Shopping', 'Business', 'Nature', 'Park', 'Amusement park', 'Zoo', 'Nature reserve',
  'Where people live', 'Children and teens', 'Seniors', 'High wealth', 'Day and night', 'Vehicles now', 'Passengers aboard now', 'Tourists now', 'Tourists now, whole place', 'Level', 'Visitors last week', 'Entrance fee, average last week', 'Visitors since it opened', 'Attractiveness', 'Ticket',
  'Directions, reach and closures now follow the traffic rules in your save: {list}.', 'Left-hand traffic: one-way directions and per-direction rules aren\'t applied yet.', 'Traffic density changes travel times only when you switch on traffic-aware routing in Directions, and then only as an estimate.'];
// end i18n-keys

/** compass octants from east, counter-clockwise (same keys as the closure tool) */
export type TrafficMode = 'combined' | 'directional';
export type { TrafficStyle };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (v: number) => v.toLocaleString(locale());
const pct = (v: number) => `${v.toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;

export function createSim(map: MLMap, deps: {
  worker: Worker; city: () => BuiltCity | null; /** the name of the group a line is in */ groupName: (line: number) => string | undefined; onOpen: () => void; selectLine: (id: number) => void; toast: (m: string) => void; onRules: () => void; onLoaded?: (f: File) => void; /** opens a save as a map of its own */ openMap: (f: File) => void; onData?: () => void;
  /** the open city's fares and toll prices, put into an exported .skysave */
  context?: () => Promise<unknown>;
  /** the viewer switched the traffic layer between the gradient and the simple view (the page keeps the choice) */
  onTrafficStyle?: (s: TrafficStyle) => void;
  /** … or asked for each direction on its own */
  onTrafficMode?: (m: TrafficMode) => void;
  /** a .skysave brought fares and toll prices: keep them (checked, and not over newer ones) */
  adoptContext?: (c: unknown) => Promise<void>;
  /** the commute text in the place panel changed size (the page resizes that panel's sheet) */
  onPanelResize?: () => void;
  /** open the place panel of a building or a park on the map (features of the lots and places sources) */
  openPlace: (f: Feature, layer: 'lots' | 'park-label') => void;
  /** show this in the place panel; `refresh` draws it again (language or units changed, a save was loaded or cleared); `low`: on a phone only its top, for the map's sake */
  openPanel: (title: string, sub: string, body: string, refresh: () => void, low?: boolean) => void;
  closePanel: () => void;
  /** a lot's name as its place panel shows it, and a transit mode's */
  placeName: (f: Feature) => string; modeName: (kind: string) => string;
}) {
  const st = {
    open: false, busy: false, step: '', file: '', id: 0, src: null as File | null,
    data: null as SimData | null, /** a Cities: Skylines II map's own data, which `data` then stands for */ now: null as CityNow | null, roads: new Map<number, RoadNow>(), fail: null as SimFailure | null,
    /** the commute or riders view on the map: the request in flight, and how to draw the last answer again after a style change */
    commuteReq: 0, commute: null as (() => void) | null,
    layer: 'none' as Layer,
    /** what the card shows, and the places tourists are at (the save's counts per asset, with its lot on the map) */
    view: 'moves' as View, places: [] as (TouristPlace & { lot: Feature })[],
    /** the same for all visitors; which of the two rankings shows; buildings with a problem, and the kind picked in the list */
    crowd: [] as (BusyPlace & { lot: Feature })[], rank: 'all' as 'all' | 'tourists', problems: [] as { mask: number; lot: Feature }[], kind: null as number | null, pins: '', shown: 'moves' as View,
    bikes: [] as number[], traffic: new Map<number, number>(), dir: new Map<number, { f: number; b: number; ok: boolean; q: number; h: number }>(), mode: 'combined' as TrafficMode, /** a Cities: Skylines II map: the whole day, or the time of it shown (TIMES) */ time: 'day' as 'day' | 0 | 1 | 2 | 3, style: 'gradient' as TrafficStyle, drawn: [] as number[], bld: new Map<number, number>(), tm: new Map<number, TmSeg>(), lines: new Map<number, SimLine>(),
  };

  const el = document.createElement('div');
  el.id = 'sim'; el.className = 'card'; el.hidden = true;
  el.setAttribute('role', 'dialog');
  document.body.appendChild(el);
  const sheet = bottomSheet(el, {
    scroll: () => el.querySelector<HTMLElement>('.sim-scroll') ?? el, snaps: ['peek', 'half', 'full'], publish: true,
    // (with "Manage save" open the tabs are far down)
    peek: () => { const v = el.querySelector<HTMLElement>('.sim-save[open] summary') ?? el.querySelector<HTMLElement>('.sim-tabs') ?? el.querySelector<HTMLElement>('.sim-status') ?? el.querySelector<HTMLElement>('.m-head'); return v ? v.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 12 : 130; },
    top: () => 56, onDismiss: () => close(),
  });
  const legendChip = document.createElement('button');
  legendChip.id = 'simLegend'; legendChip.className = 'card'; legendChip.hidden = true;
  document.body.appendChild(legendChip);
  legendChip.onclick = () => { st.view = 'layers'; open(); };
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.crp,.gz,.skysave'; input.hidden = true;
  document.body.appendChild(input);
  input.onchange = () => { const f = input.files?.[0]; input.value = ''; if (f) void load(f); };

  // ---------------------------------------------------------------- loading
  async function load(f: File) {
    if (!deps.city()) return;
    if (secondGame()) return open(); // no save of the first game belongs to it
    // a new attempt replaces the old data, so a failed load never leaves the previous save's values showing
    clear();
    st.busy = true; st.fail = null; st.file = f.name; st.src = f; st.step = ''; render();
    const id = ++st.id;
    let buf: ArrayBuffer;
    try { buf = await f.arrayBuffer(); } catch { // the game wrote it again, or it was deleted
      if (id === st.id) { st.busy = false; st.fail = { ok: false, code: 'unreadable', detail: '' }; render(); }
      return;
    }
    if (id === st.id) deps.worker.postMessage({ type: 'sim', id, buffer: buf }, [buf]); // not when another save or city was opened meanwhile
  }
  /** .skysave exports waiting for the worker */
  const exports = new Map<number, (b: ArrayBuffer | null) => void>();
  let exportId = 0;
  /** the loaded save as a .skysave (null when none is loaded); `withContext`: include the city's fares and toll prices */
  async function skysave(withContext: boolean): Promise<Blob | null> {
    if (!st.data) return null;
    const context = withContext ? await deps.context?.().catch(() => null) : null;
    const id = ++exportId;
    const buf = await new Promise<ArrayBuffer | null>((res) => { exports.set(id, res); deps.worker.postMessage({ type: 'skysaveExport', id, context: context ?? null }); });
    return buf ? new Blob([buf], { type: 'application/octet-stream' }) : null;
  }
  /** whole-city figures of other saves, one file at a time (saves-ui.ts) */
  const briefs = new Map<number, (b: Brief | { error: string }) => void>();
  let briefId = 0;
  const saves = createSaves({
    read: (buf) => new Promise((res) => { briefs.set(++briefId, res); deps.worker.postMessage({ type: 'brief', id: briefId, buffer: buf }, [buf]); }),
    open: () => (st.data ? st.src : null), date: fmtDate, openPanel: (...a) => { close(); deps.openPanel(...a); },
  });
  const skysaveName = () => `${(deps.city()?.meta.name ?? 'city').replace(/[\\/:*?"<>|]+/g, '_')}.skysave`;
  function onMessage(m: { type: string; id: number; step?: string; result?: (SimResult & { context?: unknown }) | Commute | LineRiders | Follow | null; buffer?: ArrayBuffer | null }) {
    if (m.type === 'skysave') { exports.get(m.id)?.(m.buffer ?? null); exports.delete(m.id); return; }
    if (m.type === 'brief') { briefs.get(m.id)?.(m.result as unknown as Brief | { error: string }); briefs.delete(m.id); return; }
    if (m.type === 'commute') { if (m.id === st.commuteReq) showCommute((m.result as Commute | null) ?? null); return; }
    if (m.type === 'riders') { if (m.id === st.commuteReq) showRiders((m.result as LineRiders | null) ?? null); return; }
    if (m.type === 'flow') { if (m.id === st.commuteReq) flow.answer((m.result as Flow | null) ?? null); return; }
    if (m.type === 'follow') { if (m.id === st.commuteReq) follow.answer((m.result as Follow | null) ?? null); return; }
    if (m.id !== st.id) return;
    if (m.type === 'simProgress') { st.step = m.step ?? ''; render(); return; }
    st.busy = false;
    const r = m.result as SimResult & { context?: unknown };
    if (r.ok && r.context !== undefined) { void deps.adoptContext?.(r.context).catch(() => {}); delete r.context; }
    if (r.ok) { apply(r); deps.toast(t('City data loaded')); if (st.src) deps.onLoaded?.(st.src); if (r.rulesSummary || r.traffic?.ids.length || r.savedLanes) deps.onRules(); }
    else { st.fail = r; }
    render();
  }

  function apply(r: SimData) {
    // the worker applied this save's rules itself just before replying; only reset what the page shows
    clearView();
    st.data = r; st.fail = null;
    if (r.traffic) for (let i = 0; i < r.traffic.ids.length; i++) st.traffic.set(r.traffic.ids[i], r.traffic.pct[i]);
    if (r.trafficDir) { const x = r.trafficDir; for (let i = 0; i < x.ids.length; i++) st.dir.set(x.ids[i], { f: x.f[i], b: x.b[i], ok: !!x.trusted[i], q: x.queue[i], h: x.heading[i] }); }
    if (r.buildings) for (let i = 0; i < r.buildings.ids.length; i++) st.bld.set(r.buildings.ids[i], i);
    if (r.tmpe) for (const s of r.tmpe.segs) st.tm.set(s.id, s);
    if (r.lines) for (const l of r.lines) st.lines.set(l.id, l);
    Object.assign(st, placesOf(r)); st.rank = st.crowd.length ? 'all' : 'tourists';
    // .vellummap: bike lanes the save names, for the cycling layer (style.ts, bikeFromSave)
    if (r.roadFacts) for (const [id, f] of r.roadFacts) if (f.bike) { map.setFeatureState({ source: 'roads', id }, { bike: true }); st.bikes.push(id); }
    if (!hasLayer(r, st.layer)) st.layer = 'none';
    if (st.layer !== 'none') draw();
    deps.onData?.();
  }
  /** a Cities: Skylines II map brings its own city data */
  function give(now: CityNow, arrivals: SimData['arrivals'], areas: SimData['areas']) {
    const roads = now.roads, ways = roads.filter((r) => r.f >= 0 && r.b >= 0);
    apply({ ok: true, save: { city: '', savedAt: null, gameDate: null }, v: { verdict: 'match' }, traffic: roads.length ? { ids: Uint32Array.from(roads, (r) => r.id), pct: Uint8Array.from(roads, (r) => r.slow) } : null, trafficDir: ways.length ? { ids: Int32Array.from(ways, (r) => r.id), f: [], b: [], queue: [], heading: [], trusted: [] } : null, buildings: null, tmpe: null, lines: null, arrivals, areas, commute: now.people.some((b) => b.residents),
      controls: null, city: null, grids: null, unavailable: [], rulesSummary: null, savedLanes: null, roadFacts: null } as unknown as SimData);
    st.now = now; for (const r of roads) st.roads.set(r.id, r);
    now.people.forEach((b, i) => st.bld.set(b.id, i));
    timeOf('day');
    if (roads.length) deps.onRules();
    render();
  }
  /** traffic of the whole day, or around one time of it */
  function timeOf(time: typeof st.time) {
    st.time = time; st.traffic.clear(); st.dir.clear();
    for (const r of st.roads.values()) {
      const [v, f, b] = time === 'day' ? [r.slow, r.f, r.b] : [r[`t${time}`], r[`f${time}`], r[`b${time}`]];
      if (v >= 0) st.traffic.set(r.id, v);
      if (v >= 0 && f >= 0 && b >= 0) st.dir.set(r.id, { f, b, ok: true, q: 0, h: r.head });
    }
  }
  const hasTimes = () => [...st.roads.values()].some((r) => Math.max(r.t0, r.t1, r.t2, r.t3) >= 0);
  function clearView() {
    const had = !!st.data;
    hideCommute();
    if (map.getSource('roads')) for (const id of st.bikes) map.removeFeatureState({ source: 'roads', id }, 'bike');
    st.bikes = [];
    st.data = null; st.now = null; st.roads.clear(); st.time = 'day'; st.traffic.clear(); st.dir.clear(); st.bld.clear(); st.tm.clear(); st.lines.clear(); st.places = []; st.crowd = []; st.problems = []; st.kind = null; st.view = 'moves';
    hidePins();
    removeLayers();
    if (had) deps.onData?.();
  }
  /** drop the save entirely: what the page shows and the traffic rules in the worker's router */
  function clear() {
    const hadRules = !!st.data?.rulesSummary || !!st.data?.traffic?.ids.length || !!st.data?.savedLanes;
    clearView();
    deps.worker.postMessage({ type: 'simClear' });
    if (hadRules) deps.onRules();
  }

  // ---------------------------------------------------------------- map layers
  function before() { return map.getLayersOrder().find((id) => map.getLayer(id)?.type === 'symbol'); }
  /** where save layers go: under the commute lines when they are shown, so those stay on top whatever was drawn first */
  function underCommute() { return map.getLayer(COMMUTE + '-line') ? COMMUTE + '-line' : before(); }
  /** heat grids sit on the ground: under roads and buildings, over land and lots */
  function firstRoadLayer() { return map.getLayersOrder().find((id) => (map.getLayer(id) as { source?: string } | undefined)?.source === 'roads'); }
  function removeLayers() {
    for (const id of [TRAFFIC, TRAFFIC + '-f', TRAFFIC + '-b', RASTER, COVER + '-line']) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [RASTER, COVER]) if (map.getSource(id)) map.removeSource(id);
    // only what the traffic layer set: other road states (a save's bike lanes on a .vellummap) stay
    if (map.getSource('roads')) for (const id of st.drawn) for (const k of ['t', 'tf', 'tb', 'td']) map.removeFeatureState({ source: 'roads', id }, k);
    st.drawn = [];
  }
  let drawQueued = false;
  function draw() {
    // the style can still be loading (first seconds, background tabs): draw once it's ready, like applyStyle
    if (!(map as unknown as { style?: { _loaded?: boolean } }).style?._loaded) {
      if (!drawQueued) { drawQueued = true; map.once('idle', () => { drawQueued = false; draw(); }); }
      return;
    }
    removeLayers();
    const d = st.data;
    if (!d || st.layer === 'none') { syncChip(); return; }
    if (st.layer === 'traffic') {
      if (!d.traffic) return;
      for (const [id, v] of st.traffic) {
        // two-way roads with enough evidence: a value per direction (sim/directional.ts), drawn side by side when zoomed in
        const x = st.dir.get(id), split = st.mode === 'directional' && !!x && x.ok;
        map.setFeatureState({ source: 'roads', id }, split ? { t: v, tf: x!.f, tb: x!.b, td: true } : { t: v });
        st.drawn.push(id);
      }
      const tv = ['coalesce', ['feature-state', 't'], -1] as ExpressionSpecification;
      // the simple view leaves free-flowing roads uncoloured (traffic-style.ts)
      const floor = drawnFrom(st.style);
      map.addLayer({
        id: TRAFFIC, type: 'line', source: 'roads',
        // roads with car lanes; a .vellummap has no lane counts, so there only roads the save gave a density show (opacity below)
        ...(deps.city()?.meta.source?.lanes === false ? {} : { filter: ['>', ['coalesce', ['get', 'lanes'], 0], 0] as ExpressionSpecification }),
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': trafficColor(st.style, tv),
          'line-width': roadWidth([0.5, 0.8, 1.2, 1.6]),
          // zoomed in, split roads hand over to the two direction lines below
          'line-opacity': ['step', ['zoom'], ['case', ['<', tv, floor], 0, ['==', ['get', 'brunnel'], 'tunnel'], 0.45, 0.95], DIR_ZOOM,
            ['case', ['<', tv, floor], 0, ['boolean', ['feature-state', 'td'], false], 0, ['==', ['get', 'brunnel'], 'tunnel'], 0.45, 0.95]] as ExpressionSpecification,
        },
      }, underCommute());
      const splitIds = st.mode === 'directional' ? [...st.dir].filter(([id, x]) => x.ok && st.traffic.has(id)).map(([id]) => id) : [];
      if (splitIds.length) {
        // each direction on its side of the road (the first game's left-hand saves get no split: sim/index.ts)
        const side = st.now?.left ? -1 : 1;
        for (const [key, sign] of [['f', 1], ['b', -1]] as const) {
          const v = ['coalesce', ['feature-state', 't' + key], -1] as ExpressionSpecification;
          map.addLayer({
            id: TRAFFIC + '-' + key, type: 'line', source: 'roads', minzoom: DIR_ZOOM,
            // only the split roads: a hidden line still costs drawing time on every other road
            filter: ['in', ['id'], ['literal', splitIds]] as ExpressionSpecification,
            layout: { 'line-join': 'round', 'line-cap': 'butt' },
            paint: {
              'line-color': trafficColor(st.style, v),
              'line-width': ['interpolate', ['linear'], ['zoom'], DIR_ZOOM, 1.6, 16, 2.6, 18, 4.5],
              'line-offset': ['interpolate', ['linear'], ['zoom'], DIR_ZOOM, 1.3 * sign * side, 16, 2.4 * sign * side, 18, 4.6 * sign * side],
              'line-opacity': ['case', ['!', ['boolean', ['feature-state', 'td'], false]], 0, ['<', v, floor], 0, ['==', ['get', 'brunnel'], 'tunnel'], 0.45, 0.95] as ExpressionSpecification,
            },
          }, underCommute());
        }
      }
    } else if (st.layer === 'zones') {
      if (st.now) drawZones(st.now);
    } else if (isArea(st.layer)) {
      if (d.areas) drawAreas(d.areas, st.layer);
    } else {
      const g = d.grids;
      if (!g) return;
      const imm = st.layer !== 'pollution';
      const half = imm ? IMM_HALF : NAT_HALF, res = imm ? 256 : 512;
      const vals: ArrayLike<number> = st.layer === 'landValue' ? g.landValue : st.layer === 'noise' ? g.noise : st.layer === 'crime' ? g.crime : g.pollution;
      // scale tops: land value and noise views reach full colour at 100 (ImmaterialResourceManager.UpdateTexture),
      // pollution is 0..255, crime is shown against the game's 70 "high" threshold
      const top = st.layer === 'pollution' ? 255 : st.layer === 'crime' ? 70 : 100;
      const ramp = RAMPS[st.layer].map(hexRgb);
      const small = document.createElement('canvas'); small.width = res; small.height = res;
      const c = small.getContext('2d')!; const img = c.createImageData(res, res);
      const zeroClear = st.layer !== 'landValue'; // 0 noise/pollution/crime = none: leave the map visible
      for (let z = 0; z < res; z++) for (let x = 0; x < res; x++) {
        const v = vals[z * res + x], o = ((res - 1 - z) * res + x) * 4; // image row 0 = north (+z)
        if (zeroClear && v === 0) continue;
        const k = Math.min(1, Math.sqrt(v / top)), col = rampAt(ramp, k);
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 150 + Math.round(70 * k);
      }
      c.putImageData(img, 0, 0);
      const S = imm ? 4 : 2, cv = document.createElement('canvas'); cv.width = res * S; cv.height = res * S;
      const cc = cv.getContext('2d')!; cc.imageSmoothingEnabled = true; cc.imageSmoothingQuality = 'high'; cc.drawImage(small, 0, 0, cv.width, cv.height);
      const corners = [toLngLat(-half, half), toLngLat(half, half), toLngLat(half, -half), toLngLat(-half, -half)] as [[number, number], [number, number], [number, number], [number, number]];
      map.addSource(RASTER, { type: 'image', url: cv.toDataURL('image/png'), coordinates: corners });
      map.addLayer({ id: RASTER, type: 'raster', source: RASTER, paint: { 'raster-opacity': 0.85, 'raster-resampling': 'linear', 'raster-fade-duration': 0 } }, firstRoadLayer() ?? before());
      if (imm) {
        // outline of the area the game keeps this grid for
        const ring = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]].map(([x, z]) => toLngLat(x, z));
        map.addSource(COVER, { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } } });
        map.addLayer({ id: COVER + '-line', type: 'line', source: COVER, paint: { 'line-color': '#5f6368', 'line-width': 1.5, 'line-dasharray': [2, 2], 'line-opacity': 0.8 } }, underCommute());
      }
    }
    syncChip();
  }
  /** zoned land, on the ground like the grids */
  function drawZones(now: CityNow) {
    const features = now.zones.map((r) => {
      const s = Math.sin(r.turn), c = Math.cos(r.turn), ring = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => { const u = a * r.w * 4, v = b * r.d * 4; return toLngLat(r.x + c * u + s * v, r.z - s * u + c * v); });
      return { type: 'Feature' as const, properties: { kind: r.kind }, geometry: { type: 'Polygon' as const, coordinates: [ring] } };
    });
    map.addSource(RASTER, { type: 'geojson', data: { type: 'FeatureCollection', features } });
    map.addLayer({ id: RASTER, type: 'fill', source: RASTER, paint: { 'fill-color': ['match', ['get', 'kind'], ...ZONE_COLORS.flatMap((x, i) => [i, x]), '#999'] as unknown as ExpressionSpecification, 'fill-opacity': 0.75, 'fill-antialias': false } }, firstRoadLayer() ?? before());
  }
  /** resident layers: whole squares, not smoothed, since each one is a count of its own */
  function drawAreas(a: Areas, l: AreaLayer) {
    const [lo, hi] = areaEnds(a, l), ramp = RAMPS[l].map(hexRgb), px = 8;
    const cv = document.createElement('canvas'); cv.width = cv.height = AREA_RES * px;
    const c = cv.getContext('2d')!;
    for (let i = 0; i < a.cell.length; i++) {
      const v = areaValue(a, i, l);
      if (v === null) continue;
      const k = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
      c.fillStyle = `rgb(${rampAt(ramp, l === 'population' ? Math.sqrt(k) : k).join()})`;
      c.fillRect((a.cell[i] % AREA_RES) * px, (AREA_RES - 1 - Math.floor(a.cell[i] / AREA_RES)) * px, px, px); // row 0 = north (+z)
    }
    const h = AREA_RES * AREA_CELL / 2;
    map.addSource(RASTER, { type: 'image', url: cv.toDataURL('image/png'), coordinates: [toLngLat(-h, h), toLngLat(h, h), toLngLat(h, -h), toLngLat(-h, -h)] as [[number, number], [number, number], [number, number], [number, number]] });
    map.addLayer({ id: RASTER, type: 'raster', source: RASTER, paint: { 'raster-opacity': 0.8, 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, firstRoadLayer() ?? before());
  }
  /** the values at the ends of a resident layer's colours */
  function areaEnds(a: Areas, l: AreaLayer): [number, number] {
    if (l !== 'population') return AREA_RANGE[l];
    const v = [...a.residents].filter(Boolean).sort((x, y) => x - y);
    return [0, Math.max(10, Number((v[Math.floor(v.length * 0.98)] ?? 0).toPrecision(2)))];
  }
  function hexRgb(h: string): [number, number, number] { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  function rampAt(r: [number, number, number][], k: number): [number, number, number] {
    const p = k * (r.length - 1), i = Math.min(r.length - 2, Math.floor(p)), f = p - i;
    return [0, 1, 2].map((j) => Math.round(r[i][j] + (r[i + 1][j] - r[i][j]) * f)) as [number, number, number];
  }
  function layerName(l: Layer) { return t(isArea(l) ? AREA_NAMES[l] : l === 'none' ? 'Off' : l === 'traffic' ? 'Traffic' : l === 'zones' ? 'Zones' : l === 'landValue' ? 'Land value' : l === 'noise' ? 'Noise' : l === 'pollution' ? 'Ground pollution' : 'Crime'); }
  function syncChip() {
    const chip = document.getElementById('simChip')!; chip.classList.toggle('on', st.open); chip.setAttribute('aria-expanded', String(st.open));
    legendChip.hidden = st.open || !st.data || st.layer === 'none';
    const dirLabel = st.layer === 'traffic' && st.mode === 'directional' && st.data?.trafficDir?.ids.length;
    if (!legendChip.hidden) legendChip.innerHTML = `${legendBar(st.layer, true)}<span>${esc(st.layer === 'traffic' && st.time !== 'day' ? t('Traffic around {time}', { time: TIMES[st.time] }) : dirLabel && !st.now ? t('Traffic, directions where estimated') : layerName(st.layer))}</span>`;
  }
  function legendBar(l: Layer, mini = false) {
    if (l === 'none') return '';
    const bg = l === 'traffic' ? legendBackground(st.style) : l === 'zones' ? `linear-gradient(90deg,${ZONE_COLORS.map((c, i) => `${c} ${i * 100 / 7}% ${(i + 1) * 100 / 7}%`).join(',')})` : `linear-gradient(90deg,${RAMPS[l].join(',')})`;
    return `<i class="sim-ramp${mini ? ' mini' : ''}" style="background:${bg}"></i>`;
  }
  function legend(l: Layer) {
    if (l === 'none') return '';
    if (isArea(l)) return areaLegend(l);
    if (l === 'zones') {
      const cells = ZONES.map(() => 0); for (const z of st.now?.zones ?? []) cells[z.kind] += z.w * z.d;
      return `<div class="sim-legend sim-zones">${ZONES.map((name, i) => (cells[i] ? `<div class="p-row"><span><i class="swatch" style="background:${ZONE_COLORS[i]}"></i>${esc(t(name))}</span><span>${esc(fmtAreaLarge(cells[i] * 64))}</span></div>` : '')).join('')}<p class="sim-note">${esc(t('Zoned land, built on or not.'))}</p></div>`;
    }
    const [lo, hi] = l === 'traffic' ? [t('Free-flowing'), t('Jammed')] : [l === 'landValue' ? t('Low') : t('None'), t('High')];
    const note = l === 'traffic' ? (st.style === 'simple' ? t('Roads without slowdowns keep their usual colour.') + ' ' : '') + (st.now ? t('How much slower cars drove than on an empty road, waiting at junctions included. Roads no car used have no colour.') : t('Matched roads only. The game\'s traffic view shows the same value.')) + (st.now ? (hasTimes() ? ' ' + t('Times are when the game took them: around midnight, 6:00, noon and 18:00.') : '') : st.dir.size && st.mode === 'directional' ? ' ' + t('Zoomed in, two-way roads with enough vehicles show one estimated line per direction; other roads keep the game\'s combined value.') : '') : l === 'pollution' ? t('Whole map.') : t('The game records this only for the central 25 tiles.');
    const simple = l === 'traffic' ? `<label class="switch-row sim-simple"><input type="checkbox" data-tstyle ${st.style === 'simple' ? 'checked' : ''}> <span><span>${esc(t('Simple view'))}</span><span class="switch-hint">${esc(t('Only slow and jammed roads are coloured.'))}</span></span></label>` : '';
    const times = l === 'traffic' && hasTimes() ? `<div class="sim-layers sim-times" role="radiogroup" aria-label="${esc(t('Time of day'))}">${(['day', 0, 1, 2, 3] as const).map((v) => `<button role="radio" aria-checked="${st.time === v}" data-time="${v}">${esc(v === 'day' ? t('Whole day') : TIMES[v])}</button>`).join('')}</div>` : '';
    const ways = l === 'traffic' && st.now && st.data?.trafficDir ? `<label class="switch-row sim-simple"><input type="checkbox" data-tdir ${st.mode === 'directional' ? 'checked' : ''}> <span><span>${esc(t('By direction'))}</span><span class="switch-hint">${esc(t('Zoomed in, each side of a two-way road has its own colour.'))}</span></span></label>` : '';
    return `<div class="sim-legend">${times}${legendBar(l)}<div class="sim-legend-ends"><span>${esc(lo)}</span><span>${esc(hi)}</span></div>${ways}${simple}<p class="sim-note">${esc(note)}</p></div>`;
  }

  function areaLegend(l: AreaLayer) {
    const a = st.data?.areas;
    if (!a) return '';
    const [lo, hi] = areaEnds(a, l), share = (v: number) => pct(Math.round(v * 100)), avg = areaAverage(a, l), v = avg === null ? '–' : share(avg);
    // population is coloured by its square root: the middle of the bar is a quarter of the top
    const ends = l === 'population' ? ['0', num(Math.round(hi / 4)), t('{n} or more', { n: num(hi) })] : l === 'day' ? [t('Fuller at night'), t('Fuller by day')] : [lo ? t('{v} or less', { v: share(lo) }) : share(lo), hi < 1 ? t('{v} or more', { v: share(hi) }) : share(hi)];
    const few = t('Squares of 160 m with fewer than {n} residents are left out.', { n: AREA_MIN });
    const note = l === 'population' ? [t('Residents per square of 160 m.')]
      : l === 'day' ? [t('An estimate for squares of 160 m: by day, people are where they work or study; by night, at home. Tourists aren\'t counted.'), t('Squares with fewer than {n} people, day and night together, are left out.', { n: AREA_MIN })]
      : l === 'graduates' ? [t('Share of adults who finished all three levels of school: {v} across the city.', { v }), few]
      : l === 'wealthy' ? [t('Share of residents the game counts as high wealth, which follows the level of their home: {v} across the city.', { v }), few]
      : l === 'happy' ? [t('Average happiness of the homes, by number of residents: {v} across the city.', { v }), few]
      : [t('Share of residents: {v} across the city.', { v }), few];
    return `<div class="sim-legend">${legendBar(l)}<div class="sim-legend-ends">${ends.map((x) => `<span>${esc(x)}</span>`).join('')}</div><p class="sim-note">${esc(note.join(' '))}</p></div>`;
  }

  // ---------------------------------------------------------------- panel
  const close = () => { st.open = false; el.hidden = true; sheet.hide(); syncChip(); syncPins(); };
  function open() {
    if (!deps.city()) return;
    deps.onOpen();
    st.open = true; el.hidden = false; render(); sheet.show('half'); syncChip();
  }
  const head = () => `<div class="m-head"><b>${t('City data')}</b><button class="icon-btn" data-a="close" aria-label="${t('Close')}"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/></svg></button></div>`;
  function fmtDate(raw: string | null, time = false) {
    if (!raw) return '';
    const d = new Date(raw.replace(/(\.\d{3})\d+/, '$1'));
    return isNaN(+d) ? raw : d.toLocaleString(locale(), time ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
  }
  /** how to get a save and a map export of the same moment, for the format this map came from */
  function tip() {
    const format = deps.city()?.meta.source?.format;
    return format === 'save' ? '' : format === 'cmm' ? t('Tip: export the city with CSLModernMap right after you save the game (or save right after exporting), so the save and the export show the same moment.')
      : format ? t('Tip: export the city with Vellum Bridge right after you save the game (or save right after exporting), so the save and the export show the same moment.')
      : t('Tip: in the CSLMapView mod options, turn on “Auto export on saving game”. Every time you save, the mod writes a map export of the same moment, so the save and the export always match.');
  }
  const secondGame = () => deps.city()?.meta.source?.format === 'cs2';
  function intro() {
    if (secondGame()) return `<p class="sim-lede">${t('This map has no city data. Open the save (.cok) again to add traffic, zones, residents and passengers.')}</p>`;
    return `<p class="sim-lede">${t('Enhance your map with real traffic, population, transit, and other data from your Cities: Skylines save.')}</p>
      <div class="tl-actions"><button class="pill primary" data-a="pick">${t('Choose a save (.crp)')}</button></div>
      <p class="sim-tip">${tip()}</p>
      <p class="sim-note">${t('Saves are in the game\'s Saves folder:')}<br><code>~/Library/Application Support/Colossal Order/Cities_Skylines/Saves</code><br><code>%LOCALAPPDATA%\\Colossal Order\\Cities_Skylines\\Saves</code></p>
      <p class="sim-note">${t('Your files are read on this computer. Nothing is uploaded unless you share the city.')}</p>`;
  }
  function failure(f: SimFailure) {
    const v = f.v;
    const [title, body] =
      f.code === 'skysave-mismatch' ? [t('This .skysave belongs to another export'), t('It was made for a different export of this map. Open the export it was made from, or load the save (.crp) instead.')]
      : f.code === 'skysave-bad' ? [t('This .skysave couldn\'t be read'), t('It may be damaged or incomplete. Make it again from the save (.crp).')]
      : f.code === 'skysave-newer' ? [t('This .skysave is from a newer version of Skyline Map'), t('Reload the page to update Skyline Map, then open it again.')]
      : f.code === 'incompatible' ? (v?.reason === 'different-city' ? [t('This save is from a different city'), t('None of this map\'s roads or junctions appear in it. Open this save\'s own map export, or choose the save that belongs to this map.')]
        : v?.reason === 'empty' ? [t('This save couldn\'t be read'), t('This map has nothing to compare against.')]
        : [t('This save is too far apart in time'), t('It is the same city, but only {pct}% of the map\'s roads and buildings are unchanged in the save. Choose the save made at the same time as this export.', { pct: Math.floor(100 * Math.min(v?.share.segments ?? 0, v?.share.buildings ?? 0)) })])
      : f.code === 'not-crp' ? [t('This isn\'t a Cities: Skylines save'), t('Choose a .crp file from the game\'s Saves folder.')]
      : f.code === 'not-save' ? [t('This .crp file isn\'t a saved game'), t('It may be an asset, a map or a scenario. Choose a file from the Saves folder.')]
      : f.code === 'unsupported-version' ? [t('This save is from an untested game version'), t('Skyline Map reads saves from the current and the previous version of the game. This one uses save format {n}.', { n: String(f.save?.format ?? '?') })]
      : f.code === 'unreadable' ? [t('This save couldn\'t be read'), t('Could not open map: {err}', { err: t('the file has changed or is gone. Choose it again.') })]
      : f.code === 'truncated' ? [t('This save file is incomplete'), t('It may not have finished copying or downloading. Try the original file.')]
      : f.code === 'damaged' ? [t('This save file is damaged'), t('Its contents don\'t match the checksum the game wrote into it. Try the original file, or save again in the game.')]
      : [t('This save couldn\'t be read'), t('It may be damaged, or a mod changed how the game stores this data.')];
    return `<div class="sim-status bad"><b>${esc(title)}</b><p>${esc(body)}</p>${f.save?.city ? `<p class="sim-note">${esc(t('Save: {city}', { city: f.save.city }))}${f.save.gameDate ? ' · ' + esc(t('In game {date}', { date: fmtDate(f.save.gameDate) })) : ''}</p>` : ''}</div>
      <div class="tl-actions"><button class="pill primary" data-a="pick">${t('Choose another save')}</button>${f.code === 'incompatible' ? asMap() : ''}</div>
      <p class="sim-tip">${tip()}</p>`;
  }
  /** a save that is not of this map's moment can be a map of its own */
  const asMap = () => (st.src && !/\.skysave$/i.test(st.src.name) ? `<button class="pill" data-a="asmap">${t('Open the map from this save')}</button>` : '');
  function status(d: SimData) {
    const v = d.v;
    const near = v.verdict === 'near';
    return `<div class="sim-status ${near ? 'near' : 'ok'}"><b>${t(near ? 'Close match' : 'Matches this map')}</b>
      <p>${esc(near ? t('Some objects differ between the two files: they were built, removed or changed in between. Simulation values appear only where the two match exactly.') : t('Every road, junction and building on the map was found in the save, unchanged.'))}</p>
      ${near ? `<p class="sim-note">${esc(t('{roads} of {nroads} roads and {blds} of {nblds} buildings match.', { roads: num(v.segments.verified), nroads: num(v.segments.exported), blds: num(v.buildings.verified), nblds: num(v.buildings.exported) }))}</p><div class="tl-actions">${asMap()}</div>` : ''}
      ${d.savedLanes?.roads ? `<p class="sim-note">${esc(d.savedLanes.exact >= d.savedLanes.roads ? t('Directions now use this save\'s lanes and one-way streets.') : t('Directions now use this save\'s lanes and one-way streets on {pct}% of the road network (by length). The rest are still estimated from road types.', { pct: Math.floor(100 * d.savedLanes.lenShare) }))}</p>` : ''}
      <p class="sim-note">${[d.save.city ? esc(t('Save: {city}', { city: d.save.city })) : '', d.save.gameDate ? esc(t('In game {date}', { date: fmtDate(d.save.gameDate) })) : '', d.save.savedAt ? esc(t('Saved {date}', { date: fmtDate(d.save.savedAt, true) })) : ''].filter(Boolean).join(' · ')}</p></div>`;
  }
  function rulesInfo(d: SimData) {
    const r = d.rulesSummary;
    const parts = r ? [
      r.oneway ? tn(r.oneway, '{n} one-way road', '{n} one-way roads') : '',
      r.speed ? tn(r.speed, '{n} road with a TM:PE speed limit', '{n} roads with TM:PE speed limits') : '',
      r.carRestrict ? (r.restrictBan ? tn(r.carRestrict, '{n} road closed to cars in a direction', '{n} roads closed to cars in a direction') : tn(r.carRestrict, '{n} road restricted for cars (used only if there is no other way)', '{n} roads restricted for cars (used only if there is no other way)')) : '',
      r.uturnBan ? tn(r.uturnBan, '{n} place where U-turns are not allowed', '{n} places where U-turns are not allowed') : '',
      r.turnBan ? tn(r.turnBan, '{n} turn ruled out by lane arrows or lane connections', '{n} turns ruled out by lane arrows or lane connections') : '',
      r.track ? tn(r.track, '{n} track or road with a TM:PE limit for transit', '{n} tracks or roads with TM:PE limits for transit') : '',
    ].filter(Boolean) : [];
    // traffic densities are used (as an opt-in estimate) even when the save has no rules
    const traffic = d.traffic?.ids.length ? esc(t('Traffic density changes travel times only when you switch on traffic-aware routing in Directions, and then only as an estimate.')) : '';
    if (!parts.length && !traffic) return '';
    const rules = parts.length ? esc(t('Directions, reach and closures now follow the traffic rules in your save: {list}.', { list: parts.join(', ') })) + (r!.leftHand ? ' ' + esc(t('Left-hand traffic: one-way directions and per-direction rules aren\'t applied yet.')) : '') : '';
    return `<h4>${t('Used for directions')}</h4><p class="sim-note sim-rules">${[rules, traffic].filter(Boolean).join(' ')}</p>`;
  }
  /** what this save can show (an older .skysave has no resident layers, a Cities: Skylines II save not all of them) */
  function hasLayer(d: SimData, l: Layer) { return l === 'none' || (l === 'traffic' ? !!d.traffic : l === 'zones' ? !!st.now?.zones.length : isArea(l) ? !!d.areas?.[l === 'population' ? 'residents' : l].some(Boolean) : !!d.grids); }
  function layerPicker(d: SimData) {
    const chips = (ls: Layer[]) => ls.filter((l) => hasLayer(d, l)).map((l) => `<button role="radio" aria-checked="${st.layer === l}" data-layer="${l}">${esc(layerName(l))}</button>`).join('');
    return `<div role="radiogroup" aria-label="${esc(t('Map layers'))}"><div class="sim-layers">${chips(LAYERS)}</div>${hasLayer(d, 'population') ? `<h5>${t('Residents')}</h5><div class="sim-layers">${chips(AREA_LAYERS)}</div>` : ''}</div>${legend(st.layer)}`;
  }
  function cityStats(d: SimData) {
    const c = d.city;
    if (!c) return '';
    const edu = ['Uneducated', 'Educated', 'Well educated', 'Highly educated'];
    const tax = c.taxRates;
    const stat = (k: string, v: string, sub = '') => `<div><span>${esc(t(k))}</span><b>${esc(v)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
    return `<h4>${t('Whole city, from the save')}</h4>
      <div class="m-stats sim-stats">
        ${stat('Population', num(c.population))}${stat('Workers', num(c.workers))}${stat('Jobs', num(c.workplaces))}${stat('Unemployment', pct(c.unemploymentPct), t('as the game shows it'))}
        ${stat('Tourists', num(c.tourists), t('as the game shows it'))}${stat('Happiness', pct(c.happiness))}${stat('Crime rate', pct(c.crimeRatePct))}${stat('Average land value', '₡' + num(c.landValue))}${stat('Ground pollution', pct(c.groundPollutionPct))}
      </div>
      <div class="sim-bars">${t('Education')}${c.educationLevels.map((n, i) => `<div class="sim-bar"><span>${esc(t(edu[i]))}</span><i style="--w:${c.educationShares[i]}%"></i><b>${pct(c.educationShares[i])}</b></div>`).join('')}</div>
      <div class="sim-tax"><span>${t('Taxes')}</span>${[['Residential', tax.residentialLow, tax.residentialHigh], ['Commercial', tax.commercialLow, tax.commercialHigh]].map(([k, lo, hi]) => `<div><span>${esc(t(k as string))}</span><b>${lo}% <small>${t('low')}</small> · ${hi}% <small>${t('high')}</small></b></div>`).join('')}<div><span>${t('Industrial')}</span><b>${tax.industrial}%</b></div><div><span>${t('Office')}</span><b>${tax.office}%</b></div></div>`;
  }
  // ---------------------------------------------------------------- places to visit
  /** the save's money, as the game writes it (cents) */
  const cash = (cents: number) => '₡' + (cents / 100).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  /** middle of a lot (its first ring; the last point repeats the first) */
  function at(p: { lot: Feature }): [number, number] {
    const r = (p.lot.geometry.coordinates as [number, number][][])[0].slice(1);
    return [r.reduce((s, q) => s + q[0], 0) / r.length, r.reduce((s, q) => s + q[1], 0) / r.length];
  }
  function placesOf(d: SimData): Pick<typeof st, 'places' | 'crowd' | 'problems'> {
    const c = deps.city(), b = d.buildings;
    if (!c || !b) return { places: [], crowd: [], problems: [] };
    const lots = new Map(c.sources.lots.features.map((f) => [Number(f.properties.id), f]));
    const groupOf = (f: Feature) => Number(f.properties.grp ?? f.properties.id);
    // an asset with a part the save doesn't match has no total to show
    const inSave = new Set(b.ids), partial = new Set(c.sources.lots.features.filter((f) => !inSave.has(Number(f.properties.id))).map(groupOf));
    const group = (id: number) => { const f = lots.get(id), g = f && groupOf(f); return g === undefined || partial.has(g) ? undefined : lots.has(g) ? g : id; };
    const lot = <T extends { group: number }>(p: T) => ({ ...p, lot: lots.get(p.group)! });
    return {
      places: touristPlaces(b, group).map(lot),
      crowd: busyPlaces(b, (id) => (FUN.has(String(lots.get(id)?.properties.srv)) ? group(id) : undefined)).map(lot),
      problems: Array.from(b.problems ?? []).flatMap((mask, i) => { const l = lots.get(b.ids[i]); return mask && l ? [{ mask, lot: l }] : []; }),
    };
  }
  /** parks people visit, matched to the map by id and kind, busiest last week first */
  function parksOf(d: SimData) {
    const c = deps.city(), on = new Map((c?.sources.places.features ?? []).filter((f) => f.properties.kind === 'park').map((f) => [Number(f.properties.pid), f]));
    return (d.city?.parks ?? []).flatMap((p) => { const f = on.get(p.id); return f && VISIT_PARKS[p.type] === f.properties.poi ? [{ p, f }] : []; })
      .sort((a, b) => b.p.weekResidents + b.p.weekTourists - a.p.weekResidents - a.p.weekTourists);
  }
  /** walking tours and sightseeing buses (the only lines with a ticket of their own) */
  function toursOf(d: SimData) {
    return (d.lines ?? []).flatMap((l) => { const m = deps.city()?.meta.lines.find((x) => x.id === l.id); return m && (m.type === 'tour' || l.ticketPrice != null) ? [{ l, m }] : []; })
      .sort((a, b) => b.l.residents + b.l.tourists - a.l.residents - a.l.tourists);
  }
  const hasVisit = (d: SimData) => st.places.length + st.crowd.length + parksOf(d).length + toursOf(d).length > 0;
  /** the ranking that shows */
  const ranked = (): { group: number; n: number; places?: number; lot: Feature }[] => (st.rank === 'all' ? st.crowd : st.places).slice(0, TOP);
  function visit(d: SimData) {
    const top = ranked(), all = st.rank === 'all', parks = parksOf(d), tours = toursOf(d);
    const item = (attr: string, icon: string, name: string, facts: (string | null)[]) => `<button class="visit-row" ${attr}>${icon}<span><b>${esc(name)}</b><small>${esc(facts.filter(Boolean).join(' · '))}</small></span></button>`;
    const pick = st.crowd.length && st.places.length ? `<div class="sim-layers" role="radiogroup" aria-label="${esc(t('Who to count'))}">${([['all', t('All visitors')], ['tourists', t('Tourists')]] as const).map(([v, label]) => `<button role="radio" aria-checked="${st.rank === v}" data-rank="${v}">${esc(label)}</button>`).join('')}</div>` : '';
    return (top.length ? `<h4>${all ? t('Busiest now') : t('Most tourists now')}</h4>${pick}<p class="sim-note">${all ? t('Visitors in shops, parks and sights when the game was saved. Only places that this map and the save both have are ranked.') : t('Tourists visiting or staying there when the game was saved.')}</p>
      <div class="sim-lines">${top.map((p, i) => `<button class="sim-line" data-visit="${p.group}"><i class="rank">${i + 1}</i><span class="nm">${esc(String(p.lot.properties.name))}${p.places && p.places >= CAP_MIN ? ` <small>${esc(t('{p} full', { p: pct(Math.round((p.n / p.places) * 100)) }))}</small>` : p.lot.properties.district ? ` <small>${esc(String(p.lot.properties.district))}</small>` : ''}</span><span class="bar"><i style="width:${(p.n / top[0].n) * 100}%;background:${PIN}"></i></span><b>${num(p.n)}</b></button>`).join('')}</div>` : '')
      + (parks.length ? `<h4>${t('Parks')}</h4>${parks.map(({ p, f }) => { const fee = parkFee(p); return item(`data-park="${p.id}"`, `<img src="${iconDataUrl(String(f.properties.poi))}" alt="">`, String(f.properties.name),
        [t(PARK_NAMES[String(f.properties.poi)]), t('Level {n}', { n: p.level }), t('{n} visitors last week', { n: num(p.weekResidents + p.weekTourists) }), fee === null ? null : t('{price} entry', { price: cash(fee) })]); }).join('')}` : '')
      + (tours.length ? `<h4>${t('Tours')}</h4>${tours.map(({ l, m }) => item(`data-line="${l.id}"`, `<img src="${iconDataUrl(m.type, m.color)}" alt="">`, m.name,
        [m.type === 'tour' ? t('Walking tour') : t('Sightseeing bus'), tn(m.stops, '{n} stop', '{n} stops'), t('{n} passengers per week', { n: num(l.residents + l.tourists) }), l.ticketPrice == null ? null : cash(l.ticketPrice)])).join('')}` : '');
  }
  /** buildings with a problem of the picked kind (or any) that the map draws, major ones first */
  function shownProblems() {
    return st.problems.filter((p) => st.kind === null || p.mask & (1 << st.kind)).sort((a, b) => Number(b.mask > SERIOUS) - Number(a.mask > SERIOUS));
  }
  function problems(d: SimData) {
    const total = d.buildings!.problemTotal!, off = total - st.problems.length;
    if (!total) return `<p class="sim-note">${t('No building had a problem when the game was saved.')}</p>`;
    const n = new Map<number, number>();
    for (const p of st.problems) for (const k of kindsOf(p.mask)) n.set(k, (n.get(k) ?? 0) + 1);
    const kinds = [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0]), list = st.kind === null ? [] : shownProblems();
    return `<h4>${t('Building problems')}</h4><p class="sim-note">${esc(tn(total, '{n} building had a problem icon when the game was saved.', '{n} buildings had a problem icon when the game was saved.'))}${off ? ' ' + esc(t('{n} of them can\'t be shown: they aren\'t on this map, or differ from it.', { n: num(off) })) : ''}</p>
      <p class="ride-key"><span><i style="background:${MAJOR}"></i>${t('Serious')}</span><span><i style="background:${MINOR}"></i>${t('Minor')}</span></p>
      <div class="sim-lines">${kinds.map(([k, c]) => `<button class="sim-line problem" data-kind="${k}" aria-pressed="${st.kind === k}"><span class="nm">${esc(t(problemName(k)))}</span><b>${num(c)}</b></button>${st.kind === k ? list.slice(0, TOP).map((p, i) => `<button class="visit-row" data-problem="${i}"><i class="dot" style="background:${p.mask & SERIOUS ? MAJOR : MINOR}"></i><span><b>${esc(String(p.lot.properties.name))}</b>${p.lot.properties.district ? `<small>${esc(String(p.lot.properties.district))}</small>` : ''}</span></button>`).join('') + (list.length > TOP ? `<p class="sim-note">${esc(t('{n} more on the map', { n: num(list.length - TOP) }))}</p>` : '') : ''}`).join('')}</div>`;
  }
  const fitPins = () => { const p = st.view === 'visit' ? ranked() : st.view === 'problems' ? shownProblems() : []; if (p.length) fitTo(p.map(at), el); };
  /** the pins of the card's list, while it shows: the ranking's numbers, or a dot per building with a problem */
  function pinAt(p: { x: number; y: number }) {
    const f = map.getLayer(VISIT) && map.queryRenderedFeatures([[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]], { layers: [VISIT] })[0];
    return f && (st.view === 'visit' ? ranked()[Number(f.properties.rank)]?.lot : shownProblems()[Number(f.properties.rank)]?.lot);
  }
  function hidePins() { for (const id of [VISIT + '-n', VISIT]) if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(VISIT)) map.removeSource(VISIT); }
  function syncPins() {
    const visit = st.view === 'visit', on = st.open && !!st.data && (visit ? ranked() : st.view === 'problems' ? shownProblems() : []).length > 0;
    const key = [st.view, st.rank, st.kind].join();
    if (on === !!map.getSource(VISIT) && (!on || key === st.pins)) return;
    hidePins();
    if (!on) return;
    st.pins = key;
    if (!visit) {
      map.addSource(VISIT, { type: 'geojson', data: { type: 'FeatureCollection', features: shownProblems().map((p, i) => ({ type: 'Feature', properties: { rank: i, major: p.mask & SERIOUS ? 1 : 0 }, geometry: { type: 'Point', coordinates: at(p) } })) } });
      map.addLayer({ id: VISIT, type: 'circle', source: VISIT, layout: { 'circle-sort-key': ['get', 'major'] }, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 8], 'circle-color': ['case', ['==', ['get', 'major'], 1], MAJOR, MINOR], 'circle-stroke-width': 1.5, 'circle-stroke-color': '#fff' } });
      return;
    }
    map.addSource(VISIT, { type: 'geojson', data: { type: 'FeatureCollection', features: ranked().map((p, i) => ({ type: 'Feature', properties: { n: String(i + 1), rank: i }, geometry: { type: 'Point', coordinates: at(p) } })) } });
    map.addLayer({ id: VISIT, type: 'circle', source: VISIT, layout: { 'circle-sort-key': ['-', ['get', 'rank']] }, paint: { 'circle-radius': 11, 'circle-color': PIN, 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' } });
    map.addLayer({ id: VISIT + '-n', type: 'symbol', source: VISIT, layout: { 'text-field': ['get', 'n'], 'text-font': ['Pretendard Bold'], 'text-size': 12, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#fff' } });
  }
  function ridership(d: SimData) {
    const c = deps.city();
    if (!d.lines?.length || !c) return '';
    const rows = d.lines.map((l) => ({ l, m: c.meta.lines.find((x) => x.id === l.id) })).filter((x) => x.m && x.m.type !== 'air').sort((a, b) => (b.l.residents + b.l.tourists) - (a.l.residents + a.l.tourists));
    if (!rows.length) return '';
    const max = Math.max(1, ...rows.map((r) => r.l.residents + r.l.tourists));
    return `<h4>${t('Transit ridership')}</h4><p class="sim-note">${t('Passengers per week, as the game\'s line panel shows them.')}</p>
      <div class="sim-lines">${rows.map(({ l, m }) => { const tot = l.residents + l.tourists; return `<button class="sim-line" data-line="${l.id}"><i class="dot" style="background:${m!.color}"></i><span class="nm">${esc(m!.name)}</span><span class="bar"><i style="width:${(tot / max) * 100}%;background:${m!.color}"></i></span><b>${num(tot)}</b></button>`; }).join('')}</div>`;
  }
  /** a Cities: Skylines II map: who is on the lines at that moment (the save has no weekly figures) */
  function peopleNow({ people }: CityNow) {
    const sum = (k: 'residents' | 'workers' | 'jobs' | 'students') => people.reduce((n, b) => n + b[k], 0), all = sum('residents');
    if (!all) return '';
    const stat = (k: string, v: string) => `<div><span>${esc(t(k))}</span><b>${esc(v)}</b></div>`;
    return `<h4>${t('Residents')}</h4><div class="m-stats sim-stats">${stat('Population', num(all))}${stat('Happiness', pct(Math.round(people.reduce((n, b) => n + b.residents * Math.max(0, b.happy), 0) / all)))}${stat('Workers', num(sum('workers')))}${stat('Jobs', num(sum('jobs')))}${stat('Students', num(sum('students')))}</div>`;
  }
  function ridersNow(now: CityNow) {
    const lines = deps.city()?.meta.lines ?? [], rows = now.lines.flatMap((l) => { const m = lines.find((x) => x.id === l.id); return m ? [{ l, m }] : []; }).sort((a, b) => b.l.riders - a.l.riders);
    if (!rows.length) return `<p class="sim-note">${esc(t('This city has no transit lines.'))}</p>`;
    const max = Math.max(1, ...rows.map((r) => r.l.riders)), sum = (k: 'riders' | 'waiting' | 'vehicles') => num(rows.reduce((n, r) => n + r.l[k], 0));
    return `<h4>${t('Transit ridership')}</h4>${row('Passengers aboard', sum('riders'))}${row('Waiting at stops', sum('waiting'))}${row('Vehicles', sum('vehicles'))}<p class="sim-note">${esc(t('Passengers aboard each line when the game was saved.'))}</p>
      <div class="sim-lines">${rows.map(({ l, m }) => `<button class="sim-line" data-line="${l.id}"><i class="dot" style="background:${m.color}"></i><span class="nm">${esc(m.name)}</span><span class="bar"><i style="width:${(l.riders / max) * 100}%;background:${m.color}"></i></span><b>${num(l.riders)}</b></button>`).join('')}</div>`;
  }
  /** the animations and following a citizen; vehicles may have a way to show when no citizen does */
  const moving = (d: SimData) => flow.rowsHtml(d.follow, d.hauls) + (d.follow ? follow.rowHtml(d.follow) : '');
  /** the save itself, folded away: which one it is, what it changes in Directions, another one, export */
  function manage(d: SimData, open: boolean) {
    const near = d.v.verdict === 'near', date = d.save.gameDate ? t('In game {date}', { date: fmtDate(d.save.gameDate) }) : t('Matches this map');
    // a save that only nearly matches says so in full
    return `${near ? status(d) : ''}<details class="sim-save"${open ? ' open' : ''}><summary>${near ? '' : `<svg viewBox="0 0 24 24" role="img" aria-label="${esc(t('Matches this map'))}"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>${esc(date)} · `}<b>${esc(t('Manage save'))}</b></summary>
      ${near ? '' : status(d)}
      <div class="tl-actions"><button class="pill" data-a="pick">${t('Choose another save')}</button><button class="pill" data-a="export">${t('Export .skysave')}</button><button class="pill" data-a="remove">${t('Remove city data')}</button></div>
      <p class="sim-note">${esc(t('A .skysave keeps what Skyline Map uses from this save (and your fares and toll prices) in a small file that opens with this map export.'))}</p>${rulesInfo(d)}</details>`;
  }
  const radios = (cls: string, label: string, of: [View, string][], on: (v: View) => boolean) => of.length < 2 ? '' : `<div class="${cls}" role="radiogroup" aria-label="${esc(label)}">${of.map(([v, name]) => `<button role="radio" aria-checked="${on(v)}" data-view="${v}">${esc(name)}</button>`).join('')}</div>`;

  function render() {
    syncChip(); syncPins();
    if (!st.open) return;
    let body: string;
    if (st.busy) body = `<p class="sim-lede">${esc(t('Reading {file}…', { file: st.file }))}</p><p class="tl-msg">${esc(st.step ? t(st.step) + '…' : '')}</p><div class="sim-progress"><i></i></div>`;
    else if (st.fail) body = failure(st.fail);
    else if (!st.data) body = intro();
    else {
      const d = st.data;
      const un = d.unavailable.map((k) => t(k === 'buildings' ? 'building occupancy' : k === 'transit' ? 'transit ridership' : k === 'tmpe' ? 'traffic rules' : k === 'city' ? 'city statistics' : k === 'vehicles' ? 'traffic by direction' : 'map layers'));
      const listed = (v: View) => v === 'visit' || v === 'problems';
      const has: Record<View, boolean> = { moves: !!moving(d), layers: LAYERS.concat(AREA_LAYERS).some((l) => l !== 'none' && hasLayer(d, l)), stats: true, visit: hasVisit(d), problems: !!d.buildings?.problems };
      const views = (Object.keys(has) as View[]).filter((v) => has[v]), places = views.filter(listed);
      if (!has[st.view]) st.view = views[0];
      const name: Record<View, string> = { moves: t('On the move'), layers: t('Map layers'), stats: t('Statistics'), visit: t('Places to visit'), problems: t('Building problems') };
      body = (st.now ? `<p class="sim-note">${esc([t('From the save itself, at the moment it was made.'), st.now.year ? t('In-game year {year}', { year: String(st.now.year) }) : ''].filter(Boolean).join(' '))}</p>` : manage(d, !!el.querySelector<HTMLDetailsElement>('.sim-save')?.open))
        + radios('sim-tabs', t('City data'), views.filter((v) => v !== places[1]).map((v) => [v, listed(v) ? t('Places') : name[v]]), (v) => v === st.view || (listed(v) && listed(st.view)))
        + radios('sim-layers sim-views', t('Places'), listed(st.view) ? places.map((v) => [v, name[v]]) : [], (v) => v === st.view)
        + (st.view === 'moves' ? moving(d) : st.view === 'layers' ? layerPicker(d) : st.view === 'stats' ? st.now ? peopleNow(st.now) + ridersNow(st.now) : saves.rowHtml() + cityStats(d) + ridership(d) : st.view === 'visit' ? visit(d) : problems(d))
        + (un.length ? `<p class="sim-note">${esc(t('Some data couldn\'t be read from this save: {list}.', { list: un.join(', ') }))}</p>` : '');
    }
    // a choice in the list keeps its place; another tab starts at the top
    const top = st.shown === st.view ? el.querySelector('.sim-scroll')?.scrollTop ?? 0 : 0;
    st.shown = st.view;
    el.setAttribute('aria-label', t('City data'));
    el.innerHTML = `${head()}<div class="sim-scroll">${body}</div>`;
    el.querySelector('.sim-scroll')!.scrollTop = top;
    sheet.refresh();
  }
  /** on a phone, what was just opened isn't left below the edge */
  const raise = () => { if (sheet.snap === 'peek') sheet.to('half'); else sheet.refresh(); };
  el.addEventListener('click', (e) => {
    const tg = e.target as HTMLElement;
    if (tg.closest('summary')) requestAnimationFrame(raise); // once it has opened
    const a = (tg.closest('[data-a]') as HTMLElement | null)?.dataset.a;
    if (a === 'close') return close();
    if (a === 'pick') return input.click();
    if (a === 'asmap') { const f = st.src; close(); if (f) deps.openMap(f); return; }
    if (a === 'export') {
      void skysave(true).then((b) => {
        if (!b) return;
        const name = skysaveName(), url = URL.createObjectURL(b), link = document.createElement('a');
        link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
        deps.toast(t('Exported {file}', { file: name }));
      });
      return;
    }
    if (a === 'remove') { clear(); st.fail = null; st.layer = 'none'; render(); deps.toast(t('City data removed')); return; }
    const l = (tg.closest('[data-layer]') as HTMLElement | null)?.dataset.layer as Layer | undefined;
    if (l) { st.layer = l; draw(); render(); return; }
    const v = (tg.closest('[data-view]') as HTMLElement | null)?.dataset.view as View | undefined;
    if (v) { if (v !== st.view && !(tg.closest('.sim-tabs') && tg.closest('[aria-checked="true"]'))) { st.view = v; render(); fitPins(); } raise(); return; }
    const rank = (tg.closest('[data-rank]') as HTMLElement | null)?.dataset.rank as 'all' | 'tourists' | undefined;
    if (rank) { if (rank !== st.rank) { st.rank = rank; render(); fitPins(); } return; }
    const kind = (tg.closest('[data-kind]') as HTMLElement | null)?.dataset.kind;
    if (kind) { st.kind = st.kind === +kind ? null : +kind; render(); fitPins(); return; }
    const pb = (tg.closest('[data-problem]') as HTMLElement | null)?.dataset.problem;
    if (pb) { const p = shownProblems()[+pb]; if (p) { close(); deps.openPlace(p.lot, 'lots'); } return; }
    const bld = (tg.closest('[data-visit]') as HTMLElement | null)?.dataset.visit;
    if (bld) { const p = ranked().find((x) => x.group === +bld); if (p) { close(); deps.openPlace(p.lot, 'lots'); } return; }
    const pk = (tg.closest('[data-park]') as HTMLElement | null)?.dataset.park;
    if (pk) { const p = st.data && parksOf(st.data).find((x) => x.p.id === +pk); if (p) { close(); deps.openPlace(p.f, 'park-label'); } return; }
    const time = (tg.closest('[data-time]') as HTMLElement | null)?.dataset.time;
    if (time) { timeOf(time === 'day' ? 'day' : (+time as 0 | 1 | 2 | 3)); draw(); syncChip(); render(); return; }
    if (tg.matches('[data-tdir]')) { deps.onTrafficMode?.((tg as HTMLInputElement).checked ? 'directional' : 'combined'); return; }
    if (tg.matches('[data-tstyle]')) { deps.onTrafficStyle?.((tg as HTMLInputElement).checked ? 'simple' : 'gradient'); return; }
    const line = (tg.closest('[data-line]') as HTMLElement | null)?.dataset.line;
    if (line) { close(); deps.selectLine(+line); } // its panel opens where this card is
  });

  // ---------------------------------------------------------------- commute view
  const follow = createFollow(map, {
    city: deps.city, loaded: () => !!st.data, toast: deps.toast, placeName: deps.placeName, modeName: deps.modeName, closePanel: deps.closePanel,
    ask: (building, not) => deps.worker.postMessage({ type: 'follow', id: ++st.commuteReq, building, not }),
    openPanel: (...a) => { close(); deps.openPanel(...a); },
    openPlace: (f) => deps.openPlace(f, 'lots'),
    fit: (pts) => fitTo(pts, document.getElementById('panel')!), section: (rows) => section(rows),
  });
  const flow = createFlow(map, {
    loaded: () => !!st.data, closePanel: deps.closePanel,
    ask: (of) => deps.worker.postMessage({ type: 'flow', id: ++st.commuteReq, of }),
    openPanel: (...a) => { close(); deps.openPanel(...a); },
    fit: (pts) => fitTo(pts, document.getElementById('panel')!), section: (rows) => section(rows), toast: deps.toast,
    title: () => { const s = st.data?.save; return { city: deps.city()?.meta.name ?? s?.city ?? '', date: s?.gameDate ? t('In game {date}', { date: fmtDate(s.gameDate) }) : '' }; },
  });
  function hideCommute() {
    st.commuteReq++; st.commute = null; follow.hide(); flow.hide(); board.close();
    for (const id of [COMMUTE + '-line', COMMUTE + '-dot', COMMUTE + '-stop']) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(COMMUTE)) map.removeSource(COMMUTE);
  }
  function askCommute(building: number, kind: CommuteKind) {
    hideCommute();
    deps.worker.postMessage({ type: 'commute', id: st.commuteReq, building, kind });
  }
  /** show all of these points, clear of a card: on the left on wide screens, a bottom sheet on phones (the cards' own breakpoint) */
  function fitTo(pts: [number, number][], card: HTMLElement, maxZoom = 16) {
    const phone = isPhone(), x = pts.map((p) => p[0]), y = pts.map((p) => p[1]);
    map.fitBounds([[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]], { maxZoom, duration: 600,
      padding: { top: phone ? 135 : 90, bottom: phone ? Math.min(innerHeight * 0.6, Math.max(60, innerHeight - card.getBoundingClientRect().top + 20)) : 60, left: phone ? 30 : 440, right: phone ? 30 : 70 } });
  }
  function drawCommute(c: Commute) {
    const features = c.places.flatMap((p) => [
      { type: 'Feature' as const, properties: { n: p.n }, geometry: { type: 'LineString' as const, coordinates: [c.from, p.at] } },
      { type: 'Feature' as const, properties: { n: p.n }, geometry: { type: 'Point' as const, coordinates: p.at } },
    ]);
    if (!map.getSource(COMMUTE)) map.addSource(COMMUTE, { type: 'geojson', data: { type: 'FeatureCollection', features } });
    const col = COMMUTE_COLOR[c.kind], b = before();
    // a busier home or workplace gets a thicker line and a bigger dot
    if (!map.getLayer(COMMUTE + '-line')) map.addLayer({ id: COMMUTE + '-line', type: 'line', source: COMMUTE, filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': col, 'line-opacity': 0.35, 'line-width': ['interpolate', ['linear'], ['get', 'n'], 1, 0.8, 20, 3, 100, 6] } }, b);
    if (!map.getLayer(COMMUTE + '-dot')) map.addLayer({ id: COMMUTE + '-dot', type: 'circle', source: COMMUTE, filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-color': col, 'circle-opacity': 0.8, 'circle-radius': ['interpolate', ['linear'], ['sqrt', ['get', 'n']], 1, 2.5, 10, 9], 'circle-stroke-width': 1, 'circle-stroke-color': '#fff' } }, b);
  }
  function showCommute(c: Commute | null) {
    const box = document.querySelector<HTMLElement>('#panel .p-commute');
    if (!c) {
      if (box) { box.querySelector('.p-commute-out')!.innerHTML = `<p>${esc(t('Not available for this building'))}</p>`; box.querySelectorAll('[data-commute]').forEach((x) => x.setAttribute('aria-pressed', 'false')); }
      deps.onPanelResize?.();
      return;
    }
    st.commute = () => drawCommute(c);
    st.commute();
    if (c.places.length) {
      fitTo([c.from, ...c.places.map((p) => p.at)], document.getElementById('panel')!, map.getZoom() + 1);
    }
    if (!box || Number(box.dataset.bld) !== c.building) return;
    const v = { n: num(c.total), m: num(c.places.length) }, b = st.now?.people[st.bld.get(c.building) ?? -1];
    const rest = b && c.kind === 'workers' ? b.workers - c.total : 0; // (commuters from outside, mostly)
    const head = c.kind === 'workers' ? t('{n} employees from {m} homes', v) : c.kind === 'students' ? t('{n} students from {m} homes', v)
      : c.kind === 'jobs' ? t('{n} residents work at {m} places', v) : t('{n} residents study at {m} schools', v);
    box.querySelector('.p-commute-out')!.innerHTML = c.total
      ? `<p><b>${esc(head)}</b><br>${esc(t('Half are within {d} in a straight line (an estimate of distance, not of travel time).', { d: fmtDist(c.median) }))}${rest > 0 ? `<br>${esc(t('{n} more have no home in the city.', { n: num(rest) }))}` : ''}</p><button class="link-btn" data-commute-hide>${esc(t('Hide from map'))}</button>`
      : `<p>${esc(t('Nobody on the map is linked to this building in the save.'))}</p>`;
    deps.onPanelResize?.();
  }
  /** a line's riders: a line per flow, blue where they set off and red where they are going, and a ring at each stop they get off at */
  function drawRiders(r: LineRiders) {
    const point = (at: [number, number], k: string, n: number) => ({ type: 'Feature' as const, properties: { k, n }, geometry: { type: 'Point' as const, coordinates: at } });
    const features = [
      ...r.flows.map((f) => ({ type: 'Feature' as const, properties: { k: 'flow', n: f.n }, geometry: { type: 'LineString' as const, coordinates: [r.from[f.from].at, r.to[f.to].at] } })),
      ...r.from.map((x) => point(x.at, 'from', x.n)), ...r.to.map((x) => point(x.at, 'to', x.n)), ...r.off.map((x) => point(x.at, 'off', x.n)),
    ];
    if (!map.getSource(COMMUTE)) map.addSource(COMMUTE, { type: 'geojson', lineMetrics: true, data: { type: 'FeatureCollection', features } });
    const b = before(), n: ExpressionSpecification = ['get', 'n'];
    if (!map.getLayer(COMMUTE + '-line')) map.addLayer({ id: COMMUTE + '-line', type: 'line', source: COMMUTE, filter: ['==', ['get', 'k'], 'flow'],
      paint: { 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, RIDE_FROM, 1, RIDE_TO], 'line-opacity': ['interpolate', ['linear'], n, 1, 0.1, 5, 0.45, 15, 0.75], 'line-width': ['interpolate', ['linear'], n, 1, 0.8, 20, 3, 100, 7] } }, b);
    if (!map.getLayer(COMMUTE + '-dot')) map.addLayer({ id: COMMUTE + '-dot', type: 'circle', source: COMMUTE, filter: ['in', ['get', 'k'], ['literal', ['from', 'to']]],
      paint: { 'circle-color': ['match', ['get', 'k'], 'from', RIDE_FROM, RIDE_TO], 'circle-opacity': 0.7, 'circle-radius': ['interpolate', ['linear'], ['sqrt', n], 1, 2.5, 10, 9] } }, b);
    if (!map.getLayer(COMMUTE + '-stop')) map.addLayer({ id: COMMUTE + '-stop', type: 'circle', source: COMMUTE, filter: ['==', ['get', 'k'], 'off'],
      paint: { 'circle-color': '#fff', 'circle-opacity': 0.9, 'circle-radius': ['interpolate', ['linear'], ['sqrt', n], 1, 4, 20, 16], 'circle-stroke-width': 2.5, 'circle-stroke-color': '#202124' } }, b);
  }
  function showRiders(r: LineRiders | null) {
    const box = document.querySelector<HTMLElement>('#panel .p-commute');
    if (!r) {
      if (box) { box.querySelector('.p-commute-out')!.innerHTML = `<p>${esc(t('Not available for this line'))}</p>`; box.querySelector('[data-riders]')?.setAttribute('aria-pressed', 'false'); }
      deps.onPanelResize?.();
      return;
    }
    st.commute = () => drawRiders(r);
    st.commute();
    const pts = [...r.from, ...r.to, ...r.off].map((x) => x.at);
    if (pts.length) fitTo(pts, document.getElementById('panel')!);
    if (!box || Number(box.dataset.riders) !== r.line) return;
    const lines = deps.city()?.meta.lines ?? [], sum = (l: { n: number }[]) => l.reduce((n, x) => n + x.n, 0);
    const named = r.off.filter((o) => o.name).slice(0, 6), next = r.next.flatMap((x) => { const l = lines.find((q) => q.id === x.line); return l ? [{ l, n: x.n }] : []; }).slice(0, 5);
    const noLine = r.next.find((x) => !lines.some((l) => l.id === x.line))?.n ?? 0; // riders.ts OTHER
    const rest = (n: number, label: string) => (n ? `<div class="arr-row"><span class="nm">${esc(label)}</span><span class="when">${num(n)}</span></div>` : '');
    const legend = `<p class="ride-key"><span><i style="background:${RIDE_FROM}"></i>${esc(t('Where they set off'))}</span><span><i style="background:${RIDE_TO}"></i>${esc(t('Where they are going'))}</span><span><i class="ring"></i>${esc(t('Where they get off'))}</span></p>`;
    const offs = named.length ? `<h4 class="arr-h">${t('Getting off at')}</h4>${named.map((o) => `<button class="arr-row" data-stop="${esc(o.name!)}"><span class="nm"><b>${esc(o.name!)}</b>${o.change ? `<small>${esc(t('{n} change here', { n: num(o.change) }))}</small>` : ''}</span><span class="when"><b>${num(o.n)}</b></span></button>`).join('')}${rest(sum(r.off) - sum(named), t('Other stops'))}` : '';
    const nexts = r.next.length ? `<h4 class="arr-h">${t('Changing to')}</h4>${next.map(({ l, n }) => `<button class="arr-row" data-line="${l.id}"><i class="swatch" style="background:${l.color}"></i><span class="nm"><b>${esc(l.name)}</b></span><span class="when"><b>${num(n)}</b></span></button>`).join('')}${rest(sum(r.next) - sum(next) - noLine, t('Other lines'))}${rest(noLine, t('Services that aren\'t a line on this map, such as cable cars'))}` : '';
    const notes = [t('{n} of {total} riders change to another line or service right after this one.', { n: num(sum(r.next)), total: num(r.total) }),
      r.outside ? t('{n} are coming from or going to places outside the city, which aren\'t on the map.', { n: num(r.outside) }) : '',
      r.unknown ? t('For {n}, the map doesn\'t have the place they set off from or are going to.', { n: num(r.unknown) }) : '',
      t('From the trip each rider was on when the game was saved.')].filter(Boolean).join(' ');
    box.querySelector('.p-commute-out')!.innerHTML = r.total ? `${legend}${offs}${nexts}<p>${esc(notes)}</p><button class="link-btn" data-commute-hide>${esc(t('Hide from map'))}</button>` : `<p>${esc(t('Nobody was on this line.'))}</p>`;
    deps.onPanelResize?.();
  }
  // the buttons live in the place panel (main.ts), not in this card
  document.addEventListener('click', (e) => {
    const tg = e.target as HTMLElement;
    if (tg.closest('[data-commute-hide]')) {
      hideCommute();
      const box = document.querySelector('#panel .p-commute');
      if (box) { box.querySelector('.p-commute-out')!.innerHTML = ''; box.querySelectorAll('button[aria-pressed]').forEach((x) => x.setAttribute('aria-pressed', 'false')); }
      return;
    }
    const rb = tg.closest<HTMLElement>('button[data-riders]');
    if (rb) {
      const box = rb.closest<HTMLElement>('.p-commute')!;
      rb.setAttribute('aria-pressed', 'true');
      box.querySelector('.p-commute-out')!.innerHTML = `<p>${esc(t('Reading the save…'))}</p>`;
      deps.onPanelResize?.();
      hideCommute();
      deps.worker.postMessage({ type: 'riders', id: st.commuteReq, line: Number(rb.dataset.riders) });
      return;
    }
    const b = tg.closest<HTMLElement>('[data-commute]');
    if (!b) return;
    const box = b.closest<HTMLElement>('.p-commute')!;
    box.querySelectorAll('[data-commute]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    box.querySelector('.p-commute-out')!.innerHTML = `<p>${esc(t('Reading the save…'))}</p>`;
    deps.onPanelResize?.();
    askCommute(Number(box.dataset.bld), b.dataset.commute as CommuteKind);
  });

  // ---------------------------------------------------------------- info panel rows
  const row = (k: string, v: string) => `<div class="p-row"><span>${esc(t(k))}</span><span>${esc(v)}</span></div>`;
  const section = (rows: string) => rows ? `<div class="p-sim"><div class="p-sim-h">${t('From your save')}${st.data?.save.gameDate ? ` · ${esc(t('In game {date}', { date: fmtDate(st.data.save.gameDate) }))}` : ''}</div>${rows}</div>` : '';
  const unmatched = () => `<div class="p-sim muted"><div class="p-sim-h">${t('From your save')}</div><p>${t('This object doesn\'t match the save, so no city data is shown for it.')}</p></div>`;

  const ofPlaces = (n: number, places = 0) => (places >= CAP_MIN ? `${num(n)} / ${num(places)}` : num(n));
  const lotOf = (id: number) => deps.city()?.sources.lots.features.find((f) => f.properties.id === id)?.properties;
  /** the asset a building is part of (the map selects it as a whole) */
  const groupId = (id: number) => Number(lotOf(id)?.grp ?? id);
  /** tourists at that asset */
  function touristRows(id: number) {
    const p = st.places.find((x) => x.group === groupId(id));
    if (!p) return '';
    const kinds = p.types.slice(1).some(Boolean) ? `<div class="p-row sub"><span></span><span>${esc(p.types.flatMap((n, k) => (n ? [`${t(TOURIST_NAMES[k])} ${num(n)}`] : [])).join(' · '))}</span></div>` : '';
    return row(Number(p.lot.properties.nparts) > 1 ? 'Tourists now, whole place' : 'Tourists now', num(p.n)) + kinds;
  }
  /** the place panel's rows for a park area; nothing for one the save doesn't have, or that isn't for visitors */
  function parkHtml(pid: number) {
    const x = st.data && parksOf(st.data).find((q) => q.p.id === pid);
    if (!x) return '';
    const { p } = x, fee = parkFee(p);
    return section(row('Level', num(p.level)) + row('Visitors last week', num(p.weekResidents + p.weekTourists))
      + `<div class="p-row sub"><span></span><span>${esc(t('{res} residents · {tour} tourists', { res: num(p.weekResidents), tour: num(p.weekTourists) }))}</span></div>`
      + (fee === null ? '' : row('Entrance fee, average last week', cash(fee))) + row('Visitors since it opened', num(p.totalVisitors)) + (p.attraction === undefined ? '' : row('Attractiveness', num(p.attraction))));
  }
  const ZONED = new Set(['Residential', 'Commercial', 'Industrial', 'Office']);
  function buildingHtml(id: number) {
    const d = st.data;
    if (d && st.now) return nowBuilding(id, d);
    if (!d?.buildings) return '';
    const i = st.bld.get(id);
    if (i === undefined) return unmatched();
    const b = d.buildings, has = (a: Int32Array) => a[i] >= 0;
    const bad = kindsOf(b.problems?.[i] ?? 0).map((k) => t(problemName(k))).join(' · ');
    let rows = bad ? row(b.problems![i] & SERIOUS ? 'Serious problem' : 'Problem', bad) : '';
    if (has(b.residents)) rows += row('Residents', num(b.residents[i]));
    if (has(b.homes) && b.homes[i] > 0) rows += row('Households', `${num(b.households[i])} / ${num(b.homes[i])}`);
    if (has(b.workers)) rows += row('Workers now', num(b.workers[i]));
    if (has(b.students)) rows += row('Students', num(b.students[i]));
    if (has(b.visitors)) rows += row('Visitors now', ofPlaces(b.visitors[i], b.visitPlaces?.[i]));
    const whole = st.crowd.find((p) => p.group === groupId(id));
    if (whole && Number(whole.lot.properties.nparts) > 1) rows += row('Visitors now, whole place', ofPlaces(whole.n, whole.places));
    rows += touristRows(id);
    // only zoned buildings have one: the game sets Building.m_happiness in the residential, commercial, industrial and office
    // AIs alone (their SimulationStepActive), so a school's or hospital's 0 is an unused field, not a value
    if (ZONED.has(String(lotOf(id)?.srv)) && (has(b.residents) || has(b.workers))) rows += row('Happiness', pct(b.happiness[i]));
    // commute view: whom this building links to across the city (worker: sim/people.ts)
    const kinds: [CommuteKind, string][] = [];
    if (has(b.workers)) kinds.push(['workers', t('Where employees live')]);
    if (has(b.students)) kinds.push(['students', t('Where students live')]);
    if (b.homes[i] > 0) kinds.push(['jobs', t('Where residents work')], ['schools', t('Where residents study')]);
    rows += commuteBox(id, kinds, d);
    return section(rows);
  }
  function commuteBox(id: number, kinds: [CommuteKind, string][], d: SimData) {
    if (!((kinds.length && d.commute) || d.follow)) return '';
    return `<div class="p-commute" data-bld="${id}"><div class="p-actions">${d.commute ? kinds.map(([k, label]) => `<button class="pill" data-commute="${k}" aria-pressed="false">${esc(label)}</button>`).join('') : ''}${d.follow ? `<button class="pill" data-follow="here" data-bld="${id}">${esc(t('Follow someone here'))}</button>` : ''}</div><div class="p-commute-out"></div></div>`;
  }
  /** who lives, works and studies in a building of a Cities: Skylines II save */
  function nowBuilding(id: number, d: SimData) {
    const b = st.now!.people[st.bld.get(id) ?? -1], kinds: [CommuteKind, string][] = [];
    if (!b) return '';
    let rows = '';
    if (b.residents) rows += row('Residents', num(b.residents)) + (b.young ? row('Children and teens', num(b.young)) : '') + (b.senior ? row('Seniors', num(b.senior)) : '') + row('Happiness', pct(b.happy));
    if (b.workers || b.jobs) rows += row('Workers', b.jobs ? `${num(b.workers)} / ${num(b.jobs)}` : num(b.workers));
    if (b.students) rows += row('Students', num(b.students));
    if (b.workers) kinds.push(['workers', t('Where employees live')]);
    if (b.students) kinds.push(['students', t('Where students live')]);
    if (b.away) kinds.push(['jobs', t('Where residents work')], ['schools', t('Where residents study')]);
    return section(rows + commuteBox(id, kinds, d));
  }
  function nowRoad(id: number, oneWay: boolean) {
    const r = st.roads.get(id);
    if (!r) return '';
    const sub = (h: number, v: number) => `<div class="p-row sub"><span>${esc(t(COMPASS[h % 8]))}</span><span>${pct(v)}</span></div>`;
    const times = [r.t0, r.t1, r.t2, r.t3];
    return section(row('Cars slowed by', pct(r.slow)) + (!oneWay && r.f >= 0 && r.b >= 0 ? sub(r.head, r.f) + sub(r.head + 4, r.b) : '')
      + (times.some((v) => v >= 0) ? `<div class="p-row sub"><span>${esc(t('By time of day'))}</span></div><div class="p-times">${times.map((v, q) => `<div><i style="--h:${Math.max(0, v)}%"></i><b>${v < 0 ? '–' : pct(v)}</b><small>${TIMES[q]}</small></div>`).join('')}</div>` : '')
      + row('Traffic', t('More than on {n}% of roads', { n: num(r.busy) })));
  }
  /** `oneWay`: the road carries traffic one way only (then its single value is that direction's) */
  function roadHtml(id: number, oneWay = false) {
    const d = st.data;
    if (!d) return '';
    const tv = st.traffic.get(id), f = d.roadFacts?.get(id);
    if (st.now) return nowRoad(id, oneWay);
    if (tv === undefined && !f) return unmatched();
    let rows = '';
    // .vellummap: the road type the save names, and its lanes where Skyline Map knows that type (same values as a .cslmap)
    if (f) {
      rows += row('Road type', f.prefab);
      if (f.lanes !== undefined) {
        if (f.lanes) rows += row('Lanes', num(f.lanes));
        if (f.speed) rows += row('Speed limit', fmtSpeed(f.speed));
        if (f.oneway) rows += row('One-way', t('Yes'));
      }
      if (f.bike) rows += row('Bike lane', t('Yes'));
    }
    if (tv !== undefined) rows += row('Traffic', pct(tv));
    // Directional display: what this road has, by direction: an estimate, the combined value as fallback, or nothing
    let dirNote = '';
    if (st.mode === 'directional' && tv !== undefined && !oneWay) {
      const x = st.dir.get(id);
      if (x?.ok) {
        const head = (o: number) => t(COMPASS[o % 8]);
        const side = (v: number, q: boolean) => pct(v) + (q ? ' · ' + t('waiting at the lights') : '');
        rows += `<div class="p-row sub"><span>${esc(head(x.h))}</span><span>${esc(side(x.f, !!(x.q & 1)))}</span></div><div class="p-row sub"><span>${esc(head(x.h + 4))}</span><span>${esc(side(x.b, !!(x.q & 2)))}</span></div>`;
        dirNote = t('Directions are estimated from the vehicles in your save, not measured by the game.');
      } else rows += row('By direction', x ? t('Not enough vehicles to tell: combined value shown') : d.trafficDir ? t('Not available for this road') : t('Not available for this save'));
    }
    const tm = st.tm.get(id);
    if (tm) {
      if (tm.kmh.length) rows += row('Speed limit (TM:PE)', tm.kmh.map((k) => (k >= 1000 ? t('No limit') : fmtSpeed(k))).join(' · '));
      else if (tm.typeDefault !== null) rows += row('Default speed for this road type (TM:PE)', fmtSpeed(tm.typeDefault));
      if (tm.parking && !(tm.parking[0] && tm.parking[1])) rows += row('Parking', tm.parking[0] || tm.parking[1] ? t('One side only') : t('Not allowed'));
    }
    if (dirNote) rows += `<p class="p-sim-note">${esc(dirNote)}</p>`;
    if (f && f.lanes === undefined && f.prefab) rows += `<p class="p-sim-note">${esc(t('Skyline Map doesn\'t know this road type, so its lanes and speed limit aren\'t shown.'))}</p>`;
    return section(rows);
  }
  /** a station's or stop's next vehicles on a full-screen board, one row each, soonest first */
  const board = document.createElement('dialog');
  board.className = 'board'; document.body.append(board);
  board.addEventListener('click', (e) => { if (e.target === board || (e.target as HTMLElement).closest('.board-x')) board.close(); });
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('#panel [data-board]');
    if (b) openBoard(b.dataset.board!.split(',').map(Number), document.querySelector('#panel .p-title')?.textContent ?? '');
  });
  const wayOf = (a: Arrival) => (a.to ? t('to {place}', { place: a.to }) : a.via ? t('via {place}', { place: a.via }) : a.dir === undefined ? '' : t(COMPASS[a.dir]));
  /** a line of a group: the group's name first, its own under it */
  const lineName = (l: { id: number; name: string }) => { const g = deps.groupName(l.id); return g && g !== l.name ? `${esc(g)}<small>${esc(l.name)}</small>` : esc(l.name); };
  function openBoard(stops: number[], name: string) {
    const lines = deps.city()?.meta.lines, seen = new Set<string>(), date = st.data?.save.gameDate;
    const rows = stops.flatMap((s) => st.data?.arrivals?.get(s) ?? []).sort((a, b) => a.eta - b.eta)
      // the same vehicle at the station's next platform; once more on its way back, as in arrivalsHtml
      .filter((a) => { const k = `${a.line}:${wayOf(a)}:${a.v}`; return !seen.has(k) && !!seen.add(k); })
      .flatMap((a) => { const l = lines?.find((x) => x.id === a.line); return l ? [`<tr><td><i style="background:${l.color}"></i>${lineName(l)}</td><td>${esc(wayOf(a))}</td><td>${a.eta < 30 ? t('Arriving') : fmtTime(a.eta)}</td><td>${num(a.riders)}</td></tr>`] : []; });
    board.setAttribute('aria-label', t('Departure board'));
    board.innerHTML = `<div class="board-in"><div class="board-h"><h2>${esc(name)}</h2><button class="board-x" aria-label="${t('Close')}">×</button></div>
      <div class="board-rows" tabindex="0"><table><thead><tr><th>${t('Line')}</th><th>${t('Direction')}</th><th>${t('Time')}</th><th>${t('Aboard')}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
      <p>${date ? esc(t('In game {date}', { date: fmtDate(date) })) + ' · ' : ''}${t('Times are estimates from the moment the game was saved. The board doesn\'t move on.')}</p></div>`;
    board.showModal();
  }
  /** a station's or stop's next vehicles: the first two per line and direction, soonest first */
  function arrivalsHtml(stops: number[]) {
    const lines = deps.city()?.meta.lines, by = new Map<string, Arrival[]>();
    for (const a of stops.flatMap((s) => st.data?.arrivals?.get(s) ?? []).sort((a, b) => a.eta - b.eta)) {
      const k = `${a.line}:${wayOf(a)}`, l = by.get(k) ?? [];
      if (!l.length) by.set(k, l);
      if (!l.some((x) => x.v === a.v)) l.push(a); // the same vehicle at the station's next platform
    }
    const next = [...by.values()];
    const rows = next.map((list) => {
      const l = lines?.find((x) => x.id === list[0].line);
      const g = l && deps.groupName(l.id), way = [g && g !== l.name ? l.name : '', wayOf(list[0])].filter(Boolean).join(' · ');
      return l ? `<button class="arr-row" data-line="${l.id}"><i class="swatch" style="background:${l.color}"></i><span class="nm"><b>${esc(g || l.name)}</b>${way ? `<small>${esc(way)}</small>` : ''}</span><span class="when">${list.slice(0, 2).map((a) => `<span><b>${a.eta < 30 ? t('Arriving') : fmtTime(a.eta)}</b> <small>${esc(t('{n} aboard', { n: num(a.riders) }))}</small></span>`).join('')}</span></button>` : '';
    }).join('');
    const waiting = (st.now?.waiting ?? []).filter((w) => stops.includes(w.stop)).reduce((n, w) => n + w.n, 0), wait = waiting ? row('Waiting here', num(waiting)) : '';
    return rows || wait ? section(wait + (!rows ? '' : `<h4 class="arr-h">${t('Next vehicles')} <span class="est">${t('estimate')}</span></h4>${rows}<p>${t('Worked out from where each vehicle was when the game was saved. Passengers are the number aboard at that moment.')}</p><div class="p-actions"><button class="pill" data-board="${stops.join()}">${t('Departure board')}</button></div>`)) : '';
  }
  function lineHtml(id: number) {
    const d = st.data, n = st.now?.lines.find((x) => x.id === id);
    if (n) return section(row('Vehicles now', num(n.vehicles)) + row('Passengers aboard now', n.room ? `${num(n.riders)} / ${num(n.room)}` : num(n.riders)) + row('Waiting at stops', num(n.waiting)) + (n.every ? row('Planned interval', fmtTime(n.every)) : ''));
    if (!d?.lines) return '';
    const l = st.lines.get(id);
    if (!l) return unmatched();
    let rows = l.ticketPrice != null ? row('Ticket', cash(l.ticketPrice)) : '';
    rows += row('Passengers per week', num(l.residents + l.tourists)) + `<div class="p-row sub"><span></span><span>${esc(t('{res} residents · {tour} tourists', { res: num(l.residents), tour: num(l.tourists) }))}</span></div>`;
    rows += row('Last full week', num(l.lastResidents + l.lastTourists));
    const v = d.lineVehicles, on = v ? Array.from(v.line.keys()).filter((i) => v.line[i] === id) : [];
    if (on.length) rows += row('Vehicles now', num(on.length)) + row('Passengers aboard now', num(on.reduce((s, i) => s + v!.riders[i], 0)));
    if (l.tripsSaved !== null) rows += row('Car trips saved', pct(l.tripsSaved));
    // who they are and where they are going (worker: sim/riders.ts)
    // (not on sightseeing buses, the lines with a ticket price: their riders are on the tour, not on the way somewhere)
    if (d.commute && l.ticketPrice == null && on.some((i) => v!.riders[i])) rows += `<div class="p-commute" data-riders="${id}"><div class="p-actions"><button class="pill" data-riders="${id}" aria-pressed="false">${esc(t('Where riders are going'))}</button></div><div class="p-commute-out"></div></div>`;
    return section(rows);
  }

  return {
    give, open, close, toggle: () => (st.open ? close() : open()), onMessage, buildingHtml, roadHtml, lineHtml, parkHtml, arrivalsHtml,
    /** open the ranked place whose pin is at a screen point */
    openPin: (p: { x: number; y: number }) => { const x = pinAt(p); if (x) { close(); deps.openPlace(x, 'lots'); } return !!x; },
    isOpen: () => st.open,
    /** the loaded save's in-game date as text ('' when it has none), null without a save */
    saveDate: () => (st.data && !st.now ? st.data.save.gameDate ? t('In game {date}', { date: fmtDate(st.data.save.gameDate) }) : '' : null),
    /** the language changed */
    relang: () => render(),
    /** the worker's router follows this save's traffic rules */
    hasRules: () => !!st.data?.rulesSummary,
    /** the traffic map layer is shown */
    trafficShown: () => !!st.data?.traffic && st.layer === 'traffic',
    /** the save's vehicles gave traffic by direction (format 121034, right-hand traffic, directions confirmed) */
    hasTrafficDir: () => !!st.data?.trafficDir?.ids.length,
    /** how the traffic layer and road panels show traffic: the game's value per road (default) or the estimate per direction */
    /** gradient (every matched road, green to red) or simple (only slowdowns: yellow, red, dark red) */
    setTrafficStyle(s: TrafficStyle) { if (s === st.style) return; st.style = s; if (st.data?.traffic && st.layer === 'traffic') draw(); syncChip(); if (st.open) render(); },
    setTrafficMode(m: TrafficMode) { if (m === st.mode) return; st.mode = m; if (st.data?.traffic && st.layer === 'traffic') draw(); syncChip(); if (st.open) render(); },
    /** show or hide the traffic map layer (Layers menu); does nothing without a save's traffic */
    showTraffic(on: boolean) { if (!st.data?.traffic) return; st.layer = on ? 'traffic' : 'none'; draw(); syncChip(); if (st.open) render(); },
    /** densities of matched roads are loaded in the worker's router, for traffic-aware routing */
    hasTraffic: () => !!st.data?.traffic?.ids.length,
    loaded: () => !!st.data,
    /** .vellummap: the share of driving roads routed on this save's real lanes, or null */
    savedLanes: () => (st.data?.savedLanes?.roads ? st.data.savedLanes.lenShare : null),
    /** .vellummap: share of road length whose bike lanes the save tells (same roads as savedLanes), or null without a save */
    bikeShare: () => (st.data?.roadFacts && st.data.savedLanes?.roads ? st.data.savedLanes.lenShare : null),
    /** .vellummap: what the save says about one road */
    roadFact: (id: number) => st.data?.roadFacts?.get(id),
    /** a new map was opened: simulation data belonged to the old one */
    reset() { clear(); st.fail = null; st.busy = false; st.id++; st.layer = 'none'; close(); },
    /** re-draw overlays after the style changed */
    refresh() { if (st.data && st.layer !== 'none' && !map.getLayer(st.layer === 'traffic' ? TRAFFIC : RASTER)) draw(); if (st.commute && !map.getSource(COMMUTE)) st.commute(); follow.refresh(); flow.refresh(); syncPins(); },
    /** the place panel closed or shows something else: take the commute lines off the map */
    hideCommute,
    pick: () => { open(); if (!secondGame()) input.click(); },
    /** a save is loaded over the open map */
    hasSave: () => !!st.data,
    population: () => st.data?.city?.population ?? null,
    /** a save is being read */
    busy: () => st.busy,
    /** resolves once no save is being read */
    settled: async () => { while (st.busy) await new Promise((r) => setTimeout(r, 100)); },
    /** load a save kept from an earlier visit (a .crp or a .skysave) */
    load: (f: File) => load(f),
    /** the loaded save as a .skysave, and a file name for it (null when none is loaded) */
    skysave: async (withContext: boolean) => { if (st.now) return null; const b = await skysave(withContext); return b ? { file: skysaveName(), blob: b } : null; },
  };
}
