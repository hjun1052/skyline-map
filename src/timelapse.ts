// City time-lapse, in the order the city was built where a save tells it (built.ts), or by date: older exports of the open city say when each road, building and transit line first
// appeared; a slider (and Play) then filters the map to what existed at each export. Only the open, newest
// export is drawn, so things demolished since never appear. See history.ts for the matching.
import type { Map as MLMap, GeoJSONSource, FilterSpecification } from 'maplibre-gl';
import type { BuiltCity } from './build';
import { t, locale, fmtFixed } from './i18n';
import { ROAD_CLASSES } from './geo';
import { fmtLong, onUnits } from './units';

const TAGGED = ['roads', 'rails', 'lots', 'buildings', 'transit'];
const HIDDEN = ['places', 'roadLabels', 'ground', 'garden']; // labels, lawns and trees of places that may not exist yet
/** the build order is shown in this many steps */
const STEPS = 80;

interface Older { name: string; get: () => Promise<ArrayBuffer> }
export function createTimelapse(map: MLMap, deps: { worker: Worker; city: () => BuiltCity | null; /** this city's exports in the folder that is open */ folder: () => Older[]; /** whether older exports can be compared with it */ dated: () => boolean; openSave: () => void; toast: (m: string) => void; onOpen: () => void }) {
  /** by id, when each thing was built: a place in the order (`last` = now), or null where no save tells it */
  interface Order { last: number; seg: [number, number][]; bld: [number, number][]; line: [number, number][] }
  let order: Order | null = null;
  const st = { ordered: false, active: false, loading: false, times: [] as number[], i: 0, playing: 0, msg: '' };
  let turn = 0;
  const saved = new Map<string, { filter: unknown; vis: unknown }>();
  let waiters = new Map<string, (m: any) => void>();
  const wait = (key: string) => new Promise<any>((res) => waiters.set(key, res));

  const el = document.createElement('div');
  el.id = 'timelapse'; el.className = 'card'; el.hidden = true;
  document.body.appendChild(el);
  const input = document.createElement('input');
  input.type = 'file'; input.multiple = true; input.accept = '.cslmap,.gz,.vellummap,.cmm'; input.hidden = true;
  document.body.appendChild(input);
  input.onchange = () => { const fs = [...(input.files ?? [])]; input.value = ''; if (fs.length) void load(fs.map((f) => ({ name: f.name, get: () => f.arrayBuffer() }))); };

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const fmtDate = (ms: number) => new Date(ms).toLocaleString(locale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  const when = (T: number) => (st.ordered ? t('Order it was built in') : fmtDate(T)), place = () => (st.ordered ? `${Math.round((100 * st.i) / (st.times.length - 1))}%` : t('Export {i} of {n}', { i: st.i + 1, n: st.times.length }));

  function stats(T: number) {
    const c = deps.city();
    if (!c) return { blds: 0, km: 0 };
    const lots = c.sources.lots as any, roads = c.sources.roads as any;
    let blds = 0, m = 0;
    for (const f of lots.features) if ((f.properties.born ?? 0) <= T && !f.properties.part) blds++;
    // roads with car lanes; without a lane table (.vellummap) the drawn road classes stand in
    const noLanes = c.meta.source?.lanes === false;
    for (const f of roads.features) if ((f.properties.born ?? 0) <= T && (f.properties.lanes > 0 || (noLanes && ROAD_CLASSES.has(f.properties.cls)))) m += f.properties.len ?? 0;
    return { blds, km: m / 1000 };
  }

  function render() {
    void ['City time-lapse', 'Close', 'Choose older map files of {city} to see it grow.', 'Choose files', 'Turn on timestamps in the CSLMapView settings to keep every map file.', 'Reading {i} of {n}…', 'Play', 'Pause', 'Buildings', 'Road length', 'Export {i} of {n}', 'Shows when today\'s roads, buildings and lines first appeared; things demolished since aren\'t shown.', 'Load other exports', 'Open the save of {city} to see it grow, or choose older map files.', 'Open save', 'Order it was built in', 'Shows what still stands, in the order it was built. A save has no dates.', 'See by date', 'See by order'];
    const city = deps.city()?.meta.name ?? '', from = deps.city()?.meta.source?.format;
    const head = `<div class="m-head"><b>${t('City time-lapse')}</b><button class="icon-btn tl-close" aria-label="${t('Close')}"><svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/></svg></button></div>`;
    if (st.times.length < 2) {
      el.innerHTML = `${head}
        <p class="tl-lede">${esc(t(order ? 'Choose older map files of {city} to see it grow.' : 'Open the save of {city} to see it grow, or choose older map files.', { city }))}</p>
        ${st.loading ? `<p class="tl-msg">${esc(st.msg)}</p>` : `<div class="tl-actions">${order ? '' : `<button class="pill primary" data-a="save">${t('Open save')}</button>`}<button class="pill${order ? ' primary' : ''}" data-a="pick">${t('Choose files')}</button>${order ? `<button class="pill" data-a="order">${t('See by order')}</button>` : ''}</div>
        ${st.msg ? `<p class="tl-msg">${esc(st.msg)}</p>` : ''}${from === 'cmm' ? '' : `<p class="tl-note">${from === 'vellummap' ? t('Vellum Bridge keeps every export as its own file in the city\'s folder.') : t('Turn on timestamps in the CSLMapView settings to keep every map file.')}</p>`}`}`;
      return;
    }
    const T = st.times[st.i], s = stats(T), n = st.times.length;
    el.innerHTML = `${head}
      <div class="tl-date"><b>${esc(when(T))}</b><span>${esc(place())}</span></div>
      <div class="tl-row">
        <button class="icon-btn tl-play" aria-label="${st.playing ? t('Pause') : t('Play')}">${st.playing ? '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>'}</button>
        <input class="tl-range" type="range" min="0" max="${n - 1}" step="1" value="${st.i}" aria-label="${esc(st.ordered ? t('Order it was built in') : when(T))}"${st.ordered ? ` aria-valuetext="${place()}"` : ''} />
      </div>
      <div class="m-stats"><div><span>${t('Buildings')}</span><b>${s.blds.toLocaleString(locale())}</b></div><div><span>${t('Road length')}</span><b>${fmtLong(s.km * 1000)}</b></div></div>
      <p class="tl-note">${st.ordered ? `${t('Shows what still stands, in the order it was built. A save has no dates.')}${deps.dated() ? ` <button class="link-btn" data-a="dates">${t('See by date')}</button>` : ''}` : `${t('Shows when today\'s roads, buildings and lines first appeared; things demolished since aren\'t shown.')} <button class="link-btn" data-a="pick">${t('Load other exports')}</button>${order ? ` <button class="link-btn" data-a="order">${t('See by order')}</button>` : ''}`}</p>`;
  }

  /** Filter the map to what existed at the current export. */
  function apply() {
    if (!st.active || st.times.length < 2) return;
    const T = st.times[st.i];
    for (const id of map.getLayersOrder()) {
      const l = map.getLayer(id) as { id: string; source?: string } | undefined;
      if (!l?.source) continue;
      if (TAGGED.includes(l.source)) {
        if (!saved.has(l.id)) saved.set(l.id, { filter: map.getFilter(l.id), vis: undefined });
        const orig = saved.get(l.id)!.filter as FilterSpecification | undefined;
        const cond: FilterSpecification = ['<=', ['coalesce', ['get', 'born'], 0], T];
        map.setFilter(l.id, orig ? ['all', orig, cond] as FilterSpecification : cond);
      } else if (HIDDEN.includes(l.source)) {
        if (!saved.has(l.id)) saved.set(l.id, { filter: undefined, vis: map.getLayoutProperty(l.id, 'visibility') });
        map.setLayoutProperty(l.id, 'visibility', 'none');
      }
    }
  }
  function restore() {
    for (const [id, s] of saved) {
      if (!map.getLayer(id)) continue;
      if (s.vis !== undefined || HIDDEN.includes((map.getLayer(id) as any).source)) map.setLayoutProperty(id, 'visibility', (s.vis as any) ?? 'visible');
      else map.setFilter(id, (s.filter as FilterSpecification) ?? null);
    }
    saved.clear();
  }

  function stop() { if (st.playing) { clearInterval(st.playing); st.playing = 0; } }
  function play() {
    if (st.i >= st.times.length - 1) st.i = 0;
    let late = 0;
    st.playing = window.setInterval(() => {
      if (st.ordered && !map.areTilesLoaded() && late++ < 10) return; // a large city: the last step is still being drawn
      late = 0;
      if (st.i >= st.times.length - 1) { stop(); render(); return; }
      st.i++; apply(); if (st.ordered) { el.querySelector<HTMLInputElement>('.tl-range')!.value = String(st.i); figures(); } else render();
    }, st.ordered ? 180 : 700);
    apply(); render();
  }

  function tagAll(c: BuiltCity, born: Pick<Order, 'seg' | 'bld' | 'line'>) {
    const by = { seg: new Map(born.seg), bld: new Map(born.bld), line: new Map(born.line) };
    const tag = (k: string, of: (f: any) => number | undefined) => {
      const fc = c.sources[k as keyof typeof c.sources] as any;
      for (const f of fc.features) { const v = of(f); if (v !== undefined) f.properties.born = v; else delete f.properties.born; }
      (map.getSource(k) as GeoJSONSource | undefined)?.setData(fc);
    };
    tag('roads', (f) => by.seg.get(f.properties.id)); tag('rails', (f) => by.seg.get(f.properties.id));
    tag('lots', (f) => by.bld.get(f.properties.id)); tag('buildings', (f) => by.bld.get(f.properties.id ?? f.id));
    tag('transit', (f) => Math.max(by.line.get(f.properties.line) ?? 0, by.seg.get(f.properties.seg) ?? 0));
  }
  /** from far away, go to where the city stands, clear of the panel (a few farms out in the country don't count) */
  function frame(c: BuiltCity) {
    const at = (c.sources.lots as any).features.map((f: any) => f.geometry.coordinates[0][0]) as [number, number][];
    if (at.length < 20) return;
    const side = (k: 0 | 1) => { const v = at.map((p) => p[k]).sort((a, b) => a - b); return [v[Math.floor(v.length * 0.03)], v[Math.floor(v.length * 0.97)]]; };
    const [w, e] = side(0), [s, n] = side(1), wide = map.getContainer().clientWidth > 640;
    const to = map.cameraForBounds([[w, s], [e, n]], { padding: { top: 80, bottom: el.offsetHeight + 50, left: wide ? 60 : 16, right: wide ? 80 : 16 }, bearing: map.getBearing() });
    if (to?.zoom !== undefined && to.zoom > map.getZoom()) map.easeTo({ ...to, duration: 600 });
  }
  /** what the save says about the order; false: nothing */
  async function loadOrder(): Promise<boolean> {
    const mine = ++turn, c = deps.city();
    if (!order) {
      const got = wait('built');
      deps.worker.postMessage({ type: 'built' });
      const r = await got;
      if (mine !== turn || !c || !st.active) return true; // closed, or another city was opened
      if (!r.order) return false;
      order = r.order as Order;
    }
    if (!c) return true;
    stop(); restore(); tagAll(c, order);
    const last = order.last, steps = Math.min(STEPS, last);
    st.ordered = true; st.loading = false; st.msg = ''; st.i = 0;
    st.times = Array.from({ length: steps + 1 }, (_, i) => Math.round((last * i) / steps));
    render(); frame(c);
    play();
    return true;
  }

  async function load(files: Older[]) {
    const mine = ++turn;
    try { await loadAll(files, mine); } catch (err) { if (mine !== turn) return; st.loading = false; st.times = []; st.msg = (err as Error).message; render(); }
  }
  async function loadAll(files: Older[], mine: number) {
    const c = deps.city();
    if (!c) return;
    stop(); restore(); st.times = []; st.ordered = false; st.loading = true; st.msg = ''; render();
    deps.worker.postMessage({ type: 'historyStart' });
    const start = await wait('historyStart');
    const times = new Set<number>([start.time]);
    let other = 0, bad = 0;
    for (let k = 0; k < files.length; k++) {
      st.msg = t('Reading {i} of {n}…', { i: k + 1, n: files.length }); render();
      try {
        const buf = await files[k].get();
        if (mine !== turn) return; // another city was opened
        deps.worker.postMessage({ type: 'historyFile', id: k, buffer: buf }, [buf]);
        const r = await wait('historyFile');
        if (r.bad) bad++;
        else if (r.name !== start.name) other++;
        else if (Number.isFinite(r.time) && r.time <= start.time) times.add(r.time);
      } catch { bad++; /* gone meanwhile */ }
    }
    deps.worker.postMessage({ type: 'historyDone' });
    const born = await wait('history');
    // tag the open city's features with first-seen times and redraw those sources
    tagAll(c, born);
    st.loading = false;
    st.times = [...times].sort((a, b) => a - b);
    st.i = 0;
    const skipped = [other && t('Skipped {n} files from other cities.', { n: other }), bad && t('Files that could not be read: {n}', { n: bad })].filter(Boolean).join(' ');
    st.msg = skipped;
    if (st.times.length < 2) { st.msg = [t('No older exports of {city} found.', { city: start.name }), skipped].filter(Boolean).join(' '); render(); return; }
    if (skipped) deps.toast(skipped);
    apply(); render();
  }

  el.addEventListener('click', (e) => {
    const tg = e.target as HTMLElement;
    if (tg.closest('.tl-close')) return close();
    if (tg.closest('.tl-play')) { if (st.playing) { stop(); render(); } else play(); return; }
    const a = tg.closest<HTMLElement>('[data-a]')?.dataset.a;
    if (a === 'pick') input.click();
    if (a === 'save') { close(); deps.openSave(); }
    if (a === 'order') void loadOrder();
    if (a === 'dates') { const older = deps.folder(); if (older.length > 1) void load(older); else input.click(); }
  });
  el.addEventListener('input', (e) => {
    const r = e.target as HTMLInputElement;
    if (!r.classList.contains('tl-range')) return;
    stop(); st.i = +r.value; apply();
    // update the text without rebuilding the slider under the pointer
    figures();
    el.querySelector('.tl-play')!.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  });

  function figures() {
    const T = st.times[st.i], s = stats(T);
    el.querySelector('.tl-date b')!.textContent = when(T);
    el.querySelector('.tl-date span')!.textContent = place();
    if (st.ordered) el.querySelector('.tl-range')!.setAttribute('aria-valuetext', place());
    const b = el.querySelectorAll('.m-stats b'); b[0].textContent = s.blds.toLocaleString(locale()); b[1].textContent = fmtLong(s.km * 1000);
  }

  function open() {
    deps.onOpen();
    st.active = true; el.hidden = false;
    if (st.times.length >= 2) { apply(); render(); return; }
    if (st.loading) { render(); return; }
    void loadOrder().then((ok) => { if (!ok) byDate(); });
  }
  function byDate() {
    if (!deps.dated()) { close(); deps.toast(t('This map has no building order. Open the city\'s save again to see it grow.')); return; }
    render();
    const older = deps.folder();
    if (older.length > 1) void load(older).then(() => { if (st.active && st.times.length > 1) play(); });
  }
  function close() { stop(); st.active = false; el.hidden = true; restore(); }
  onUnits(() => { if (st.active) render(); });

  deps.worker.addEventListener('message', (e) => {
    const m = e.data, w = waiters.get(m.type);
    if (w) { waiters.delete(m.type); w(m); }
  });

  return {
    open, close,
    isActive: () => st.active,
    /** a new city was opened: forget the old time-lapse */
    reset() { close(); turn++; st.loading = false; st.ordered = false; order = null; st.times = []; st.msg = ''; waiters = new Map(); },
    /** around a style change: it is made on the map's own filters, then those of the time-lapse go back on top */
    pause() { if (st.active) restore(); },
    refresh() { if (st.active) { apply(); render(); } },
  };
}
