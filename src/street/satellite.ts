// The satellite map: the city from straight above, photographed on this computer with the player's own models (above.ts)
// square by square: what is on screen first, then what is around it. Every picture is kept in the browser, for each save and time of day.
import { addProtocol, type Map as GlMap, type RasterTileSource } from 'maplibre-gl';
import { HALF } from '../geo';
import { locale, t } from '../i18n';
import type { Above } from './above';
import type { Info } from './assets';
import type { CityScene } from './city';
import { modelInfo } from './models';

const EARTH = 40075016.68557849, SRC = 'satellite';
/** the widest and the closest squares that are photographed (2.4 km and 76 m); wider ones, up to WIDE, are put together from four smaller ones */
export const WIDE = 10, PHOTO = 14, CLOSE = 19;
/** counts up when the pictures come out differently, so that old ones are not kept */
const LOOK = 8; // the 512 pixel ones once more (`b`): their roads were under the ground
/** pictures of this many cities (or states of one) are kept */
const CITIES = 3;
export interface Tile { z: number; x: number; y: number }
/** models that stand on the pictures: these buildings (and the trees), wherever `covers` says so of a square */
export interface OnTop { readonly drawn: Set<number>; covers(x: number, z: number, size: number): boolean }
const id = ({ z, x, y }: Tile) => `${z}/${x}/${y}`;
const up = ({ z, x, y }: Tile, n = 1): Tile => ({ z: z - n, x: x >> n, y: y >> n });
const kids = ({ z, x, y }: Tile): Tile[] => [0, 1, 2, 3].map((i) => ({ z: z + 1, x: 2 * x + (i & 1), y: 2 * y + (i >> 1) }));
/** a tile's south-west corner and width, metres on the map */
export const square = ({ z, x, y }: Tile): [number, number, number] => { const size = EARTH / 2 ** z; return [x * size - EARTH / 2, EARTH / 2 - (y + 1) * size, size]; };
const onMap = (a: Tile) => { const [x, z, size] = square(a); return x < HALF && z < HALF && x + size > -HALF && z + size > -HALF; };
/** the widest photographs of the whole map, row by row from the north-west: what a shared link can carry (skycity.ts) */
export const WHOLE: Tile[] = Array.from({ length: 256 }, (_, i) => ({ z: PHOTO, x: 2 ** (PHOTO - 1) - 8 + i % 16, y: 2 ** (PHOTO - 1) - 8 + (i >> 4) })).filter(onMap);
/** `WHOLE` in one time of day, 512 pixels wide each */
export interface Pictures { hour: number; tiles: Blob[] }
export const within = (a: Tile, b: Tile) => a.z >= b.z && id(up(a, a.z - b.z)) === id(b);

/** What to do next so that every tile in `seen` (nearest first) has its picture: one to photograph or to put together. Null when there is nothing left */
export function next(seen: Tile[], has: (a: Tile) => boolean): Tile | null {
  const missing = (a: Tile): Tile | null => {
    if (has(a) || !onMap(a)) return null;
    if (a.z < PHOTO) for (const k of kids(a)) { const m = missing(k); if (m) return m; }
    return a;
  };
  for (const a of seen) { const m = missing(a); if (m) return m; }
  return null;
}

/** What may be looked at next from a screen showing `seen` (nearest the middle first): one square further on every side, the middle from closer up, and
 * all of it from further away. Nothing for wide views, where every square is made of many pictures */
export function around(seen: Tile[]): Tile[] {
  if (!seen.length || seen.some((a) => a.z < PHOTO)) return [];
  const out = new Map<string, Tile>(), add = (a: Tile) => { if (!out.has(id(a))) out.set(id(a), a); };
  for (const { z, x, y } of seen) for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) add({ z, x: x + i, y: y + j });
  const here = [...out.values()];
  for (const a of seen.slice(0, Math.ceil(seen.length / 3))) if (a.z < CLOSE) kids(a).forEach(add);
  for (const a of here) add(up(a));
  for (const a of seen) out.delete(id(a));
  return [...out.values()];
}

/** changes from save to save and shows in no picture */
const UNSEEN = new Set(['gameDate', 'segTraffic', 'citizenUnits', 'happiness', 'problems1', 'problems2']);
/** tells saves apart: a building more, a tree of another kind or a turned prop is another city */
export function mark(scene: CityScene | Info): string {
  let h = 0x811c9dc5;
  const text = new TextEncoder(), add = (bytes: Uint8Array) => { for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193); };
  const walk = (v: unknown): void => {
    if (ArrayBuffer.isView(v)) add(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    else if (v instanceof Map) for (const e of v) walk(e);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (!UNSEEN.has(k)) { add(text.encode(k)); walk(x); } }
    else add(text.encode(`${v};`));
  };
  walk(scene);
  return (h >>> 0).toString(36);
}

const clock = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(locale(), { hour: 'numeric' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSatellite(map: GlMap, deps: { able: () => Promise<boolean>; scene: () => Promise<CityScene | null>; /** the street view is open: the graphics card is its own */ busy: () => boolean; /** another time of day was chosen */ onHour: () => void; toast: (s: string) => void }) {
  let above: Above | null = null, on = false, working = false, hour = 11 /* bright, with shadows that are short but still slant; real satellites pass at about this time too */, turn = 0, cache: Cache | null = null;
  /** all of `WHOLE` is wanted, whether the satellite map is on or not */
  let all = false;
  /** the pictures that came with a shared city: nothing is photographed then */
  let given: Pictures | null = null;
  const px = devicePixelRatio > 1 ? 1024 : 512, own = new Map<string, Blob>();
  let have = new Set<string>(), packing = new Set<string>(), packed: Promise<unknown> = Promise.resolve();
  /** pictures shown before they are stored: half-finished ones, and those still being packed */
  const drafts = new Map<string, OffscreenCanvas>();
  /** which picture the map was given for a tile, and may still remember; none if it was something else than one of its own */
  const gave = new Map<string, string | null>();
  /** Where models stand on the pictures, those of the ground alone are wanted. They are kept beside the others, which are still right further away.
   * Wider squares are put together from smaller ones and always show everything */
  let ghosts: OnTop | null = null;
  const series = (a: Tile) => hour + (ghosts && a.z > PHOTO && ghosts.covers(...square(a)) ? `g${ghosts.drawn.size}` : '');
  const key = (a: Tile) => `${series(a)}/${id(a)}`, has = (a: Tile) => have.has(key(a));
  const bar = document.createElement('div');
  bar.id = 'satBar'; bar.hidden = true;
  bar.innerHTML = '<label><svg viewBox="0 0 24 24"><path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11 1h2v3h-2zm0 19h2v3h-2zM1 11h3v2H1zm19 0h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zm12.1 12.1 1.4-1.4 2.1 2.1-1.4 1.4zM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1z"/></svg><input type="range" min="0" max="23" step="1"><output></output></label><span role="status"></span>';
  document.body.append(bar);
  const slider = bar.querySelector('input')!, out = bar.querySelector('output')!, note = bar.querySelector('span')!;
  slider.oninput = () => { out.textContent = clock(+slider.value); };
  slider.onchange = () => { hour = +slider.value; above?.setHour(hour); reload(); void work(); deps.onHour(); };

  async function load(k: string): Promise<ImageBitmap | null> {
    const b = own.get(k) ?? await cache?.match('/satellite/' + k).then((r) => r?.blob()).catch(() => undefined);
    const p = b && await createImageBitmap(b).catch(() => null);
    if (!p) { have.delete(k); own.delete(k); void work(); } // gone from the storage: taken again
    return p ?? null;
  }
  async function keep(a: Tile, h: string, b: Blob) {
    const k = `${h}/${id(a)}`;
    try { if (!cache) throw 0; await cache.put('/satellite/' + k, new Response(b)); } catch { own.set(k, b); } // no room, or no storage: until the page closes
    have.add(k); drafts.delete(k);
  }
  /** draws what there is of a tile: its own picture, or those of its parts */
  async function paint(g: OffscreenCanvasRenderingContext2D, a: Tile, h: string, x: number, y: number, w: number, deeper: number): Promise<void> {
    if (have.has(`${h}/${id(a)}`)) { const b = await load(`${h}/${id(a)}`); if (b) { g.clearRect(x, y, w, w); g.drawImage(b, x, y, w, w); b.close(); return; } }
    const d = drafts.get(`${h}/${id(a)}`); if (d) { g.clearRect(x, y, w, w); g.drawImage(d, x, y, w, w); }
    if (deeper && a.z < CLOSE) await Promise.all(kids(a).map((k, i) => paint(g, k, h, x + (i & 1) * w / 2, y + (i >> 1) * w / 2, w / 2, deeper - 1)));
  }
  const sheet = (w: number) => { const g = new OffscreenCanvas(w, w).getContext('2d')!; g.imageSmoothingQuality = 'high'; return g; };

  // Every tile is answered at once with the best there is, so that the map never counts as still loading; the ones that
  // have their picture taken later are asked for again.
  addProtocol('cslsat', async ({ url }) => {
    const [z, x, y] = url.split('/').slice(-3).map(Number), a = { z, x, y }, h = series(a), k = `${h}/${id(a)}`;
    let whole = have.has(k) ? await load(k) : null;
    if (whole) { gave.set(id(a), k); return { data: whole }; }
    const g = sheet(px);
    for (const q of new Set([String(hour), h])) { // until the ground alone has its picture, one with everything on it will do
      for (let n = 1; a.z - n >= WIDE; n++) if (have.has(`${q}/${id(up(a, n))}`)) { const b = await load(`${q}/${id(up(a, n))}`); if (!b) continue; const s = b.width / 2 ** n; g.drawImage(b, (x & (2 ** n - 1)) * s, (y & (2 ** n - 1)) * s, s, s, 0, 0, px, px); b.close(); break; }
      await paint(g, a, q, 0, 0, px, Math.max(2, PHOTO - z));
    }
    whole = have.has(k) ? await load(k) : null; // taken in the meantime
    gave.set(id(a), whole ? k : null);
    return { data: whole ?? g.canvas.transferToImageBitmap() };
  });
  // The map keeps the tiles that go out of sight, and only those in sight can be asked for again: what comes back may have got its picture since, or
  // now has models on it, or none any more.
  let mending = 0;
  function mend() {
    if (mending || !on || !gave.size) return;
    mending = window.setTimeout(() => {
      mending = 0;
      const l = on && map.getSource(SRC) ? seen().filter((a) => gave.has(id(a)) && gave.get(id(a)) !== key(a) && has(a)) : [];
      if (l.length) map.refreshTiles(SRC, l);
    }, 200);
  }
  map.on('move', mend);
  map.on('sourcedata', (e) => { if (e.sourceId === SRC && e.tile) mend(); });
  const reload = () => { gave.clear(); (map.getSource(SRC) as RasterTileSource | undefined)?.setTiles([`cslsat://${hour}${ghosts ? 'g' : ''}/{z}/{x}/{y}`]); };

  function seen(): Tile[] {
    const c = map.getCenter(), cx = c.lng / 360 + 0.5, cy = 0.5 - Math.log(Math.tan(Math.PI / 4 + c.lat * Math.PI / 360)) / (2 * Math.PI);
    const far = ({ z, x, y }: Tile) => Math.hypot((x + 0.5) / 2 ** z - cx, (y + 0.5) / 2 ** z - cy);
    return map.coveringTiles({ tileSize: 512, minzoom: WIDE, maxzoom: CLOSE, roundZoom: true }).map((q) => q.canonical as Tile).filter(onMap).sort((a, b) => far(a) - far(b));
  }
  const count = () => { let n = 0; const seek = (a: Tile) => { if (has(a) || !onMap(a)) return; if (a.z < PHOTO) kids(a).forEach(seek); else n++; }; seen().forEach(seek); return n; };
  function say() { const n = on && above ? count() : 0; note.textContent = n ? t('Taking pictures, {n} to go', { n }) : ''; note.hidden = !n; }

  /** takes pictures until everything on screen has one, and then of what is around it */
  async function work() {
    if (working || !above) return;
    working = true;
    let failed = 0;
    try {
      while ((on || all) && above) {
        const mine = turn, then = hour, under = ghosts, still = () => (on || all) && turn === mine && hour === then && ghosts === under;
        let h = '';
        const done = async (k: Tile, b: Promise<Blob>) => {
          packing.add(`${h}/${id(k)}`);
          try { const got = await b; if (turn !== mine) return; await keep(k, h, got); } finally { packing.delete(`${h}/${id(k)}`); }
          say();
        };
        /** the map asks for these again */
        const again = (l: Tile[]) => { if (!still() || !map.getSource(SRC)) return; const near = seen().filter((v) => l.some((k) => id(k) === id(v) || !has(v) && (within(k, v) || within(v, k)))); if (near.length) map.refreshTiles(SRC, near); };
        const taken = (q: Tile) => has(q) || packing.has(key(q));
        try {
          const onScreen = () => on ? seen() : [], now = onScreen(), list = [...now, ...all ? WHOLE : [], ...around(now)], a = next(list, taken);
          say();
          if (!a && !packing.size) break;
          if (!a || a.z < PHOTO) { const p = packed; packed = Promise.resolve(); await p; }
          if (!a) continue;
          h = series(a);
          if (a.z < PHOTO) {
            const g = sheet(px); await Promise.all(kids(a).map((k, i) => paint(g, k, h, (i & 1) * px / 2, (i >> 1) * px / 2, px / 2, 0)));
            if (next([a], has) !== a) continue; // one of them is gone from the storage
            await done(a, g.canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })); again([a]);
          } else {
            // the one that is wanted and its three neighbours in the same wider square
            const four = up(a), part = (v: Tile) => within(four, v) || within(v, four), shown = (l: Tile[]) => l.some((v) => Math.max(v.z, PHOTO) === a.z && part(v)), rest = async () => {
              await new Promise(requestAnimationFrame);
              while (still() && (map.isMoving() || deps.busy())) await sleep(80);
              if (!still()) return false;
              const now = onScreen();
              return shown(now) || !next(now, taken) && [...all ? WHOLE : [], ...around(now)].some(part); // what is on screen goes first
            };
            const after = next(list, (q) => taken(q) || within(q, four)), [x, z] = after && after.z === a.z ? square(up(after)) : [];
            // a wider picture that is there already says more than a draft would
            let blank = shown(now); for (let n = 0; four.z - n >= WIDE; n++) if (has(up(four, n))) blank = false;
            const draft = (l: OffscreenCanvas[]) => { if (turn === mine) { kids(four).forEach((k, i) => { if (onMap(k) && !have.has(`${h}/${id(k)}`)) drafts.set(`${h}/${id(k)}`, l[i]); }); again(kids(four)); } };
            const l = await rest() && await above.photo(...square(four), 2 * px, rest, x === undefined ? undefined : [x, z!], blank ? draft : undefined, h === String(then) ? null : under!.drawn);
            if (!l) for (const k of kids(four)) drafts.delete(`${h}/${id(k)}`);
            if (!l || turn !== mine) continue;
            draft(l);
            const before = packed; packed = Promise.all(kids(four).map((k, i) => onMap(k) ? done(k, l[i].convertToBlob({ type: 'image/webp', quality: 0.9 })) : null)); packed.catch(() => {}); // told of when it is waited for
            await before;
          }
          failed = 0;
        } catch (e) { console.error(e); if (++failed > 2) { deps.toast(t('The satellite pictures could not be taken')); above?.close(); above = null; ready = null; /* all anew the next time it is chosen */ break; } await sleep(500); }
      }
    } finally { working = false; say(); }
  }
  map.on('moveend', () => { if (on) { say(); void work(); } });

  let asked = 0, ready: Promise<boolean> | null = null;
  async function prepare(): Promise<boolean> {
    const mine = turn, [s, info, mod] = await Promise.all([deps.scene(), modelInfo(), import('./above')]);
    if (!s || turn !== mine) return false;
    const made = new mod.Above(s, hour);
    await made.open();
    if (turn !== mine) { made.close(); return false; }
    above = made; const name = `satellite-${LOOK}${px < 1024 ? 'b' : ''}-${px}-${mark(s)}-${mark(info!)}`;
    try {
      for (const old of (await caches.keys()).filter((k) => k.startsWith('satellite-') && k !== name).slice(0, -(CITIES - 1))) await caches.delete(old);
      const c = await caches.open(name), kept = (await c.keys()).map((r) => new URL(r.url).pathname.slice('/satellite/'.length));
      if (turn === mine) { cache = c; have = new Set(kept); }
    } catch { /* storage blocked: kept until the page closes */ }
    if (turn === mine) reload();
    return turn === mine;
  }
  /** takes over the pictures of a shared city, as if they had been taken here */
  function unpack(p: Pictures) { turn++; cache = null; own.clear(); drafts.clear(); p.tiles.forEach((b, i) => own.set(`${p.hour}/${id(WHOLE[i])}`, b)); have = new Set(own.keys()); reload(); }
  function off() { asked++; on = false; bar.hidden = true; document.body.classList.remove('sat-on'); }
  return {
    get hour() { return hour; },
    /** gets everything ready; false when it can't be shown here (the reason was said), or something else was chosen in the meantime */
    async enter(): Promise<boolean> {
      const mine = ++asked;
      if (given) unpack(given);
      else if (!await deps.able() || mine !== asked) return false;
      const got = given ? Promise.resolve(true) : ready ??= prepare();
      let ok = false;
      try { ok = await got; } catch (e) { console.error(e); deps.toast(t('The satellite pictures could not be taken')); }
      if (!ok && ready === got) ready = null;
      if (!ok || mine !== asked) return false;
      on = true; slider.hidden = !!given; // there is only the one time of day
      slider.value = String(hour); slider.setAttribute('aria-label', t('Time of day')); out.textContent = clock(hour); bar.hidden = false; document.body.classList.add('sat-on');
      say(); void work();
      return true;
    },
    off,
    /** The whole city for a shared link. `go` hears how many are still to be taken, and says whether to go on. Null when it was stopped or can't be done */
    async whole(go: (left: number) => boolean): Promise<Pictures | null> {
      if (given) return given;
      if (!await deps.able()) return null;
      const got = ready ??= prepare(), ok = await got.catch((e) => { console.error(e); return false; });
      if (!ok) { if (ready === got) ready = null; return null; }
      const mine = turn, then = hour;
      try {
        all = true;
        for (let left: number; (left = WHOLE.filter((a) => !has(a)).length);) { if (!above || turn !== mine || hour !== then || !go(left)) return null; void work(); await sleep(150); }
        const tiles = await Promise.all(WHOLE.map(async (a) => {
          const b = await load(`${then}/${id(a)}`); if (!b) throw new Error('a picture is gone');
          const g = sheet(512); g.drawImage(b, 0, 0, 512, 512); b.close();
          const p = await g.canvas.convertToBlob({ type: 'image/webp', quality: 0.9 }); if (p.type !== 'image/webp') throw new Error('this browser writes no WebP'); // and a PNG is ten times as large
          return p;
        }));
        return { hour: then, tiles };
      } catch (e) { console.error(e); return null; } finally { all = false; }
    },
    /** the pictures a shared city came with; null with any other city */
    give(p: Pictures | null) { if (p) hour = p.hour; else if (given) hour = 11; given = p; },
    /** models stand on the pictures from now on, or none do */
    stand(l: OnTop | null) { if (l === ghosts) return; ghosts = l; reload(); if (on) { say(); void work(); } },
    /** another city or save: nothing of this one is of use */
    reset() { off(); turn++; ready = null; above?.close(); above = null; cache = null; have = new Set(); own.clear(); drafts.clear(); gave.clear(); },
  };
}

/** The map draws its own layers under the pictures, for places that have none yet; what other parts of the app add there (traffic, areas) has to come on top. Back where it was once the pictures are gone */
export function liftOverlays(map: GlMap, base: Set<string>, shown: boolean, was: Map<string, string | undefined>) {
  const order = map.getLayersOrder(), at = order.indexOf(SRC), over = order[at + 1];
  if (shown) order.slice(0, at).forEach((l, i) => { if (!base.has(l)) { was.set(l, order.slice(i + 1).find((x) => base.has(x))); map.moveLayer(l, over); } });
  else { for (const [l, before] of was) if (map.getLayer(l)) map.moveLayer(l, before && map.getLayer(before) ? before : undefined); was.clear(); }
}
