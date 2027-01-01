import * as maplibregl from 'maplibre-gl';
import type { Map as MLMap, GeoJSONSource } from 'maplibre-gl';
import type { BuiltCity, SearchEntry } from './build';
import type { Route, Leg, Step, Mode } from './router';
import { fromLngLat, type XY } from './geo';
import { iconDataUrl } from './icons';
import { bottomSheet, isPhone } from './sheet';
import { t, tn, locale, applyStatic, fmtFixed } from './i18n';
import { fmtDist, onUnits } from './units';
import { trafficColor } from './sim/traffic';
import type { ContextStore, TollCost, FareCost } from './context-ui';

type LL = [number, number];
/** an end of the trip; `seg`: the road segment drawn on top where the user clicked to set it, if they clicked a road */
interface Place { label: string; ll: LL; seg?: number }

export const MODES: { id: Mode; label: string; icon: string }[] = [
  { id: 'drive', label: 'Driving', icon: '<path d="M18.9 6a1.5 1.5 0 0 0-1.4-1h-11a1.5 1.5 0 0 0-1.4 1L3 12v8a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h12v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-8l-2.1-6zM6.5 16a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm11 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM5 11l1.5-4.5h11L19 11H5z"/>' },
  { id: 'transit', label: 'Transit', icon: '<path d="M12 2c-4 0-8 .5-8 4v9.5A3.5 3.5 0 0 0 7.5 19L6 20.5v.5h2.2l2-2h3.6l2 2H18v-.5L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-3.6-4-8-4zM7.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3.5-7H6V6h5v4zm5.5 7a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm1.5-7h-5V6h5v4z"/>' },
  { id: 'walk', label: 'Walking', icon: '<path d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6a2 2 0 0 0-2.4-.8L6 8.3V13h2V9.6l1.8-.7"/>' },
  { id: 'bike', label: 'Cycling', icon: '<path d="M15.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 12a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 8.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zm5.8-10 2.4-2.4.8.8a7 7 0 0 0 5 2.1V9a5 5 0 0 1-3.6-1.5l-1.9-1.9a2 2 0 0 0-2.8 0L7.4 8.9a2 2 0 0 0 0 2.8L11 14v5h2v-6.2l-2.2-2.3zM19 12a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0 8.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>' },
];
// i18n-keys: mode labels above
void ['Driving', 'Transit', 'Walking', 'Cycling'];
// end i18n-keys
const svg = (inner: string, cls = '') => `<svg viewBox="0 0 24 24" class="${cls}">${inner}</svg>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export const fmtTime = (s: number) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? t('{n} min', { n: m }) : m % 60 ? t('{h} hr {n} min', { h: Math.floor(m / 60), n: m % 60 }) : t('{h} hr', { h: m / 60 }); };
export { fmtDist };

const SIM_ICON = '<path d="M12 2 4.5 20.3l.7.7L12 18l6.8 3 .7-.7z"/>';
/** the navigation simulation follows a driving route's roads (spans) */
const canSimulate = (r: Route) => r.mode === 'drive' && !!r.legs[0]?.spans?.length;
const simButton = (r: Route) => (canSimulate(r) ? `<button class="dc-sim" data-sim>${svg(SIM_ICON)}${t('Start simulation')}</button>` : '');
const ARROW = '<path d="M12 21V8"/><path d="m6.5 12.5 5.5-5.5 5.5 5.5"/>';
export function maneuverIcon(m: string): string {
  if (m === 'depart') return svg('<circle cx="12" cy="12" r="5" fill="none" stroke-width="2.4"/>', 'man');
  if (m === 'arrive') return svg('<path d="M12 2a7 7 0 0 0-7 7c0 5.3 7 13 7 13s7-7.7 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z" stroke="none" fill="#ea4335"/>', 'man');
  if (m === 'stop') return svg('<circle cx="12" cy="12" r="6.5" fill="#fff" stroke="#202124" stroke-width="2.6"/>', 'man');
  if (m === 'walk') return svg(MODES[2].icon, 'wi');
  if (m === 'uturn') return svg('<path d="M9 21V9a4 4 0 0 1 8 0v4"/><path d="m13.5 10.5 3.5 3.5 3.5-3.5"/>', 'man');
  if (m === 'warn') return svg('<path d="M12 3 2 21h20L12 3z" fill="#e37400" stroke="none"/><path d="M12 10v5M12 17.5v.5" stroke="#fff" stroke-width="2.2"/>', 'man');
  if (m === 'toll') return svg('<rect x="4" y="8" width="6" height="12" rx="1" fill="#d9822b" stroke="none"/><path d="M10 12h10" stroke="#d9822b"/>', 'man');
  if (m === 'merge') return svg('<path d="M12 21V11L7 4"/><path d="M12 11l5-7"/>', 'man');
  const deg = /slight-left|ramp-left|exit-left/.test(m) ? -45 : /slight-right|ramp-right|exit-right/.test(m) ? 45 : m === 'turn-left' ? -90 : m === 'turn-right' ? 90 : 0;
  return svg(`<g transform="rotate(${deg} 12 12)">${ARROW}</g>`, 'man');
}

export interface DirectionsDeps {
  map: MLMap; worker: Worker; city: () => BuiltCity | null;
  /** what a place is, in words */
  kindOf: (s: SearchEntry) => string;
  onOpen: () => void; onClose: () => void;
  /** user-supplied prices (tolls, fares, currency) */
  pricing: ContextStore;
  editPricing: (tab: 'tolls' | 'fares', focus?: { line?: number; booth?: number }) => void;
  /** draw a transit route on the schematic transit map */
  showOnSchematic: (r: Route) => void;
  /** a matched save's traffic densities are loaded in the worker's router (see sim/traffic.ts) */
  simTraffic: () => boolean;
  /** the save also gave traffic by direction (sim/directional.ts) */
  simTrafficDir: () => boolean;
  /** drive a route in the navigation simulation, and whether one is running */
  simulate: (r: Route, destination: string) => void;
  simulating: () => boolean;
  /** routes run on lanes estimated from road types (.vellummap): label every result approximate */
  approx: () => boolean;
  /** share of driving roads whose lanes come from a matched save (.vellummap), or null without one */
  savedLanes: () => number | null;
}


export function createDirections(d: DirectionsDeps) {
  const { map, worker } = d;
  const el = document.createElement('aside');
  el.id = 'dir';
  el.hidden = true;
  el.innerHTML = `
    <div class="dir-top">
    <div class="dir-head">
      <div class="dir-modes" role="tablist">${MODES.map((m) => `<button class="dir-mode" role="tab" data-mode="${m.id}" title="${m.label}" data-i18n-title="${m.label}">${svg(m.icon)}<span class="t"></span></button>`).join('')}</div>
      <button class="icon-btn dir-close" aria-label="Close directions" data-i18n-aria="Close directions">${svg('<path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/>')}</button>
    </div>
    <div class="dir-inputs">
      <div class="dir-trip"><div class="dir-fields" role="list"></div>
      <button class="icon-btn dir-swap" title="Reverse starting point and destination" aria-label="Swap" data-i18n-title="Reverse starting point and destination" data-i18n-aria="Swap">${svg('<path d="M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3zM9 3 5 6.99h3V14h2V6.99h3L9 3z"/>')}</button></div>
      <button type="button" class="dir-add">${svg('<path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z"/>')}<span data-i18n="Add stop">Add stop</span></button>
      <div class="dir-suggest" hidden></div>
    </div>
    <div class="dir-options"><label><input type="checkbox" id="dirAvoidTolls" /> <span data-i18n="Avoid tolls">Avoid tolls</span></label><label><input type="checkbox" id="dirAvoidHighways" /> <span data-i18n="Avoid highways">Avoid highways</span></label><label id="dirTrafficRow" hidden title="Slows each road by how busy it was in your saved city" data-i18n-title="Slows each road by how busy it was in your saved city"><input type="checkbox" id="dirTraffic" /> <span data-i18n="Traffic-aware routing">Traffic-aware routing</span></label><label id="dirTrafficDirRow" class="dir-sub" hidden title="Estimated from the vehicles in your save" data-i18n-title="Estimated from the vehicles in your save"><input type="checkbox" id="dirTrafficDir" /> <span><span data-i18n="Traffic by direction">Traffic by direction</span> <span class="exp-tag" data-i18n="Experimental">Experimental</span></span></label><p class="dir-traffic-note" hidden data-i18n="Times estimated from the traffic in your save.">Times estimated from the traffic in your save.</p></div>
    </div>
    <div class="dir-sheet"><div class="dir-body"></div></div>`;
  document.body.appendChild(el);
  applyStatic(el);
  const $ = <T extends HTMLElement>(s: string) => el.querySelector(s) as T;
  const fields = $<HTMLElement>('.dir-fields'), addBtn = $<HTMLButtonElement>('.dir-add');
  const body = $<HTMLElement>('.dir-body'), sug = $<HTMLElement>('.dir-suggest');
  // phones: inputs stay in a card at the top, results go in a draggable sheet below the map
  const sheet = bottomSheet($<HTMLElement>('.dir-sheet'), {
    scroll: body, snaps: ['peek', 'half', 'full'], publish: true,
    peek: () => { const c = body.querySelector<HTMLElement>('.dir-card, .dd-head, .dir-hint, .dir-empty, .dir-loading'); return 26 + (c?.offsetHeight ?? 80); },
    top: () => $<HTMLElement>('.dir-top').getBoundingClientRect().bottom + 8,
  });

  const st = {
    /** the trip: start, stops, destination (null: not chosen yet); at most MAX_POINTS */
    pts: [null, null] as (Place | null)[], mode: 'drive' as Mode, avoidTolls: false, avoidHighways: false, traffic: false, trafficDir: false,
    results: {} as Partial<Record<Mode, Route[]>>, sel: 0, req: 0, active: 1, expanded: false,
  };
  const first = () => st.pts[0], last = () => st.pts[st.pts.length - 1];
  /** every point of the trip is chosen */
  const complete = () => st.pts.every(Boolean);

  // ---------------------------------------------------------- prices (user-supplied: the export has none)
  const P = d.pricing, money = (v: number) => esc(P.money(v));
  const tollSummary = (tc: TollCost) => tc.missing === tc.fees.length ? t('fee not set') : `<b>${money(tc.total)}</b>${tc.missing ? ' ' + t('+ {n} not set', { n: tc.missing }) : ''}`;
  /** card-level fare: shown once at least one ride has a price */
  const fareShort = (fc: FareCost | null) => !fc || fc.missing.length === fc.rides.length ? '' : `${money(fc.total)}${fc.missing.length ? '+' : ''}`;
  function fareBox(fc: FareCost | null): string {
    if (!fc) return '';
    const none = fc.missing.length === fc.rides.length;
    if (none) return `<div class="fare-box empty"><span class="muted small">${t('Fares aren’t in the export.')}</span><button class="link-btn" data-pricing="fares">${t('Set transit fares')}</button></div>`;
    const tr = P.ctx!.transfer;
    const rows = fc.items.map((it, i) => {
      const r = fc.rides[i];
      const what = it.charged === null ? `<span class="muted">${t('not set')}</span>` : it.transfer ? (it.charged ? t('Transfer +{fee}', { fee: money(it.charged) }) : t('Free transfer')) : money(it.charged);
      return `<div class="fb-row"><span class="line-pill" style="background:${r.color};color:${textOn(r.color)}"><img src="${iconDataUrl(r.mode, r.color)}" alt="">${esc(r.name)}</span><span class="muted small">${r.km < 10 ? r.km.toFixed(1) : Math.round(r.km)} km</span><span class="fb-amt">${what}</span></div>`;
    }).join('');
    const rule = tr.mode === 'separate' ? t('Each ride pays its own fare') : tr.mode === 'max' ? t('One ticket per journey') : t('Distance-integrated fare');
    return `<div class="fare-box"><div class="fb-head"><b>${t('Fare')}</b><b>${money(fc.total)}${fc.missing.length ? '+' : ''}</b></div>${rows}
      <div class="fb-foot"><span class="muted small">${rule}${tr.mode !== 'separate' && tr.windowMin !== null ? ' · ' + t('{n} min window', { n: tr.windowMin }) : ''}${fc.missing.length ? ' · ' + t('some lines have no fare set') : ''}</span><button class="link-btn" data-pricing="fares">${t('Edit fares')}</button></div></div>`;
  }
  P.on(() => { if (isOpen()) render(); });

  // markers
  const mk = (cls: string) => { const e = document.createElement('div'); e.className = cls; return e; };
  const startM = new maplibregl.Marker({ element: mk('dir-pin-a'), draggable: true });
  const endM = new maplibregl.Marker({ element: mk('dir-pin-b'), draggable: true, anchor: 'bottom' });
  startM.on('dragend', () => { const p = startM.getLngLat(); setPoint(0, { label: t('Dropped pin'), ll: [p.lng, p.lat] }); });
  endM.on('dragend', () => { const p = endM.getLngLat(); setPoint(st.pts.length - 1, { label: t('Dropped pin'), ll: [p.lng, p.lat] }); });
  /** numbered markers for the stops in between, made again whenever the trip changes */
  let stopMs: maplibregl.Marker[] = [];

  function open(opts: { to?: Place; from?: Place; mode?: Mode } = {}) {
    if (opts.mode) st.mode = opts.mode;
    if (opts.to) st.pts[st.pts.length - 1] = opts.to;
    if (opts.from) st.pts[0] = opts.from;
    el.hidden = false; d.onOpen(); sheet.show('half');
    const empty = st.pts.findIndex((p) => !p);
    st.active = empty >= 0 ? empty : st.pts.length - 1;
    renderFields(); inputAt(st.active)?.focus();
    syncMarkers(); compute();
  }
  function close() {
    el.hidden = true; sheet.hide(); startM.remove(); endM.remove(); for (const m of stopMs) m.remove(); stopMs = [];
    (map.getSource('route') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [] });
    st.results = {}; d.onClose();
  }
  const isOpen = () => !el.hidden;
  onUnits(() => { if (isOpen()) render(); });

  function setPoint(k: number, p: Place) {
    st.pts[k] = p;
    const input = inputAt(k);
    if (input) input.value = p.label;
    // the next empty field is the one a map click or search fills next
    const empty = st.pts.findIndex((q) => !q);
    if (empty >= 0) { st.active = empty; inputAt(empty)?.focus(); }
    syncMarkers(); compute();
  }
  function syncMarkers() {
    const a = first(), b = last();
    if (a) startM.setLngLat(a.ll).addTo(map); else startM.remove();
    if (b) endM.setLngLat(b.ll).addTo(map); else endM.remove();
    for (const m of stopMs) m.remove();
    stopMs = st.pts.slice(1, -1).flatMap((p, i) => {
      if (!p) return [];
      const e = mk('dir-pin-s'); e.textContent = String(i + 1);
      const m = new maplibregl.Marker({ element: e, draggable: true }).setLngLat(p.ll).addTo(map);
      m.on('dragend', () => { const q = m.getLngLat(); setPoint(i + 1, { label: t('Dropped pin'), ll: [q.lng, q.lat] }); });
      return [m];
    });
  }

  // ---------------------------------------------------------- the trip's fields: start, stops, destination
  const MAX_POINTS = 10;
  const inputAt = (k: number) => fields.querySelector<HTMLInputElement>(`input[data-k="${k}"]`);
  const placeholder = (k: number) => (k === 0 ? t('Choose starting point') : k === st.pts.length - 1 ? t('Choose destination…') : t('Choose stop…'));
  /** what is typed in each field now (a field still being typed in has no place yet, but its text must survive the rows
   *  being made again when a stop is added, removed or moved) */
  const typed = () => st.pts.map((_, k) => inputAt(k)?.value ?? '');
  function renderFields(drafts: string[] = []) {
    const n = st.pts.length, many = n > 2;
    fields.innerHTML = st.pts.map((p, k) => {
      const dot = k === 0 ? 'o' : k === n - 1 ? 'd' : 's';
      return `<div class="dir-row" role="listitem" data-k="${k}">
        <span class="dir-handle" data-handle="${k}" title="${esc(t('Drag to reorder (or Alt+↑/↓)'))}" aria-hidden="true">${svg('<path d="M9 5h2v2H9zm4 0h2v2h-2zM9 11h2v2H9zm4 0h2v2h-2zM9 17h2v2H9zm4 0h2v2h-2z"/>')}</span>
        <i class="dir-dot ${dot}">${dot === 's' ? k : ''}</i>
        <input data-k="${k}" value="${esc(p?.label ?? drafts[k] ?? '')}" placeholder="${esc(placeholder(k))}" aria-label="${esc(placeholder(k))}" autocomplete="off" spellcheck="false" />
        ${many ? `<button type="button" class="icon-btn dir-rm" data-rm="${k}" title="${esc(t('Remove'))}" aria-label="${esc(t('Remove'))}">${svg('<path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/>')}</button>` : ''}
      </div>`;
    }).join('');
    fields.classList.toggle('many', many);
    addBtn.hidden = n >= MAX_POINTS;
  }
  /** the trip's points in a new order (`order[i]`: which old point goes to place i) */
  function reorder(order: number[]) {
    if (order.every((o, i) => o === i)) return;
    const was = typed();
    st.pts = order.map((o) => st.pts[o]);
    renderFields(order.map((o) => was[o])); syncMarkers(); compute();
  }
  function move(k: number, by: number) {
    const j = k + by;
    if (j < 0 || j >= st.pts.length) return;
    const order = st.pts.map((_, i) => i); [order[k], order[j]] = [order[j], order[k]];
    reorder(order); st.active = j; inputAt(j)?.focus();
  }
  addBtn.addEventListener('click', () => {
    if (st.pts.length >= MAX_POINTS) return;
    const was = typed();
    st.pts.splice(st.pts.length - 1, 0, null); // a new stop before the destination
    was.splice(was.length - 1, 0, '');
    st.active = st.pts.length - 2;
    renderFields(was); inputAt(st.active)?.focus(); syncMarkers(); compute();
  });
  // reordering by dragging a row's handle: pointer events, so a finger works as well as a mouse
  fields.addEventListener('pointerdown', (e) => {
    const h = (e.target as HTMLElement).closest('[data-handle]') as HTMLElement | null;
    if (!h || e.button > 0) return;
    e.preventDefault();
    const row = h.closest('.dir-row') as HTMLElement, rows = () => [...fields.querySelectorAll<HTMLElement>('.dir-row')];
    const y0 = e.clientY;
    row.classList.add('dragging'); fields.setPointerCapture(e.pointerId);
    // how far the row's own place in the list has moved since the drag began (the finger stays on the row)
    let shift = 0;
    const onMove = (ev: PointerEvent) => {
      row.style.transform = `translateY(${ev.clientY - y0 - shift}px)`;
      // move the row's place in the list as its middle passes a neighbour's
      const mid = row.getBoundingClientRect().top + row.offsetHeight / 2;
      const before = rows().filter((r) => r !== row).find((r) => mid < r.getBoundingClientRect().top + r.offsetHeight / 2) ?? null;
      if (before !== row.nextElementSibling) {
        const t0 = row.offsetTop;
        fields.insertBefore(row, before);
        shift += row.offsetTop - t0;
        row.style.transform = `translateY(${ev.clientY - y0 - shift}px)`;
      }
    };
    const onUp = () => {
      fields.removeEventListener('pointermove', onMove); fields.removeEventListener('pointerup', onUp); fields.removeEventListener('pointercancel', onUp);
      row.classList.remove('dragging'); row.style.transform = '';
      reorder(rows().map((r) => +r.dataset.k!));
    };
    fields.addEventListener('pointermove', onMove); fields.addEventListener('pointerup', onUp); fields.addEventListener('pointercancel', onUp);
  });

  // ---------------------------------------------------------- routing
  function compute() {
    st.results = {}; st.sel = 0; st.expanded = false;
    drawRoutes();
    // a new trip makes every reply still on its way out of date, even one with a stop not chosen yet
    const id = ++st.req;
    if (!complete()) { render(); return; }
    const pts = st.pts as Place[], from = fromLngLat(...pts[0].ll), to = fromLngLat(...pts[pts.length - 1].ll);
    // with stops the worker routes leg by leg (Router.routeVia); two points ask exactly as before
    const via = pts.length > 2 ? { points: pts.map((p) => fromLngLat(...p.ll)), segs: pts.map((p) => p.seg), labels: pts.map((p) => p.label) } : {};
    for (const m of MODES) worker.postMessage({ type: 'route', id, mode: m.id, from, to, avoidTolls: st.avoidTolls, avoidHighways: st.avoidHighways, fromSeg: pts[0].seg, toSeg: pts[pts.length - 1].seg, ...via });
    render();
  }
  function onResult(msg: { id: number; mode: Mode; routes: Route[] }) {
    if (msg.id !== st.req || !isOpen()) return; // closed meanwhile: nothing to draw
    st.results[msg.mode] = msg.routes;
    if (msg.mode === st.mode) { drawRoutes(true); }
    render();
  }

  function drawRoutes(fit = false) {
    const src = map.getSource('route') as GeoJSONSource | undefined;
    if (!src) return;
    const routes = st.results[st.mode] ?? [];
    const feats: any[] = [];
    routes.forEach((r, i) => {
      if (i === st.sel) return;
      for (const l of r.legs) feats.push({ type: 'Feature', properties: { role: 'alt', idx: i }, geometry: { type: 'LineString', coordinates: l.coords } });
    });
    const r = routes[st.sel];
    if (r) {
      for (const l of r.legs) {
        const kind = l.kind === 'ride' ? 'ride' : l.kind === 'walk' ? 'walk' : 'main';
        feats.push({ type: 'Feature', properties: { role: kind, color: l.line?.color ?? '#1a73e8', idx: st.sel }, geometry: { type: 'LineString', coordinates: l.coords } });
        // traffic on this driving leg: each slowed stretch drawn over the route in the colour of its slowdown
        if (l.traffic) l.traffic.forEach((pc, k) => {
          const color = trafficColor(pc.pct); if (!color) return;
          const end = k + 1 < l.traffic!.length ? l.traffic![k + 1].i : l.coords.length - 1;
          const cs = l.coords.slice(Math.max(0, pc.i - 1), end + 1);
          if (cs.length > 1) feats.push({ type: 'Feature', properties: { role: 'traffic', color, idx: st.sel }, geometry: { type: 'LineString', coordinates: cs } });
        });
        if (l.kind === 'ride' && l.coords.length) {
          for (const c of [l.coords[0], l.coords[l.coords.length - 1]]) feats.push({ type: 'Feature', properties: { role: 'stop', color: l.line!.color }, geometry: { type: 'Point', coordinates: c } });
        }
      }
    }
    for (const w of r?.walks ?? []) feats.push({ type: 'Feature', properties: { role: 'walk', idx: st.sel }, geometry: { type: 'LineString', coordinates: w.coords } });
    // connect pins to the network with a faint dotted line, as Google does
    if (r && complete()) {
      const a = r.legs[0]?.coords[0], b = r.legs[r.legs.length - 1]?.coords.at(-1);
      const walked = (at: string) => r.walks?.some((w) => w.at === at && !w.stop);
      if (a && !walked('start')) feats.push({ type: 'Feature', properties: { role: 'link' }, geometry: { type: 'LineString', coordinates: [first()!.ll, a] } });
      if (b && !walked('end')) feats.push({ type: 'Feature', properties: { role: 'link' }, geometry: { type: 'LineString', coordinates: [b, last()!.ll] } });
    }
    src.setData({ type: 'FeatureCollection', features: feats });
    if (fit && r && !d.simulating()) {
      const all = [...r.legs, ...(r.walks ?? [])].flatMap((l) => l.coords).concat(st.pts.flatMap((p) => (p ? [p.ll] : [])));
      const b = all.reduce((bb, c) => bb.extend(c as LL), new maplibregl.LngLatBounds(all[0] as LL, all[0] as LL));
      const phone = isPhone(), narrow = innerWidth < 700;
      const top = phone ? $<HTMLElement>('.dir-top').getBoundingClientRect().bottom + 24 : 70;
      const bottom = phone ? (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-h')) || innerHeight * 0.4) + 24 : narrow ? innerHeight * 0.5 : 60;
      map.fitBounds(b, { padding: { top, bottom, left: narrow ? 30 : 460, right: narrow ? 30 : 70 }, maxZoom: 17, duration: 700 });
    }
  }

  // ---------------------------------------------------------- rendering
  function render() { renderBody(); sheet.refresh(); }
  function renderBody() {
    ($<HTMLElement>('.dir-options')).hidden = st.mode !== 'drive';
    el.querySelectorAll<HTMLElement>('.dir-mode').forEach((b) => {
      const m = b.dataset.mode as Mode, rs = st.results[m];
      b.classList.toggle('on', m === st.mode);
      b.querySelector('.t')!.textContent = !complete() ? '' : rs === undefined ? '…' : rs.length && !rs[0].carFree ? fmtTime(rs[0].time) : '—';
    });
    if (!complete()) { body.innerHTML = `<div class="dir-hint"><p>${matchMedia('(pointer: coarse)').matches ? t('You can also tap the map.') : t('You can also click the map, or right-click a place.')}</p></div>`; return; }
    const rs = st.results[st.mode];
    if (rs === undefined) { body.innerHTML = '<div class="dir-loading"><span></span></div>'; return; }
    if (!rs.length) {
      const why = st.mode === 'transit' && st.pts.length > 2 ? t('Transit directions don\'t take stops. Remove the stops to see transit routes.') : st.mode === 'transit' ? t('No transit route — it may be quicker to walk, or no line serves these places.') : st.mode === 'walk' || st.mode === 'bike' ? t('No route for this mode. The places may only be connected by highways or water.') : d.approx() ? t('No driving route between these places on the estimated road network.') : t('No legal driving route between these places. One-way roads confirmed by traffic are never driven the wrong way.');
      body.innerHTML = approxNote() + `<div class="dir-empty">${esc(why)}</div>`; return;
    }
    const sel = rs[st.sel];
    body.innerHTML = approxNote() + (st.expanded && sel ? details(sel) : rs.map((r, i) => routeCard(r, i, i === st.sel)).join(''));
  }

  function routeCard(r: Route, i: number, on: boolean): string {
    const icon = MODES.find((m) => m.id === r.mode)!.icon;
    const chips = r.mode === 'transit' ? `<div class="dir-chips">${r.legs.map((l) => l.kind === 'ride'
      ? `<span class="line-pill" style="background:${l.line!.color};color:${textOn(l.line!.color)}"><img src="${iconDataUrl(l.line!.mode, l.line!.color)}" alt="">${esc(l.line!.name)}</span>`
      : `<span class="walk-chip">${svg(MODES[2].icon)}${l.dist > 60 ? `<small>${Math.round(l.time / 60) || 1}</small>` : ''}</span>`).join('<i class="chev">›</i>')}</div>` : '';
    const transfers = r.legs.filter((l) => l.kind === 'ride').length - 1;
    const sub = r.mode === 'transit'
      ? `${transfers > 0 ? tn(transfers, '{n} transfer', '{n} transfers') + ' · ' : ''}${t('{dist} walk', { dist: fmtDist(r.legs.filter((l) => l.kind === 'walk').reduce((a, l) => a + l.dist, 0)) })} · ${t('incl. ~{time} est. wait', { time: fmtTime(r.legs.reduce((a, l) => a + (l.wait ?? 0), 0)) })}`
      : r.carFree ? t('Cars can’t get in here, so walking is quicker')
      : (r.via ? esc(t('via {road}', { road: r.via })) : i === 0 ? t('Fastest route') : t('Alternative route'))
        + (r.tolls?.length ? `<div class="toll-note${r.tollsUnavoidable ? ' warn' : ''}">${r.tollsUnavoidable ? t('Tolls can’t be avoided on this trip') : t('This route has tolls')} · ${tollSummary(P.tollCost(r)!)}</div>` : '')
        + (r.highwayLeft ? `<div class="toll-note">${t('{dist} of highway can’t be avoided', { dist: fmtDist(r.highwayLeft) })}</div>` : '')
        + (r.walks ? `<div>${t('{dist} walk', { dist: fmtDist(r.walks.reduce((a, w) => a + w.dist, 0)) })}</div>` : '') + (r.walks?.some((w) => w.straight) ? `<div>${t('Straight dashes: no path on the map there')}</div>` : '')
        + onewayNote(r) + trafficNote(r);
    const locals = localsNote(r);
    return `<div class="dir-card${on ? ' on' : ''}" data-idx="${i}">
      <div class="dc-icon">${svg(icon)}</div>
      <div class="dc-main">${chips}<div class="dc-sub">${sub}${locals}</div>${on && !st.expanded ? `<div class="dc-actions"><button class="dc-details" data-details>${t('Details')}</button>${simButton(r)}</div>` : ''}</div>
      <div class="dc-time"><b class="${i === 0 ? 'best' : ''}">${fmtTime(r.time)}</b><span>${fmtDist(r.dist)}</span>${r.mode === 'transit' && fareShort(P.fareCost(r)) ? `<span class="dc-fare">${fareShort(P.fareCost(r))}</span>` : ''}</div>
    </div>`;
  }

  function details(r: Route): string {
    const head = `<div class="dd-head"><button class="icon-btn" data-back aria-label="${t('Back')}">${svg('<path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/>')}</button><div><b>${fmtTime(r.time)}</b> <span class="muted">(${fmtDist(r.dist)})</span>${r.via ? `<div class="muted small">${esc(t('via {road}', { road: r.via }))}</div>` : ''}${r.tolls?.length ? tollDetails(r) : ''}${onewayNote(r, true)}${trafficNote(r)}${simButton(r)}</div></div>`;
    if (r.mode !== 'transit') {
      const place = (p?: { label: string } | null) => t('Walk to {place}', { place: p?.label || t('destination') });
      let stop = 0;
      const walkRow = (at: string, text: string, stop?: number) => (r.walks ?? []).filter((w) => w.at === at && w.stop === stop && w.dist > 5).map((w) => stepRow({ text, dist: w.dist, time: w.time, at: w.coords[0], maneuver: 'walk' }));
      const steps = r.legs[0].steps.flatMap((s) => {
        if (s.maneuver === 'stop') { stop++; return [...walkRow('end', place(st.pts[stop]), stop), stepRow(s), ...walkRow('start', t('Walk to the road'), stop)]; }
        return s.maneuver === 'arrive' ? [...walkRow('end', place(last())), stepRow(s)] : [stepRow(s)];
      });
      return head + `<ol class="steps">${[...walkRow('start', t('Walk to the road')), ...steps].join('')}</ol>`;
    }
    const rows: string[] = [`<li class="tr-place"><i class="dot o"></i><b>${esc(first()!.label)}</b></li>`];
    r.legs.forEach((l, i) => {
      const next = r.legs[i + 1];
      if (l.kind === 'walk') {
        const target = next?.kind === 'ride' ? next.from : last()!.label;
        rows.push(`<li class="tr-walk"><span class="rail walk"></span>${svg(MODES[2].icon, 'wi')}<div><div>${esc(t('Walk to {place}', { place: target ?? t('destination') }))}</div><div class="muted small">${fmtTime(l.time)} · ${fmtDist(l.dist)}</div>
          ${l.steps.length > 2 ? `<details><summary>${t('Walking directions')}</summary><ol class="steps mini">${l.steps.map(stepRow).join('')}</ol></details>` : ''}</div></li>`);
      } else {
        const c = l.line!.color;
        rows.push(`<li class="tr-stop"><i class="dot" style="border-color:${c}"></i><b>${esc(l.from!)}</b>${l.wait ? `<div class="muted small tr-wait" title="${t('No timetable in the export: this is a typical average wait for this kind of line')}">${t('Wait ~{time}', { time: fmtTime(l.wait) })} <span class="est">${t('estimate')}</span></div>` : ''}</li>`);
        const mid = (l.stopNames ?? []).slice(1, -1);
        rows.push(`<li class="tr-ride"><span class="rail" style="background:${c}"></span><div>
          <span class="line-pill" style="background:${c};color:${textOn(c)}"><img src="${iconDataUrl(l.line!.mode, c)}" alt="">${esc(l.line!.name)}</span>
          <div class="muted small" style="margin-top:6px">${t('{time} ride', { time: fmtTime(l.ride ?? l.time) })} · ${tn(l.stops ?? 0, '{n} stop', '{n} stops')}</div>
          ${mid.length ? `<details><summary>${tn(l.stops ?? 0, 'Ride {n} stop', 'Ride {n} stops')}</summary><ul class="mid">${mid.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}</div></li>`);
        rows.push(`<li class="tr-stop"><i class="dot" style="border-color:${c}"></i><b>${esc(l.to!)}</b></li>`);
      }
    });
    rows.push(`<li class="tr-place"><i class="dot d"></i><b>${esc(last()!.label)}</b></li>`);
    return head + `<ol class="transit-steps">${rows.join('')}</ol>${fareBox(P.fareCost(r))}<div class="dd-schem"><button class="pill" data-schem>${svg('<path d="M4 6h5v2H6v3h3v2H6v3h3v2H4V6zm11 0h5v12h-5v-2h3v-3h-3v-2h3V8h-3V6zM10 11h4v2h-4z"/>')}${t('Show on transit map')}</button></div><p class="muted small dd-note">${d.approx() ? t('Ride and waiting times are estimates. Ride times include stops and traffic.') : t('Ride times follow speed limits, stops and traffic. Waiting times are estimates.')}</p>`;
  }

  /** Maps without lane data: every route is worked out on estimated lanes. */
  function approxNote(): string {
    const saved = d.approx() ? d.savedLanes() : null;
    if (saved !== null) return `<div class="toll-note approx-note">${esc(t('Approximate route'))}<div class="small">${esc(saved >= 1 ? t('Lanes and one-way streets come from your save. Times may still differ a little from the game.') : t('Lanes and one-way streets come from your save on {pct}% of the roads. The rest are estimated, so times may be a little off.', { pct: Math.floor(100 * saved) }))}</div></div>`;
    if (!d.approx()) return '';
    const why = st.mode === 'drive'
      ? t('Speeds and one-way streets on this map are estimated from road types, so times may be off. For more accurate directions, add the save (.crp) the export was made from, or open a .cslmap export.')
      : t('Streets, paths and speeds are estimated: this map has no lane data.');
    return `<div class="toll-note approx-note">${esc(t('Approximate route'))}<div class="small">${esc(why)}</div></div>`;
  }
  /** How many locals go this way in the loaded save, and which of the suggested routes most of them take. */
  function localsNote(r: Route): string {
    const all = (st.results[r.mode] ?? []).map((x) => x.locals ?? 0);
    if (!r.locals || Math.max(...all) < 10) return ''; // a handful of trips says nothing about which way people go
    const n = r.locals.toLocaleString(locale());
    const most = all.length > 1 && all.filter((x) => x >= r.locals!).length === 1;
    return `<div class="locals-note" title="${esc(t('People and vehicles heading this way when the game was saved. Trips more than halfway along are left out.'))}">${most ? `<b>${t('Most used by locals')}</b> · ` : ''}${esc(r.mode === 'transit' ? tn(r.locals, '{n} resident rides at least half of this route', '{n} residents ride at least half of this route', { n }) : tn(r.locals, '{n} vehicle drives at least half of this route', '{n} vehicles drive at least half of this route', { n }))}</div>`;
  }
  /** Traffic-aware driving: what traffic adds, against the same route without it, and how much of it has data. */
  function trafficNote(r: Route): string {
    if (r.baseTime === undefined) return '';
    const extra = r.time - r.baseTime;
    // short slow stretches still cost a few seconds: only a route traffic leaves untouched says so
    const parts = [extra >= 30 ? t('Traffic adds about {time} to this route', { time: fmtTime(extra) }) : extra >= 5 ? t('Traffic adds under a minute') : t('No delay from traffic')];
    if ((r.trafficShare ?? 0) < 0.9) parts.push(t('traffic known for {pct}% of the route', { pct: Math.round((r.trafficShare ?? 0) * 100) }));
    // stretches where the save's vehicles tell the two directions apart use the traffic in the direction driven
    const pieces = r.legs.flatMap((l) => l.traffic ?? []);
    if (pieces.some((p) => p.split)) parts.push(t('by direction where the save shows it'));
    return `<div class="traffic-note">${esc(parts.join(' · '))}</div>`;
  }
  /** A last-resort route that drives against a likely (unconfirmed) one-way: never shown as an ordinary route. */
  function onewayNote(r: Route, long = false): string {
    const n = r.againstLikelyOneWay?.length;
    if (!n) return '';
    return `<div class="toll-note warn oneway-note">${t('No route obeys every one-way here: this one drives against a likely one-way direction')}${long ? `<div class="small">${d.approx() && d.savedLanes() === null ? t('One-way streets on this map are estimated, so this direction may be wrong. Check in game.') : t('That direction was inferred from the road layout and no vehicle has confirmed it, so it may be wrong. Check before driving.')}</div>` : ''}</div>`;
  }
  function tollDetails(r: Route): string {
    const tc = P.tollCost(r)!;
    return `<div class="toll-note${r.tollsUnavoidable ? ' warn' : ''}">${r.tollsUnavoidable ? t('Tolls can’t be avoided') : t('Has tolls')} · ${tn(tc.fees.length, '{n} booth', '{n} booths')} · ${tollSummary(tc)}</div>
      <button class="link-btn small" data-pricing="tolls">${tc.missing ? t('Set toll fees') : t('Edit toll fees')}</button>`;
  }
  function stepRow(s: Step): string {
    const fee = s.booth !== undefined ? P.tollFee(s.booth) : null;
    const right = fee ? `<div class="st-dist toll-fee">${fee.fee === null ? t('fee not set') : money(fee.fee)}</div>` : s.dist ? `<div class="st-dist">${fmtDist(s.dist)}</div>` : '';
    return `<li class="step" data-at="${s.at[0]},${s.at[1]}">${maneuverIcon(s.maneuver)}<div class="st-text">${esc(s.text)}</div>${right}</li>`;
  }

  // ---------------------------------------------------------- events
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.dir-close')) return close();
    const mode = (t.closest('.dir-mode') as HTMLElement | null)?.dataset.mode as Mode | undefined;
    if (mode) { st.mode = mode; st.sel = 0; st.expanded = false; drawRoutes(true); render(); return; }
    if (t.closest('.dir-swap')) { reorder(st.pts.map((_, i) => st.pts.length - 1 - i)); return; } // the whole trip, reversed
    const rm = (t.closest('[data-rm]') as HTMLElement | null)?.dataset.rm;
    if (rm !== undefined && st.pts.length > 2) { const was = typed(); st.pts.splice(+rm, 1); was.splice(+rm, 1); st.active = Math.min(st.active, st.pts.length - 1); renderFields(was); syncMarkers(); compute(); return; }
    const pricing = (t.closest('[data-pricing]') as HTMLElement | null)?.dataset.pricing as 'tolls' | 'fares' | undefined;
    if (pricing) { const r = st.results[st.mode]?.[st.sel]; d.editPricing(pricing, pricing === 'tolls' && r?.tolls?.[0] ? { booth: r.tolls.find((x) => P.tollFee(x.booth).fee === null)?.booth ?? r.tolls[0].booth } : undefined); return; }
    if (t.closest('[data-schem]')) { const r = st.results[st.mode]?.[st.sel]; if (r) d.showOnSchematic(r); return; }
    if (t.closest('[data-back]')) { st.expanded = false; render(); sheet.to('half'); return; }
    if (t.closest('[data-sim]')) { const r = st.results[st.mode]?.[st.sel]; if (r) d.simulate(r, last()?.label ?? ''); return; }
    if (t.closest('[data-details]')) { st.expanded = true; render(); body.scrollTop = 0; sheet.to('full'); return; }
    const step = (t.closest('[data-at]') as HTMLElement | null)?.dataset.at;
    if (step) { const [lng, lat] = step.split(',').map(Number); map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 17), speed: 1.5 }); return; }
    const card = t.closest('.dir-card') as HTMLElement | null;
    if (card) { const i = +card.dataset.idx!; if (i === st.sel) { st.expanded = true; sheet.to('full'); } else { st.sel = i; } drawRoutes(true); render(); }
  });

  const avoid = $<HTMLInputElement>('#dirAvoidTolls');
  avoid.addEventListener('change', () => { st.avoidTolls = avoid.checked; compute(); });
  const avoidHighways = $<HTMLInputElement>('#dirAvoidHighways');
  avoidHighways.addEventListener('change', () => { st.avoidHighways = avoidHighways.checked; compute(); });
  const trafficBox = $<HTMLInputElement>('#dirTraffic');
  /** the worker's router holds one traffic switch: Directions, reach and closures all follow it */
  // st.traffic is the user's choice and outlives a removed or reloaded save; it applies while traffic data is loaded
  const trafficOn = () => st.traffic && d.simTraffic();
  // per-direction estimates: a separate experimental choice, offered while traffic-aware routing is on and the save has them
  const sendTraffic = () => {
    worker.postMessage({ type: 'traffic', on: trafficOn(), dir: trafficOn() && st.trafficDir && d.simTrafficDir() });
    $<HTMLElement>('.dir-traffic-note').hidden = !trafficOn();
    $<HTMLElement>('#dirTrafficDirRow').hidden = !(trafficOn() && d.simTrafficDir());
    trafficDirBox.checked = st.trafficDir;
  };
  const trafficDirBox = $<HTMLInputElement>('#dirTrafficDir');
  trafficDirBox.addEventListener('change', () => { st.trafficDir = trafficDirBox.checked; sendTraffic(); compute(); });
  trafficBox.addEventListener('change', () => { st.traffic = trafficBox.checked; sendTraffic(); compute(); });
  /** the save's rules or traffic were loaded or removed: show the traffic switch while its data exists, and re-route */
  function rulesChanged() {
    const tr = d.simTraffic();
    $<HTMLElement>('#dirTrafficRow').hidden = !tr;
    trafficBox.checked = st.traffic;
    sendTraffic(); // a new load resets the router's switch: send the page's choice again
    // only while Directions is open: a closed panel must not draw its last route again (opening it re-routes)
    if (complete() && isOpen()) compute();
  }

  // autocomplete for the two fields
  let sugItems: { place: Place; sub: string; icon: string }[] = [];
  let sugActive = -1;
  function suggest(input: HTMLInputElement) {
    st.active = +input.dataset.k!;
    const q = input.value.trim().toLowerCase();
    const city = d.city();
    if (!city || !q) { sug.hidden = true; return; }
    const seen = new Set<string>();
    const hits = city.search.filter((s) => s.kind !== 'line' && (s.name.toLowerCase().includes(q) || d.kindOf(s).toLowerCase().includes(q)) && !seen.has(s.kind + s.name) && seen.add(s.kind + s.name))
      .sort((a, b) => fits(a, q) - fits(b, q) || rank(a) - rank(b)).slice(0, 8);
    sugItems = hits.map((s) => ({ place: { label: s.name, ll: s.center as LL }, sub: d.kindOf(s), icon: s.kind === 'station' ? iconDataUrl(s.sub) : s.kind === 'poi' ? iconDataUrl(s.sub) : '' }));
    sugActive = sugItems.length ? 0 : -1;
    sug.style.top = (input.offsetTop + input.offsetHeight + 4) + 'px';
    sug.innerHTML = sugItems.length ? sugItems.map((s, i) => `<div class="sg${i === sugActive ? ' on' : ''}" data-i="${i}">${s.icon ? `<img src="${s.icon}" alt="">` : `<span class="sg-pin">${svg('<path d="M12 2a7 7 0 0 0-7 7c0 5.3 7 13 7 13s7-7.7 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/>')}</span>`}<div><div>${esc(s.place.label)}</div><small>${esc(s.sub)}</small></div></div>`).join('') : `<div class="sg-none">${t('No matching places')}</div>`;
    sug.hidden = false;
  }
  /** its name begins with it, has it, or it is only what kind of place it is */
  const fits = (s: SearchEntry, q: string) => { const i = s.name.toLowerCase().indexOf(q); return i === 0 ? 0 : i > 0 ? 1 : 2; };
  const rank = (s: SearchEntry) => ({ station: 0, district: 1, park: 2, poi: 3, road: 4 } as Record<string, number>)[s.kind] ?? 5;
  // the fields are made again as the trip changes: listen on their container
  const inputOf = (e: Event) => ((e.target as HTMLElement).matches('input[data-k]') ? (e.target as HTMLInputElement) : null);
  fields.addEventListener('input', (e) => { const input = inputOf(e); if (input) suggest(input); });
  fields.addEventListener('focusin', (e) => { const input = inputOf(e); if (input) { st.active = +input.dataset.k!; input.select(); } });
  fields.addEventListener('focusout', (e) => { if (inputOf(e)) setTimeout(() => (sug.hidden = true), 150); });
  fields.addEventListener('keydown', (e) => {
    const input = inputOf(e);
    if (!input) return;
    const k = +input.dataset.k!;
    // Alt+↑/↓ moves this point earlier or later in the trip (the keyboard's way to reorder)
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); sug.hidden = true; move(k, e.key === 'ArrowUp' ? -1 : 1); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!sugItems.length) return; sugActive = (sugActive + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length; sug.querySelectorAll('.sg').forEach((x, i) => x.classList.toggle('on', i === sugActive)); }
    else if (e.key === 'Enter' && sugActive >= 0 && !sug.hidden) { setPoint(k, sugItems[sugActive].place); sug.hidden = true; input.blur(); }
    else if (e.key === 'Escape') { sug.hidden = true; input.blur(); }
  });
  sug.addEventListener('mousedown', (e) => { const i = (e.target as HTMLElement).closest('[data-i]') as HTMLElement | null; if (i) { e.preventDefault(); setPoint(st.active, sugItems[+i.dataset.i!].place); sug.hidden = true; } });

  return {
    open, close, isOpen, onResult,
    /** another city: its places are not this one's */
    reset() { if (isOpen()) close(); st.pts = [null, null]; }, redraw: () => drawRoutes(), rulesChanged,
    /** traffic-aware routing is on (reach and closures say so) */
    trafficOn,
    /** language changed: relabel and re-ask the worker, whose step text is in the UI language */
    relang() { applyStatic(el); renderFields(); if (isOpen()) compute(); },
    /** a click on the map while directions are open fills the first empty field, else the active one */
    mapClick(ll: LL, label: string, seg?: number) { const empty = st.pts.findIndex((p) => !p); setPoint(empty >= 0 ? empty : st.active, { label, ll, ...(seg !== undefined ? { seg } : {}) }); },
    setFrom: (p: Place) => { if (!isOpen()) open({ from: p }); else setPoint(0, p); },
    setTo: (p: Place) => { if (!isOpen()) open({ to: p }); else setPoint(st.pts.length - 1, p); },
    /** add a stop before the destination (map menu); false when the trip is full or directions aren't set up */
    addStop(p: Place): boolean {
      if (!isOpen() || !complete() || st.pts.length >= MAX_POINTS) return false;
      const was = typed(); st.pts.splice(st.pts.length - 1, 0, p); was.splice(was.length - 1, 0, ''); renderFields(was); syncMarkers(); compute(); return true;
    },
    /** directions are open with a start and destination, and room for another stop (the map menu offers "Add stop") */
    canAddStop: () => isOpen() && complete() && st.pts.length < MAX_POINTS,
  };
}

function textOn(hex: string) {
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 165 ? '#202124' : '#ffffff';
}
export type { XY, Leg };
