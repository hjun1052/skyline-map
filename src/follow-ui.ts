// "Follow a citizen": one citizen who was on the move when the game saved, in the place panel and on the map. The worker
// answers one citizen at a time (sim/follow.ts); this module shows who they are, the way they still had ahead, and plays it.
import { Marker, type Map as MLMap } from 'maplibre-gl';
import type { BuiltCity, FC } from './build';
import type { Follow, FollowMode } from './sim/follow';
import { GONE, jumps, TOUR } from './sim/follow';
import { OUTSIDE } from './sim/riders';
import { MODES } from './directions';
import { fmtDist } from './units';
import { isPhone } from './sheet';
import { t, tn, locale } from './i18n';

type Feature = FC['features'][number];
type LL = [number, number];
export const FOLLOW = 'sim-follow';
const LAYERS = ['-case', '-line', '-dash', '-dot', '-name'].map((x) => FOLLOW + x);
const COLOR: Record<FollowMode, string> = { walk: '#5f6368', drive: '#1a73e8', cycle: '#188038', ride: '#8430ce' };
/** metres a second, for the playback only: how long each stretch takes next to the others (nothing says so on the page) */
const PACE: Record<FollowMode, number> = { walk: 1.4, cycle: 4.6, drive: 11, ride: 14 };
const ICON: Record<FollowMode, string> = { drive: MODES[0].icon, ride: MODES[1].icon, walk: MODES[2].icon, cycle: MODES[3].icon };
type OnWay = Exclude<FollowMode, 'ride'>;
// i18n-keys
const AGES = ['Child', 'Teenager', 'Young adult', 'Adult', 'Senior'];
const SCHOOLS = ['Uneducated', 'Educated', 'Well educated', 'Highly educated'];
const WEALTH = ['Low wealth', 'Medium wealth', 'High wealth'];
const LABEL: Record<OnWay, string> = { walk: 'Walk', drive: 'Drive', cycle: 'Cycling' };
const NOW: Record<OnWay, string> = { walk: 'On foot when the game was saved', drive: 'In a car when the game was saved', cycle: 'Cycling when the game was saved' };
void ['Home', 'Workplace', 'School', 'Set off from', 'Going to'];
// end i18n-keys
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function createFollow(map: MLMap, deps: {
  city: () => BuiltCity | null; loaded: () => boolean;
  /** ask the worker for a citizen: linked to a building, or anyone; not the one shown last */
  ask: (building: number | null, not: number) => void;
  /** put this in the place panel (it takes the previous citizen off the map); `refresh`: draw it again (language, units, a new save) */
  openPanel: (title: string, sub: string, body: string, refresh: () => void) => void;
  closePanel: () => void;
  openPlace: (f: Feature) => void;
  placeName: (f: Feature) => string;
  modeName: (kind: string) => string;
  /** panel rows under their "From your save" heading, with the time in the game */
  section: (rows: string) => string;
  fit: (pts: LL[]) => void;
  toast: (m: string) => void;
}) {
  let cur: Follow | null = null, from: number | null = null, puck: Marker | null = null, raf = 0;
  /** playback: seconds since the start of the way, and whether the map moves along */
  let at = 0, playing = false, cam = false, step = -1;

  const lot = (id: number) => deps.city()?.sources.lots.features.find((f) => f.properties.id === id);
  const lineOf = (s: Follow['steps'][number]) => deps.city()?.meta.lines.find((l) => l.id === s.line);
  const service = (kind: string) => (kind === 'plane' ? t('Plane') : kind === 'ship' ? t('Ship') : deps.modeName(kind));
  const color = (s: Follow['steps'][number]) => lineOf(s)?.color ?? COLOR[s.mode];
  const seconds = (s: Follow['steps'][number]) => Math.max(1, s.len / PACE[s.mode]);

  function body(f: Follow) {
    const place = (label: string, id: number) => {
      // (no home, job or school is no news; a trip without an end is)
      if (!id && label !== 'Set off from' && label !== 'Going to') return '';
      const l = lot(id), out = !id ? t('Not in the save') : id === OUTSIDE ? t('Outside the city') : id === TOUR ? t('A stop of a walking tour') : id === GONE ? t('Not on this map') : t('A place this map has no details for');
      return `<div class="p-row"><span>${esc(t(label))}</span><span>${l ? `<button class="link-btn" data-follow-place="${id}">${esc(deps.placeName(l))}</button>` : esc(out)}</span></div>`;
    };
    const s0 = f.steps[0], ride = s0?.mode === 'ride' ? lineOf(s0)?.name ?? service(s0.kind!) : '';
    const now = f.now === 'ride' ? t('On {line} when the game was saved', { line: ride }) : f.now === 'taxi' ? t('Waiting for a taxi when the game was saved') : f.now === 'wait' ? t('Waiting for {line} when the game was saved', { line: ride }) : t(NOW[f.now]);
    const steps = f.steps.map((s, i) => {
      const l = lineOf(s), stops = s.stops && (l || s.stops > 1) ? tn(s.stops, '{n} stop', '{n} stops') : '';
      const small = s.mode !== 'ride' ? '' : [s.from && s.to ? `${s.from} → ${s.to}` : s.to ? t('to {place}', { place: s.to }) : '', stops, l ? '' : t('Not a line on this map')].filter(Boolean).join(' · ');
      return `<li><button class="arr-row" data-follow-step="${i}"><i class="follow-ic" style="background:${color(s)}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[s.mode]}</svg></i><span class="nm"><b>${esc(s.mode === 'ride' ? l?.name ?? service(s.kind!) : t(LABEL[s.mode]))}</b>${small ? `<small>${esc(small)}</small>` : ''}</span><span class="when">${esc(fmtDist(s.len))}</span></button></li>`;
    }).join('');
    const notes = [t('This is the way the game had planned for them when it was saved. The way they had already come isn\'t in the save.'),
      f.short ? t('The way in the save ends before the place they are going to.') : '',
      f.steps.some((s) => s.mode !== 'walk' && jumps(s.pts).length) ? t('Where a ride is dotted, this map has no road, track or lane for it: it is drawn as a straight line.') : ''].filter(Boolean).join(' ');
    return `<div class="p-actions"><button class="pill" data-follow="play" aria-pressed="false">${t('Play')}</button><button class="pill" data-follow="next">${t('Someone else')}</button></div>` + deps.section(`<p class="follow-now">${esc(now)}</p>${place('Home', f.home)}${place('Workplace', f.work)}${place('School', f.school)}${place('Set off from', f.from)}${place('Going to', f.to)}
      <h4 class="arr-h">${t('The way ahead')}</h4><ol class="follow-steps">${steps}</ol><p>${esc(notes)}</p>`);
  }

  function draw(f: Follow) {
    const part = (s: Follow['steps'][number], dash: boolean, pts: LL[]) => ({ type: 'Feature' as const, properties: { c: color(s), dash }, geometry: { type: 'LineString' as const, coordinates: pts } });
    // a stretch in one piece, or cut where the map lacks part of it
    const lines = (s: Follow['steps'][number]) => {
      const cut = s.mode === 'walk' ? [] : jumps(s.pts), ends = [0, ...cut];
      return [...ends.map((a, k) => part(s, s.mode === 'walk', s.pts.slice(a, cut[k]))), ...cut.map((i) => part(s, true, s.pts.slice(i - 1, i + 1)))].filter((x) => x.geometry.coordinates.length > 1);
    };
    const dot = (p: LL, k: string, name = '') => ({ type: 'Feature' as const, properties: { k, name }, geometry: { type: 'Point' as const, coordinates: p } });
    // a building that is two of these (going home, say) gets one dot with both names
    const names = new Map<number, string[]>();
    for (const [k, id] of [['Home', f.home], ['Workplace', f.work], ['School', f.school], ['Set off from', f.from], ['Going to', f.to]] as [string, number][]) names.set(id, [...(names.get(id) ?? []), t(k)]);
    const places = [...names].flatMap(([id, n]) => { const at = f.spots.find((x) => x[0] === id)?.[1]; return at ? [dot(at, id === f.to ? 'to' : 'place', n.join(' · '))] : []; });
    map.addSource(FOLLOW, { type: 'geojson', data: { type: 'FeatureCollection', features: [...f.steps.flatMap(lines), ...f.steps.slice(1).map((s) => dot(s.pts[0], 'change')), ...places] } });
    // over the transit lines, under the labels
    const order = map.getLayersOrder(), b = order.slice(order.indexOf('transit-line') + 1).find((id) => map.getLayer(id)?.type === 'symbol');
    const round = { 'line-cap': 'round', 'line-join': 'round' } as const, w = (n: number) => ['interpolate', ['linear'], ['zoom'], 11, n * 0.6, 16, n * 1.3] as any;
    map.addLayer({ id: LAYERS[0], type: 'line', source: FOLLOW, filter: ['==', ['geometry-type'], 'LineString'], layout: round, paint: { 'line-color': '#fff', 'line-width': w(8), 'line-opacity': 0.9 } }, b);
    map.addLayer({ id: LAYERS[1], type: 'line', source: FOLLOW, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!', ['get', 'dash']]], layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': w(5) } }, b);
    map.addLayer({ id: LAYERS[2], type: 'line', source: FOLLOW, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['get', 'dash']], layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': w(4.5), 'line-dasharray': [0.01, 1.7] } }, b);
    map.addLayer({ id: LAYERS[3], type: 'circle', source: FOLLOW, filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-color': ['match', ['get', 'k'], 'to', '#d93025', 'place', '#202124', '#fff'], 'circle-radius': ['match', ['get', 'k'], 'change', 4, 7], 'circle-stroke-width': 2, 'circle-stroke-color': ['match', ['get', 'k'], 'change', '#202124', '#fff'] } });
    map.addLayer({ id: LAYERS[4], type: 'symbol', source: FOLLOW, filter: ['has', 'name'], layout: { 'text-field': ['get', 'name'], 'text-font': ['Pretendard Bold'], 'text-size': 13, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-allow-overlap': true },
      paint: { 'text-color': '#202124', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  }

  // ---------------------------------------------------------------- playback
  /** where they are after so many seconds, and on which step */
  function spot(f: Follow, sec: number): { p: LL; i: number } {
    let i = 0;
    while (i < f.steps.length - 1 && sec > seconds(f.steps[i])) sec -= seconds(f.steps[i++]);
    const pts = f.steps[i].pts, d = (k: number) => Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    let total = 0;
    for (let k = 1; k < pts.length; k++) total += d(k);
    let left = Math.min(1, sec / seconds(f.steps[i])) * total;
    for (let k = 1; k < pts.length; k++) { const l = d(k); if (left <= l && l) { const q = left / l; return { p: [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * q, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * q], i }; } left -= l; }
    return { p: pts[pts.length - 1], i };
  }
  function place(f: Follow) {
    const { p, i } = spot(f, at);
    puck!.setLngLat(p);
    if (i !== step) {
      step = i;
      if (playing) document.querySelector(`#panel [data-follow-step="${i}"]`)?.scrollIntoView({ block: 'nearest' });
      const el = puck!.getElement();
      el.style.background = color(f.steps[i]); el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[f.steps[i].mode]}</svg>`;
      document.querySelectorAll('#panel [data-follow-step]').forEach((x, k) => (k === i && (playing || at) ? x.setAttribute('aria-current', 'step') : x.removeAttribute('aria-current')));
    }
    return p;
  }
  /** the middle of the part of the map the panel leaves free */
  const offset = (): LL => (isPhone() ? [0, -innerHeight * 0.2] : [200, 0]);
  function button() {
    const b = document.querySelector('#panel [data-follow="play"]');
    if (b) { b.textContent = playing ? t('Pause') : t('Play'); b.setAttribute('aria-pressed', String(playing)); }
  }
  function pause() { playing = false; cancelAnimationFrame(raf); button(); }
  function play(f: Follow) {
    playing = true; cam = !matchMedia('(prefers-reduced-motion: reduce)').matches; step = -1;
    button();
    const total = f.steps.reduce((s, x) => s + seconds(x), 0), rate = total / Math.min(40, Math.max(8, total / 30));
    if (cam) map.easeTo({ center: place(f), zoom: Math.max(15, map.getZoom()), offset: offset(), duration: 700 });
    const start = performance.now() + (cam ? 750 : 0);
    let last = start;
    const frame = (now: number) => {
      if (!playing || cur !== f) return;
      if (now >= start) {
        at = Math.min(total, at + ((now - last) / 1000) * rate); last = now;
        const p = place(f);
        if (cam) map.easeTo({ center: p, offset: offset(), animate: false });
        if (at >= total) { pause(); at = 0; if (cam) fit(f); return; }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  }
  // moving the map by hand lets go of the citizen; the playback goes on
  // (not the map's own dragstart: moving along every frame stops a drag before it counts as one)
  for (const k of ['pointerdown', 'wheel'] as const) map.getCanvasContainer().addEventListener(k, () => { cam = false; }, { passive: true });
  // nor do the map's buttons and keys get anywhere against it
  map.getCanvas().addEventListener('keydown', () => { cam = false; });
  document.getElementById('controls')?.addEventListener('click', () => { cam = false; }, true);

  const fit = (f: Follow) => deps.fit(f.steps.flatMap((s) => s.pts));

  function hide() {
    cancelAnimationFrame(raf); playing = false; cur = null; at = 0; step = -1;
    puck?.remove(); puck = null;
    for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(FOLLOW)) map.removeSource(FOLLOW);
  }
  function show(f: Follow, first: boolean) {
    const who = f.tourist ? [t('Tourist'), t(AGES[f.age])] : [t(AGES[f.age]), t(SCHOOLS[f.education]), t(WEALTH[f.wealth])];
    // opening the panel calls hide()
    deps.openPanel(t('Citizen #{n}', { n: f.citizen.toString() }), who.join(' · '), body(f), () => (deps.loaded() ? show(f, false) : deps.closePanel()));
    cur = f;
    draw(f);
    const el = document.createElement('div');
    el.className = 'follow-puck';
    puck = new Marker({ element: el }).setLngLat(f.steps[0].pts[0]).addTo(map);
    place(f);
    if (first) fit(f);
  }

  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-follow],[data-follow-step],[data-follow-place]');
    if (!b) return;
    const d = b.dataset;
    if (d.follow === 'any') { from = null; deps.ask(null, 0); return; }
    if (d.follow === 'here') { from = Number(d.bld); deps.ask(from, 0); return; }
    if (!cur) return;
    if (d.follow === 'next') deps.ask(from, cur.citizen);
    else if (d.follow === 'play') { if (playing) pause(); else play(cur); }
    else if (d.followStep) { pause(); deps.fit(cur.steps[+d.followStep].pts); }
    else if (d.followPlace) { const l = lot(+d.followPlace); if (l) deps.openPlace(l); }
  });

  return {
    hide,
    /** the worker's answer; null: nobody to follow */
    answer(f: Follow | null) {
      if (!f || !f.steps.length) {
        const out = from === null ? null : document.querySelector('#panel .p-commute .p-commute-out');
        const m = t('Nobody who lives, works or studies here, or is coming or going, was on the move with a way this map can show.');
        if (out) out.innerHTML = `<p>${esc(m)}</p>`; else deps.toast(from === null ? t('Nobody was on the move with a way this map can show.') : m);
        return;
      }
      if (cur?.citizen === f.citizen) { deps.toast(t('Nobody else linked to this place was on the move with a way this map can show.')); return; }
      show(f, true);
    },
    /** draw again after the style changed */
    refresh() { if (cur && !map.getSource(FOLLOW)) draw(cur); },
    /** the card's row, and how many citizens can be followed */
    rowHtml: (n: { shown: number; moving: number }) => `<button class="visit-row act-row" data-follow="any"><svg viewBox="0 0 24 24"><path d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2a5 5 0 0 1-4.3-2.4l-1-1.6a2 2 0 0 0-1.7-1c-.3 0-.5.1-.8.1L6 8.3V13h2V9.6z"/></svg><span><b>${t('Follow a citizen')}</b><small>${t('One person, all the way to where they are going')}</small></span></button><p class="sim-note">${esc(t('{moving} people were on the move when the game was saved. The way ahead of {shown} of them can be shown; for the others, this map or the save lacks part of it.', { moving: n.moving.toLocaleString(locale()), shown: n.shown.toLocaleString(locale()) }))}</p>`,
  };
}
