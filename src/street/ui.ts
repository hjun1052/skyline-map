// Opening the street view from the map, and the controls around it. Needs a loaded save (where everything stands) and
// the player's own game on this computer (what it looks like, local/); the 3D part is only fetched when it opens.
import { Marker, type Map as GlMap, type MapMouseEvent } from 'maplibre-gl';
import { fromLngLat, toLngLat } from '../geo';
import { locale, t } from '../i18n';
import type { CityScene } from './city';
import type { Info } from './assets';
import type { Street } from './view';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const GUIDE = 'https://github.com/hjun1052/skyline-map#street-view-with-your-own-game';
const KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
const clock = (h: number) => new Date(2000, 0, 1, Math.floor(h), Math.round((h % 1) * 60)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });

export interface StreetDeps {
  worker: Worker; toast: (s: string) => void; city: () => string | null;
  /** the loaded save's in-game date as text; null without a save */
  saveDate: () => string | null;
  openSave: () => void; onOpen: () => void;
}

export function createStreet(map: GlMap, button: HTMLElement, deps: StreetDeps) {
  let picking = false, view: Street | null = null, root: HTMLElement | null = null, ask = 0, hour = 15;
  const answers = new Map<number, (r: unknown) => void>();

  function pick(on: boolean) {
    picking = on;
    button.classList.toggle('on', on); button.setAttribute('aria-pressed', String(on));
    map.getCanvas().style.cursor = on ? 'crosshair' : '';
    if (on) deps.toast(t('Click where you want to stand')); else document.getElementById('toast')!.hidden = true;
  }
  /** what is missing before it can open, said once with the way to get it */
  function explain(save: boolean, title = t('Street view')) {
    const d = document.createElement('dialog');
    d.className = 'card vellum-notice'; d.setAttribute('aria-labelledby', 'svTitle');
    d.innerHTML = `<h2 id="svTitle">${esc(title)}</h2>` + (save
      ? `<p>${esc(t('Street view and satellite pictures show your city with the models of your own game. For that they need the save (.crp) this map was exported from.'))}</p>`
      : `<p>${esc(t('Street view and satellite pictures show your city with the models of your own game and Workshop items. The models stay on your computer, so this only works in the copy of Skyline Map you run there.'))}</p>
        <p class="vn-hint"><a href="${GUIDE}" target="_blank" rel="noopener">${esc(t('How to run it on your computer'))}</a></p>`)
      + `<div class="vn-actions"><button type="button" class="pill${save ? '' : ' primary'}" data-v="x">${esc(t('Close'))}</button>${save ? `<button type="button" class="pill primary" data-v="save">${esc(t('Choose save file'))}</button>` : ''}</div>`;
    document.body.append(d);
    d.onclick = (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v) d.close(); if (v === 'save') deps.openSave(); };
    d.onclose = () => d.remove();
    d.showModal();
  }
  async function able(title?: string): Promise<boolean> {
    if (deps.saveDate() === null) { explain(true, title); return false; }
    // the public site has no such address, or answers it with a page
    const info = await fetch('/local/info').then((r) => r.ok ? r.json() as Promise<Info> : null).catch(() => null);
    if (!info?.game) { explain(false, title); return false; }
    return true;
  }
  /** where everything stands; null when the save doesn't tell (a .skysave has no buildings, props and trees to place) */
  const scene = () => new Promise<(CityScene & { terrainSize: number }) | null>((ok) => { answers.set(++ask, ok as (r: unknown) => void); deps.worker.postMessage({ type: 'scenery', id: ask }); }).then((s): CityScene | null => { if (!s) return null; const { terrainSize, ...rest } = s; return { ...rest, size: terrainSize }; });

  async function enter(ll: [number, number]) {
    if (root || !(await able()) || root) return;
    pick(false); deps.onOpen();
    const [x, z] = fromLngLat(...ll), el = root = document.createElement('div'), back = document.activeElement as HTMLElement | null;
    el.id = 'street'; el.tabIndex = -1; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', t('Street view'));
    el.innerHTML = `<div class="sv-view"></div>
      <div class="sv-head"><button class="icon-btn" data-sv="close" aria-label="${esc(t('Back to the map'))}" title="${esc(t('Back to the map'))}"><svg viewBox="0 0 24 24"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg></button><div><b></b><span>${esc([deps.city(), deps.saveDate()].filter(Boolean).join(' · '))}</span></div></div>
      <label class="sv-time"><svg viewBox="0 0 24 24"><path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11 1h2v3h-2zm0 19h2v3h-2zM1 11h3v2H1zm19 0h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zm12.1 12.1 1.4-1.4 2.1 2.1-1.4 1.4zM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1z"/></svg><input type="range" min="0" max="23.75" step="0.25" value="${hour}" aria-label="${esc(t('Time of day'))}"><output>${esc(clock(hour))}</output></label>
      <p class="sv-tip">${esc(t('Drag to look around. Click an arrow or the road to move along the street, or use the arrow keys.'))}</p>
      <div class="sv-map" role="img" aria-label="${esc(t('Map of where you are. Click a street to go there.'))}" title="${esc(t('Map of where you are. Click a street to go there.'))}"></div>
      <details class="sv-miss" hidden><summary></summary><ul></ul></details>
      <div class="sv-load" role="status"><b>${esc(t('Building the street from your game files…'))}</b><div class="sim-progress"><i></i></div></div>`;
    document.body.append(el); document.body.classList.add('street-on'); el.focus();
    const $ = <E extends HTMLElement>(q: string) => el.querySelector<E>(q)!, load = $('.sv-load');
    const gone = () => root !== el;
    el.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }; // until there is something to walk through
    let street: Street;
    try {
      const [mod, s] = await Promise.all([import('./view'), scene()]);
      if (gone()) return;
      if (!s) { close(); explain(true); return; }
      street = view = new mod.Street($('.sv-view'), s, { x, z, heading: map.getBearing() * Math.PI / 180, hour }, () => status(), () => follow());
      if (!await street.open()) { close(); deps.toast(t('There is no street here')); return; }
    } catch (e) {
      console.error(e);
      if (!gone()) { close(); deps.toast(t('Street view could not be opened')); }
      return;
    }
    if (gone()) return;
    // the first look waits until what is near is there, but never long
    let cover = 0;
    function wait() {
      const t0 = performance.now();
      load.classList.remove('done'); clearInterval(cover);
      cover = window.setInterval(() => { if (gone() || !street.city.loading && performance.now() - t0 > 600 || performance.now() - t0 > 15000) { clearInterval(cover); load.classList.add('done'); if (!gone()) document.body.classList.add('sv-mapped'); } }, 150);
    }
    // the map itself, made small, in a corner: north up, with a mark that turns the way one looks
    const me = document.createElement('div');
    me.className = 'sv-me'; me.innerHTML = '<svg viewBox="0 0 64 64"><path d="M32 32 14 4a34 34 0 0 1 36 0z"/><circle cx="32" cy="32" r="8"/></svg>';
    const mark = new Marker({ element: me, rotationAlignment: 'map' }).setLngLat(ll).addTo(map), was = { zoom: map.getZoom(), pitch: map.getPitch() };
    const here = () => { const p = toLngLat(street.pos.x, -street.pos.z); mark.setLngLat(p); return p; };
    let next = 0;
    function follow() {
      if (gone()) return;
      mark.setRotation(street.heading * 180 / Math.PI);
      next ||= window.setTimeout(() => { next = 0; if (!gone()) map.jumpTo({ center: here() }); }, 100); // often enough at this size
    }
    map.jumpTo({ center: here(), pitch: 0, bearing: 0, zoom: 16.2 }); follow(); wait();
    const small = $('.sv-map');
    small.onclick = (e) => {
      const r = small.getBoundingClientRect(), to = map.unproject([e.clientX - r.left, e.clientY - r.top]), [mx, mz] = fromLngLat(to.lng, to.lat), far = Math.hypot(mx - street.pos.x, mz + street.pos.z) > 250;
      if (!street.stand(mx, mz, 80)) { deps.toast(t('There is no street here')); return; }
      if (far) wait();
      status(); el.focus({ preventScroll: true });
    };
    small.addEventListener('wheel', (e) => { e.preventDefault(); map.jumpTo({ center: map.getCenter(), zoom: Math.max(13, Math.min(18.5, map.getZoom() - e.deltaY * 0.004)) }); }, { passive: false });
    let missing = -1;
    function status() {
      if (gone() || !view) return;
      const name = view.spot && names?.get(view.spot.seg);
      $('.sv-head b').textContent = name || t('Street view');
      if (view.city.missing.size === missing) return;
      missing = view.city.missing.size;
      const m = $<HTMLDetailsElement>('.sv-miss'); m.hidden = !missing;
      $('.sv-miss summary').textContent = t('Not in your game files: {n}', { n: missing });
      $('.sv-miss ul').innerHTML = [...view.city.missing].sort().map((n) => `<li>${esc(n.replace(/^\d+\./, '').replace(/_Data$/, ''))}</li>`).join('');
    }
    const names = (street.scenery as { names?: Map<number, string> }).names;
    status();

    // looking round and moving on
    const v = $('.sv-view'), fingers = new Map<number, [number, number]>();
    let moved = 0, spread = 0;
    v.onpointerdown = (e) => { if (e.button) return; v.setPointerCapture(e.pointerId); if (!fingers.size) moved = 0; fingers.set(e.pointerId, [e.clientX, e.clientY]); spread = 0; street.mouse = null; el.focus({ preventScroll: true }); };
    const spot = (e: PointerEvent): [number, number] => { const r = v.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2]; };
    v.onpointerleave = () => { street.mouse = null; };
    v.onpointermove = (e) => {
      const p = fingers.get(e.pointerId);
      if (!p) { if (e.pointerType === 'mouse') street.mouse = spot(e); return; }
      const dx = e.clientX - p[0], dy = e.clientY - p[1], turn = street.camera.fov * Math.PI / 180 / v.clientHeight;
      fingers.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
      if (fingers.size === 1) { street.look(-dx * turn, dy * turn); return; }
      const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (spread) street.zoom(spread / d);
      spread = d;
    };
    v.onpointerup = v.onpointercancel = (e) => {
      if (!fingers.delete(e.pointerId) || fingers.size || moved > 6 || e.type !== 'pointerup') return;
      if (street.go(...spot(e))) $('.sv-tip')?.classList.add('done');
    };
    v.addEventListener('wheel', (e) => { e.preventDefault(); street.zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
    el.onkeydown = (e) => {
      e.stopPropagation(); // the map's own shortcuts stay quiet
      const k = e.key.toLowerCase();
      if (k === 'escape') { close(); return; }
      if (k === 'tab') { // focus stays in here
        const f = [...el.querySelectorAll<HTMLElement>('button, input, summary')].filter((x) => x.offsetParent), i = f.indexOf(document.activeElement as HTMLElement), n = i + (e.shiftKey ? -1 : 1);
        if (n < 0 || n >= f.length) { e.preventDefault(); f.at(e.shiftKey ? -1 : 0)?.focus(); }
        return;
      }
      if ((e.target as HTMLElement).matches('input') && k.startsWith('arrow')) return;
      if (KEYS.has(k) && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); street.keys.add(k); $('.sv-tip')?.classList.add('done'); }
    };
    el.onkeyup = (e: KeyboardEvent) => { street.keys.delete(e.key.toLowerCase()); };
    el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget as Node)) street.keys.clear(); });
    const slider = $<HTMLInputElement>('.sv-time input');
    let due = 0;
    slider.oninput = () => { hour = +slider.value; $('.sv-time output').textContent = clock(hour); if (!due) due = requestAnimationFrame(() => { due = 0; if (!gone()) street.setHour(hour); }); };
    closing = () => { clearInterval(cover); mark.remove(); map.jumpTo({ pitch: was.pitch, zoom: Math.max(was.zoom, 16) }); if (back?.isConnected) back.focus(); };
  }
  let closing: (() => void) | null = null;
  function close() {
    if (!root) return;
    const v = view, el = root;
    view = root = null;
    if (v?.city.ready) map.jumpTo({ center: toLngLat(v.pos.x, -v.pos.z), bearing: v.heading * 180 / Math.PI });
    v?.close(); el.remove(); document.body.classList.remove('street-on', 'sv-mapped'); map.resize();
    closing?.(); closing = null;
  }
  document.addEventListener('click', (e) => { if (root && (e.target as HTMLElement).closest('#street [data-sv="close"]')) close(); });
  button.onclick = async () => { if (picking) pick(false); else if (await able()) pick(true); };
  window.addEventListener('keydown', (e) => { if (picking && e.key === 'Escape') pick(false); });

  return {
    enter, close, able, scene, explain,
    isOpen: () => !!root,
    /** the map was clicked: true when that chose where to stand */
    click(e: MapMouseEvent) { if (!picking) return false; void enter([e.lngLat.lng, e.lngLat.lat]); return true; },
    onMessage(m: { id: number; result: unknown }) { answers.get(m.id)?.(m.result); answers.delete(m.id); },
  };
}
