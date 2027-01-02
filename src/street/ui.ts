// Opening the street view from the map, and the controls around it. Needs a loaded save (where everything stands) and
// the player's own game (what it looks like), read from the Steam folder they drop here, once: what the city needs of it is kept in this
// browser (keep.ts). The 3D part is only fetched when it opens.
import { Marker, type Map as GlMap, type MapMouseEvent } from 'maplibre-gl';
import { fromLngLat, toLngLat } from '../geo';
import { locale, t } from '../i18n';
import type { CityScene } from './city';
import { apart, findIn, pickFrom, type Found } from './folder';
import { lacking } from './keep';
import { addFiles, keepFor, modelInfo, useKept } from './models';
import { detectOS } from '../findfile-os';
import type { Street } from './view';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
const clock = (h: number) => new Date(2000, 0, 1, Math.floor(h), Math.round((h % 1) * 60)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });

export interface StreetDeps {
  worker: Worker; toast: (s: string) => void; city: () => string | null;
  /** the loaded save's in-game date as text; null without a save */
  saveDate: () => string | null;
  /** resolves once a save on its way is there, or has failed */
  saved: () => Promise<void>;
  openSave: () => void; onOpen: () => void;
  /** the models come from other files now: what was made with the old ones is of no use */
  onModels: () => void;
  /** the start screen is up, where the folder is dropped for the maps in it */
  /** the open city is from Cities: Skylines II, whose models can't be read */ secondGame: () => boolean;
  atStart: () => boolean; onMaps: (maps: File[], quiet?: boolean) => void;
  /** how to make a map file; the desktop app found the game, and whether it has no exported maps */
  onGuide: () => void; onMapless: (none: boolean) => void;
  /** the saves in the folder: each map can have its own by itself */
  onSaves: (saves: File[], quiet?: boolean) => void;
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
  /** the save is missing: said once, with the way to get it */
  function explain(title = t('Street view')) {
    const d = document.createElement('dialog');
    d.className = 'card vellum-notice'; d.setAttribute('aria-labelledby', 'svTitle');
    d.innerHTML = `<h2 id="svTitle">${esc(title)}</h2><p>${esc(t('Street view, satellite pictures and the 3D map show your city with the models of your own game. For that they need the save (.crp) this map was exported from.'))}</p>
      <div class="vn-actions"><button type="button" class="pill" data-v="x">${esc(t('Close'))}</button><button type="button" class="pill primary" data-v="save">${esc(t('Choose save file'))}</button></div>`;
    document.body.append(d);
    d.onclick = (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v) d.close(); if (v === 'save') deps.openSave(); };
    d.onclose = () => d.remove();
    d.showModal();
  }
  async function able(title?: string): Promise<boolean> {
    if (deps.secondGame()) { deps.toast(t('Satellite view, street view and real models work with cities from the first game only.')); return false; }
    await deps.saved();
    if (deps.saveDate() === null) { explain(title); return false; }
    if (await modelInfo()) return true;
    const s = await scene(), lack = s && await lacking(s);
    return lack === 0 ? useKept(true) : askFolder(title, lack ?? 0);
  }
  /** would `able` say yes without asking for anything? */
  async function atHand(): Promise<boolean> {
    await deps.saved();
    const s = deps.saveDate() === null ? null : await scene();
    return !!s && (!!await modelInfo() || await lacking(s) === 0);
  }
  let keeping = 0, handed = false;
  /** other files: what is being kept of the ones before starts again with these */
  const read = (found: Found | Promise<Found>) => { keeping++; return addFiles(found); };
  /** keeps what the open city needs of the folder's files, while the page is used */
  async function keep() {
    if (handed) return; // the app brings the folder every time
    const mine = ++keeping, stop = () => mine !== keeping;
    await deps.saved();
    const s = stop() ? null : await scene();
    if (!s || stop()) return;
    try {
      // so that the browser doesn't clear it when the disk is full; Firefox would ask in the middle of something else
      if (!/Firefox/.test(navigator.userAgent)) void navigator.storage?.persist?.();
      if (await keepFor(s, stop) && !stop()) deps.toast(t('This city\'s models are kept in this browser now: next time it opens without the folder'));
    } catch (e) { console.error(e); if (!stop()) deps.toast(t('This city\'s models could not be kept in this browser: the folder is needed again next time')); }
  }
  // The desktop app (desktop/) finds the game's folders by itself and puts them in here, each time the page loads and when
  // the game wrote something new: read like chosen ones, without a word. It waits until this field is there. `data-from` says
  // which Steam library a folder is in, `data-more` that others follow at once.
  const field = document.createElement('input');
  field.type = 'file'; field.id = 'appFolder'; field.webkitdirectory = field.hidden = true;
  /** the exports by the folder they are in: a folder that comes again takes the place of its own only */
  const exports = new Map<string, File[]>();
  /** the game's, Workshop's and one's own files come one after another and are read once, together: who asks for models meanwhile waits for all of them */
  let models: Found = new Map(), all: ((found: Found) => void) | null = null;
  field.onchange = () => {
    const found = pickFrom(field.files ?? []), maps = apart(found, 'maps/'), saves = apart(found, 'saves/');
    handed ||= [...found.keys()].some((k) => k.startsWith('game/'));
    field.value = ''; field.dataset.taken = String(+(field.dataset.taken ?? 0) + 1); // the app waits for this before the next one
    if (saves.length) deps.onSaves(saves, true);
    const now = new Map<string, File[]>();
    for (const f of maps) { const of = `${field.dataset.from}/${f.webkitRelativePath.split('/').at(-2)}`; now.set(of, [...now.get(of) ?? [], f]); }
    for (const [of, files] of now) exports.set(of, files);
    if (maps.length) deps.onMaps([...exports.values()].flat(), true);
    for (const [k, f] of found) models.set(k, f);
    if (found.size && !all) void read(new Promise<Found>((ok) => { all = ok; })).catch((e) => console.error(e));
    if (field.dataset.more) return;
    if (all) { all(models); all = null; models = new Map(); }
    deps.onMapless(handed && !exports.size);
  };
  document.body.append(field);
  let give: ((look: Promise<Found>) => void) | null = null;
  /** asks for the folder with the game; true once its models can be read. lack: so many kinds of things are not among those that were kept */
  function askFolder(title = deps.atStart() ? t('Open your Steam folder') : t('Street view'), lack = 0, why = '') {
    return new Promise<boolean>((done) => {
      const d = document.createElement('dialog'), os = detectOS(), here = os !== null, start = deps.atStart(), lead = why ? why : lack ? t('Kinds of objects in this city that are not kept in this browser yet: {n}. Drop the folder once more to add them, or go on without them.', { n: lack }) : start ? t('The maps you exported from the game are in there, and so are the models for street view and satellite pictures.') : t('Street view, satellite pictures and the 3D map show your city with the models of your own game and Workshop items.');
      d.className = 'card vellum-notice'; d.setAttribute('aria-labelledby', 'svTitle');
      d.innerHTML = `<h2 id="svTitle">${esc(title)}</h2><p>${esc(lead)}</p>` + (here
        ? `<button type="button" class="sv-drop" data-v="pick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z"/></svg><b>${esc(os === 'mac' ? t('Drop your “Application Support” folder here') : t('Drop your Steam “steamapps” folder here'))}</b><span>${esc(os === 'mac' ? t('or click to choose Steam\'s “steamapps” folder') : t('or click to choose it'))}</span></button>
          <p class="sv-found" role="status" hidden></p>
          <p class="vn-hint">${esc(os === 'mac' ? t('To find it: in Finder press ⇧⌘G, enter ~/Library and drag “Application Support” from there. The game, your exported maps and your saves are all in it.') : t('To find it: in Steam, right-click Cities: Skylines, then Manage, then Browse local files, and go up three folders.'))}</p>
          ${os === 'windows' ? `<p class="vn-hint">${esc(t('For your saves and the assets that are not from the Workshop, also drop the “Cities_Skylines” folder in {path} (enter that in Explorer\'s address bar). Each map then finds its own save.', { path: '%LOCALAPPDATA%\\Colossal Order' }))}</p>` : ''}
          <p class="vn-hint">${esc(t('Only the game\'s own folders are read, and nothing is sent anywhere, even if your browser calls it an upload. What a city needs, 1 to 2 GB for a city full of Workshop items, is kept in this browser: you do this once.'))}</p>
          <input type="file" webkitdirectory hidden>`
        : `<p>${esc(t('For that, open this page on the computer that has the game.'))}</p>`)
        + `<div class="vn-actions"><button type="button" class="pill" data-v="x">${esc(t('Close'))}</button><button type="button" class="pill primary" data-v="guide" hidden>${esc(t('How to get your file'))}</button><button type="button" class="pill primary" data-v="go"${lack ? '' : ' hidden'}>${esc(t('Go on without them'))}</button></div>`;
      document.body.append(d);
      const say = d.querySelector<HTMLElement>('.sv-found'), pick = d.querySelector<HTMLInputElement>('input'), go = d.querySelector<HTMLButtonElement>('[data-v="go"]')!, guide = d.querySelector<HTMLButtonElement>('[data-v="guide"]')!;
      let ready = false, turn = 0;
      const tell = (s: string, busy = false) => { say!.hidden = false; say!.textContent = s; d.classList.toggle('sv-busy', busy); };
      give = here ? async (look) => {
        const mine = ++turn;
        ready = false; go.hidden = guide.hidden = true; tell(t('Reading your game files…'), true);
        try {
          const found = await look;
          if (mine !== turn || !d.open) return;
          const maps = apart(found, 'maps/'), saves = apart(found, 'saves/');
          if (saves.length) deps.onSaves(saves);
          if (saves.length && !maps.length && ![...found.keys()].some((k) => /^(game|workshop)\//.test(k))) { // the folder beside Steam's, with the saves and one's own assets
            if (found.size) void read(found).then((i) => { if (!i) return; if (deps.city()) deps.onModels(); void keep(); }, (e) => console.error(e));
            d.close();
            return;
          }
          const onlyOwn = !maps.length && found.size > 0 && [...found.keys()].every((k) => k.startsWith('addons/'));
          if (start && (maps.length || found.size) && !onlyOwn) {
            // with a part missing, street view and satellite ask for the folder themselves
            const all = ['game/', 'workshop/'].every((p) => [...found.keys()].some((k) => k.startsWith(p)));
            if (all) void read(found).then(() => { if (deps.city()) deps.onModels(); void keep(); }, (e) => console.error(e));
            if (maps.length) { d.close(); deps.onMaps(maps); } else if (saves.length) d.close(); else { tell(t('There are no exported maps in this folder. Drop the game\'s Saves folder to open your cities from their saves, or export a map with the CSLMapView mod.')); guide.hidden = false; }
            return;
          }
          const info = await read(found);
          if (mine !== turn || !d.open) return;
          if (!info) { tell(onlyOwn ? t('Your own assets are here, but not the game itself. Drop its folder too.') : found.size ? t('Your Workshop items are here, but not the game itself. Drop its folder too.') : t('Cities: Skylines isn\'t in this folder.')); return; }
          ready = true;
          if (info.packages) { d.close(); return; }
          tell(t('The game is here, but no Workshop items. Anything from the Workshop would be missing: drop the “workshop” folder too, or go on without them.')); go.hidden = false;
        } catch (e) { console.error(e); if (mine === turn) tell(t('The game files could not be read.')); }
      } : null;
      d.onclick = (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v === 'go' && !ready) void useKept(true, lack).then((ok) => { ready = ok; d.close(); });
        else if (v === 'pick') { pick!.click(); tell(t('Reading your game files…')); /* listing a big folder takes the browser a while */ } else if (v) { if (v !== 'go') ready = false; d.close(); if (v === 'guide') deps.onGuide(); } };
      pick?.addEventListener('cancel', () => { say!.hidden = true; });
      if (pick) pick.onchange = () => { const l = [...pick.files ?? []]; pick.value = ''; give?.(Promise.resolve(pickFrom(l))); };
      d.onclose = () => { turn++; give = null; d.remove(); if (ready) void keep(); done(ready); };
      d.showModal();
    });
  }
  /** something was dropped on the page: true when that was a folder */
  function dropped(dt: DataTransfer | null): boolean {
    const l = [...dt?.items ?? []].map((i) => i.webkitGetAsEntry?.()).filter((e) => !!e);
    if (!l.some((e) => e.isDirectory)) return false;
    if (!give && !document.querySelector('dialog[open]')) void askFolder().then((ok) => { if (ok) { close(); deps.onModels(); deps.toast(t('Your game\'s models are ready')); } });
    give?.(findIn(l));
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
      if (!s) { close(); explain(); return; }
      street = view = new mod.Street($('.sv-view'), s, { x, z, heading: map.getBearing() * Math.PI / 180, hour }, () => status(), () => follow());
      street.canvas.addEventListener('webglcontextlost', () => { if (!gone()) { close(); deps.toast(t('Street view could not be opened')); } }); // the models are only there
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
      $('.sv-miss summary').textContent = t('Models not found: {n}', { n: missing });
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
    enter, close, able, atHand, scene, explain, dropped, askFolder,
    /** another save: what was kept may not be enough for it, and what it needs is kept from the folder that is open */
    newSave() { void useKept(false); void keep(); },
    isOpen: () => !!root,
    /** the map was clicked: true when that chose where to stand */
    click(e: MapMouseEvent) { if (!picking) return false; void enter([e.lngLat.lng, e.lngLat.lat]); return true; },
    onMessage(m: { id: number; result: unknown }) { answers.get(m.id)?.(m.result); answers.delete(m.id); },
  };
}
