// Shared cities: /c/<id> is the page a link opens, /city/* what it and the share dialog ask. Rules and lists are in city-core.ts.
//   GET  /c/<id>             the map's page, with the city's name and picture for link previews
//   GET  /city/of/<id>       { name, by, rev, size, … }
//   GET  /city/file/<rev>, /city/picture/<rev>, /city/photo/<rev>
//   GET  /gallery[?q=…|?by=…]  the same page, with the gallery alone, or a mayor's cities
//   GET  /city/gallery[/<n>][?q=<words>|?by=<nickname>]  { cities, more }: a page of the gallery, `more` is the next one's <n>; with `by` also { mayor }
//   GET  /world              the page of the world map (src/world.ts)
//   GET  /city/world         what it shows: where each city stands, its name, the main roads; /city/tile/<version>-<z>-<x>-<y>: a piece of its picture
//   GET  /city/mine          the signed-in person's cities (for whoever runs the site also the reports, and what waits for the gallery)
//   GET  /city/liked[/<n>]   { cities, more }: those the signed-in person likes
//   POST /city/save          a form: name, file, picture, gallery, buildings, population, and id to replace a city's file
//   POST /city/news          { news }: what others did with the signed-in person's cities and comments; seen from then on
//   GET  /city/talk/<id>[/<n>]  likes and comments (talk-core.ts); `more` is the next page's <n>
//   POST /city/rename, /city/list, /city/comments   { id, … }
//   POST /city/helper        { name, on }: whoever runs the site gives a mayor the badge of those who helped to build it
//   POST /city/say           { id, text, places, note, to }: `to` is the comment it answers
//   POST /city/poll          { id, question, options: [{ text, x, z }] }: one for a city, only from its owner; /city/unpoll { id } takes it away
//   POST /city/vote          { id, poll, option }: `poll` is the one that was seen, `option` counts from 0. Both answer { poll }
//   POST /city/snap          a form: id, photo (a JPEG): a screenshot for one's own city, looked at before it is kept (look.ts). Answers { photo }
//   POST /city/caption       { photo, text, place: { name, x, z } | null, cover }
//   POST /city/like, /city/delete, /city/settle, /city/block, /city/report   { id, … } for a city, { comment, … } for a comment, but for a like { photo, … } for a photo
import { networkOf, signedClient } from './room-core';
import { TOKEN_RE, cookie, hash } from './account-core';
import { SESSION, allowed, emptyShelf, fail, json, shelf, type AccountEnv } from './account';
import { CITY, cityName, type About, type City, type Find } from './city-core';
import { look } from './look';
import { jpegSize, PHOTO } from './photo-core';
import type { Place } from './talk-core';

export interface CityEnv extends AccountEnv { ASSETS: Fetcher }

const store = (env: AccountEnv) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));
/** the internet address for the daily limits: only the Worker has the key, so what is stored can't be turned back into one */
const client = (req: Request, env: AccountEnv) => signedClient(req.headers.get('CF-Connecting-IP') ?? 'unknown', env.RELAY_SECRET ?? 'none');
/** for reports, where a few addresses are enough to hide something: an IPv6 network of 65,536 /64s, which one customer can have, counts as one */
const reporter = (req: Request, env: AccountEnv) => { const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown'; return signedClient(networkOf(ip) ?? ip, env.RELAY_SECRET ?? 'none'); };
/** sharing works only with accounts and a place for the files */
const open = (env: AccountEnv): env is AccountEnv & { CITIES: R2Bucket } => !!env.GOOGLE_CLIENT_ID && !!env.CITIES;

/** what the gallery is narrowed to; null: too long to be anything */
const findOf = (url: URL): Find | null => {
  const q = url.searchParams.get('q')?.trim() ?? '', by = url.searchParams.get('by')?.trim() ?? '';
  return q.length > CITY.find || by.length > CITY.find ? null : by ? { by } : q ? { q } : {};
};
const METHOD = new Map([['of', 'GET'], ['file', 'GET'], ['picture', 'GET'], ['photo', 'GET'], ['snap', 'POST'], ['caption', 'POST'], ['gallery', 'GET'], ['world', 'GET'], ['tile', 'GET'], ['mine', 'GET'], ['liked', 'GET'], ['news', 'POST'], ['talk', 'GET'], ['like', 'POST'], ['say', 'POST'], ['comments', 'POST'], ['poll', 'POST'], ['unpoll', 'POST'], ['vote', 'POST'], ['save', 'POST'], ['list', 'POST'], ['rename', 'POST'], ['delete', 'POST'], ['settle', 'POST'], ['block', 'POST'], ['report', 'POST'], ['helper', 'POST']]);

export async function city(req: Request, env: CityEnv, url: URL): Promise<Response> {
  try { return await answer(req, env, url); } catch (e) { console.error('city', e); return fail(503, 'busy'); }
}
async function answer(req: Request, env: CityEnv, url: URL): Promise<Response> {
  const [what, arg, page, more] = url.pathname.slice('/city/'.length).split('/'), post = req.method === 'POST';
  const expected = METHOD.get(what);
  if (!expected || more !== undefined || (page !== undefined && what !== 'talk')) return fail(404, 'not-found');
  if (req.method !== expected) return fail(405, 'method');
  if (!open(env)) return fail(503, 'off');
  if (post && req.headers.get('Origin') !== url.origin) return fail(403, 'origin');

  // the world map, made by tools/world: a piece of it never changes, and one that is only sea isn't there
  if (what === 'tile' || what === 'world') return world(req, env, url, what === 'tile' ? arg ?? '' : null, arg);
  if (!(await allowed(req, env, post ? 'city:' : what === 'file' || what === 'picture' || what === 'photo' || what === 'talk' ? `${what}:` : 'view:'))) return fail(429, 'slow-down');
  if (what === 'file' || what === 'picture' || what === 'photo') {
    // browsers get these only for the map's own page, so that this is no place to host files or pictures for other sites.
    // Whoever makes the preview of a link asks without this header.
    const from = req.headers.get('Sec-Fetch-Site');
    if (from && from !== 'same-origin') return fail(403, 'origin');
    const o = CITY.rev.test(arg ?? '') ? await env.CITIES.get(`${what}/${arg}`) : null;
    if (!o) return fail(404, 'not-found');
    // a stranger's bytes: never a page of this address, whatever is in them
    return new Response(o.body, { headers: {
      'Content-Type': what === 'file' ? 'application/octet-stream' : 'image/jpeg', 'Content-Length': String(o.size), 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=3600', ...(what === 'file' && { 'Content-Disposition': 'attachment; filename="city.skycity"' }),
    } });
  }
  if (what === 'of') {
    const c = CITY.id.test(arg ?? '') ? await store(env).city(arg) : null;
    return c ? json(c) : fail(404, 'not-found');
  }
  if (what === 'gallery') {
    const find = findOf(url);
    if (!find || (arg !== undefined && !/^\d{1,15}$/.test(arg))) return fail(404, 'not-found');
    const first = arg === undefined && !find.q && !find.by ? shelf() : undefined, at = `${url.origin}/city/gallery`, kept = await first?.match(at);
    const text = kept ? await kept.text() : JSON.stringify(await store(env).gallery(arg === undefined ? null : +arg, find)), headers = { 'Content-Type': 'application/json' };
    if (first && !kept) await first.put(at, new Response(text, { headers: { ...headers, 'Cache-Control': 'public, max-age=60' } }));
    // never from the browser's own cache: whoever changes something and reloads would see it as it was
    return new Response(text, { headers: { ...headers, 'Cache-Control': 'private, no-store' } });
  }
  const token = cookie(req.headers.get('Cookie'), SESSION), key = TOKEN_RE.test(token) ? await hash('session', token) : '';
  if (what === 'talk') {
    if (page !== undefined && !/^\d{1,15}$/.test(page)) return fail(404, 'not-found');
    const r = CITY.id.test(arg ?? '') ? await store(env).talk(key, arg, page === undefined ? null : +page) : null;
    return r ? json(r) : fail(404, 'not-found');
  }
  if (what === 'report') {
    const b = await body(req), about = aim(b), reason = typeof b?.reason === 'string' ? b.reason.trim().slice(0, CITY.reason) : '';
    if (about === null || !reason) return fail(400, 'invalid');
    return said(await store(env).report(about, reason, await reporter(req, env)));
  }

  if (!key) return fail(401, 'signed-out');
  if (what === 'mine') { const m = await store(env).mine(key); return m ? json(m) : fail(401, 'signed-out'); }
  if (what === 'liked') {
    if (arg !== undefined && !/^\d{1,6}$/.test(arg)) return fail(404, 'not-found');
    const l = await store(env).liked(key, +(arg ?? 0)); return l ? json(l) : fail(401, 'signed-out');
  }
  if (what === 'news') { const news = await store(env).news(key); return news ? json({ news }) : fail(401, 'signed-out'); }
  if (what === 'save') return save(req, env, key);
  if (what === 'snap') return snap(req, env, key);
  const b = await body(req), about = aim(b), name = cityName(b?.name), s = store(env), on = b?.on === true;
  if (what === 'helper') {
    const r = typeof b?.name === 'string' && typeof b.on === 'boolean' ? await s.helper(key, b.name, on) : 'invalid';
    if (r === 'ok') await emptyShelf(req);
    return said(r);
  }
  if (typeof about === 'object' && about) {
    const { photo } = about, r = what === 'caption' ? await s.editPhoto(key, photo, { text: b!.text, place: b!.place, cover: b!.cover }) : what === 'delete' ? await s.removePhoto(key, photo) : what === 'block' ? await s.block(key, about) : what === 'settle' ? await s.settle(key, about) : 'invalid';
    if (r === 'ok') await emptyShelf(req); // it may be the city's picture in the gallery
    return said(r);
  }
  if (typeof about === 'number') {
    if (what === 'like' && typeof b?.on === 'boolean') return said(await s.like(key, about, on));
    if (what !== 'delete' && what !== 'block' && what !== 'settle') return fail(400, 'invalid');
    const r = await (what === 'delete' ? s.unsay(key, about) : what === 'block' ? s.block(key, about) : s.settle(key, about));
    if (r === 'ok' && what === 'block') await emptyShelf(req); // their cities go too
    return said(r);
  }
  if (about === null || (what === 'rename' && !name) || ((what === 'list' || what === 'like' || what === 'comments') && typeof b?.on !== 'boolean') || (what === 'say' && (typeof b?.text !== 'string' || (b.to !== undefined && !Number.isSafeInteger(b.to))))) return fail(400, 'invalid');
  const id = about;
  if (what === 'say') return said(await s.say(key, id, b!.text as string, b!.places as Place[] | undefined, b!.note === true, await client(req, env), (b!.to as number | undefined) ?? null));
  if (what === 'like') return said(await s.like(key, id, on));
  if (what === 'poll' || what === 'vote') {
    if (what === 'vote' && !(Number.isSafeInteger(b!.poll) && Number.isSafeInteger(b!.option))) return fail(400, 'invalid');
    const r = await (what === 'poll' ? s.ask(key, id, b!.question, b!.options, await client(req, env)) : s.vote(key, id, b!.poll as number, b!.option as number));
    if (typeof r === 'string') return said(r);
    if (what === 'poll') await emptyShelf(req);
    return json({ poll: r });
  }
  const r = await (what === 'rename' ? s.renameCity(key, id, name!) : what === 'list' ? s.list(key, id, on) : what === 'comments' ? s.setTalk(key, id, on) : what === 'unpoll' ? s.unask(key, id) : what === 'delete' ? s.removeCity(key, id) : what === 'block' ? s.block(key, id) : s.settle(key, id));
  if (r === 'ok') await emptyShelf(req);
  return said(r);
}
const said = (r: string) => (r === 'ok' ? json({}) : fail({ 'signed-out': 401, 'no-name': 409, off: 409, full: 409, blocked: 403, today: 429, busy: 429, reports: 429, invalid: 400 }[r] ?? 404, r));
/** what a request is about: a photo or a comment by its number, or a city by its id */
const aim = (b: Ask | null): About | null => (b?.photo !== undefined ? (Number.isSafeInteger(b.photo) && (b.photo as number) > 0 ? { photo: b.photo as number } : null) : Number.isSafeInteger(b?.comment) && (b!.comment as number) > 0 ? (b!.comment as number) : b?.comment === undefined && CITY.id.test(String(b?.id)) ? String(b!.id) : null);

interface Ask { photo?: unknown; place?: unknown; cover?: unknown; id?: unknown; name?: unknown; reason?: unknown; on?: unknown; text?: unknown; places?: unknown; note?: unknown; to?: unknown; comment?: unknown; question?: unknown; options?: unknown; poll?: unknown; option?: unknown }
const body = async (req: Request) => (Number(req.headers.get('Content-Length') ?? Infinity) > 8192 ? null : ((await req.json().catch(() => null)) as Ask | null));

async function snap(req: Request, env: AccountEnv & { CITIES: R2Bucket }, key: string): Promise<Response> {
  if (!env.OPENROUTER_KEY) return fail(503, 'off');
  if (Number(req.headers.get('Content-Length') ?? Infinity) > PHOTO.bytes + 8192) return fail(413, 'too-large');
  if (!(await store(env).who(key))) return fail(401, 'signed-out');
  const form = await req.formData().catch(() => null), file = form?.get('photo'), id = String(form?.get('id'));
  if (!(file instanceof Blob) || !CITY.id.test(id)) return fail(400, 'invalid');
  if (file.size > PHOTO.bytes) return fail(413, 'too-large');
  const bytes = new Uint8Array(await file.arrayBuffer()), size = jpegSize(bytes);
  if (!size || Math.min(size.w, size.h) < PHOTO.min || Math.max(size.w, size.h) > PHOTO.max) return fail(400, 'invalid');
  const s = await store(env).startPhoto(key, id, await client(req, env));
  if (!s.ok) return said(s.error);
  // nothing is kept, and nobody sees it, before this says so
  const seen = await look(bytes, env);
  if (seen !== 'ok') return fail(seen === 'unchecked' ? 503 : 422, seen);
  await env.CITIES.put(`photo/${s.rev}`, file);
  const photo = await store(env).finishPhoto(key, id, s.rev, file.size, size.w, size.h);
  return photo === null ? fail(409, 'gone') : json({ photo: { id: photo, rev: s.rev, ...size, text: '', place: null, cover: false } });
}

async function save(req: Request, env: AccountEnv & { CITIES: R2Bucket }, key: string): Promise<Response> {
  if (Number(req.headers.get('Content-Length') ?? Infinity) > CITY.file + CITY.picture + 8192) return fail(413, 'too-large');
  if (!(await store(env).who(key))) return fail(401, 'signed-out'); // before reading megabytes for nobody
  const form = await req.formData().catch(() => null), file = form?.get('file'), picture = form?.get('picture'), name = cityName(form?.get('name')), id = form?.get('id') ?? null;
  if (!(file instanceof Blob) || !name || (picture !== null && !(picture instanceof Blob)) || (id !== null && !CITY.id.test(String(id)))) return fail(400, 'invalid');
  if (file.size > CITY.file || (picture?.size ?? 0) > CITY.picture) return fail(413, 'too-large');
  const head = async (b: Blob, n: number) => String.fromCharCode(...new Uint8Array(await b.slice(0, n).arrayBuffer()));
  if ((await head(file, 7)) !== 'SKYCITY' || (picture && (await head(picture, 3)) !== '\xff\xd8\xff')) return fail(400, 'invalid');
  // a page from before every new city was in the gallery still promises that only people with the link see it
  if (id === null && form!.get('gallery') !== '1') return fail(409, 'reload');
  const s = await store(env).startCity(key, id as string | null, await client(req, env));
  if (!s.ok) return fail({ 'signed-out': 401, 'not-found': 404, 'no-name': 409, full: 409, today: 429, busy: 429, blocked: 403 }[s.error], s.error);
  await Promise.all([env.CITIES.put(`file/${s.rev}`, file), picture && env.CITIES.put(`picture/${s.rev}`, picture)]);
  const figure = (k: string) => { const v = form!.get(k); return typeof v === 'string' && /^\d{1,8}$/.test(v) ? +v : null; };
  const about = { listed: true, buildings: figure('buildings'), population: figure('population') };
  if (!(await store(env).finishCity(key, s.id, s.rev, id === null, name, file.size, !!picture, about))) return fail(409, 'gone');
  await emptyShelf(req);
  return json({ id: s.id });
}

// ------------------------------------------------------------------ the world map

async function world(req: Request, env: AccountEnv & { CITIES: R2Bucket }, url: URL, tile: string | null, arg?: string): Promise<Response> {
  const [, v, at] = /^(\d{13})-(\d-\d{1,3}-\d{1,3})$/.exec(tile ?? '') ?? [];
  if (tile === null ? arg !== undefined : !v) return fail(404, 'not-found');
  const key = `${url.origin}${url.pathname}`, kept = await shelf()?.match(key);
  const send = (body: BodyInit) => new Response(body, { headers: tile === null ? { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } : { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
  if (kept) return send(kept.body!);
  if (!(await allowed(req, env, tile === null ? 'view:' : 'tile:'))) return fail(429, 'slow-down');
  const o = await env.CITIES.get(tile === null ? 'world/now' : `world/${v}/${at}.jpg`);
  if (!o) return fail(404, 'not-found');
  if (tile !== null) { const bytes = await new Response(o.body).arrayBuffer(); await shelf()?.put(key, send(bytes)); return send(bytes); }
  // names, pictures and figures as they are now; a city that has left the gallery is no longer named, and its roads are gone
  const w = (await new Response(o.body).json()) as { cities: { id: string }[]; lines: { city?: string }[] }, there = new Map((await store(env).named(w.cities.map((c) => c.id))).map((c) => [c.id, c]));
  const text = JSON.stringify({ ...w, cities: w.cities.flatMap((c) => { const now = there.get(c.id); return now ? [{ ...c, name: now.name, by: now.by, rev: now.rev, picture: now.picture, cover: now.cover, population: now.population }] : []; }), lines: w.lines.filter((l) => !l.city || there.has(l.city)) });
  await shelf()?.put(key, new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' } }));
  return send(text);
}
/** strangers' names stand on it, so it has the rules of their cities' pages */
export async function worldPage(req: Request, env: CityEnv): Promise<Response> {
  const page = await env.ASSETS.fetch(req); return open(env) && READ.has(req.method) && page.ok ? guarded(await page.text(), 200) : page;
}

// ------------------------------------------------------------------ the page of a link

const attr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The page shows what a stranger uploaded. Names are escaped where they are drawn; should one slip through, this keeps it from
 *  running: only the site's own scripts do. Cloudflare's visitor count is the one from elsewhere. */
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob: https://cloudflareinsights.com; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const setMeta = (html: string, name: string, value: string) => html.replace(new RegExp(`(<meta (?:name|property)="${name}" content=")[^"]*`), (_, a: string) => a + attr(value));
/** index.html with another title, text and address, where link previews look for them */
function pageAbout(html: string, title: string, about: string, at: string): string {
  html = html.replace(/<title>[^<]*/, () => `<title>${attr(title)}`);
  for (const p of ['og:title', 'twitter:title']) html = setMeta(html, p, title);
  for (const p of ['description', 'og:description', 'twitter:description']) html = setMeta(html, p, about);
  return setMeta(html, 'og:url', at);
}
/** the picture in a link's preview: the photo that stands for the city, or its map */
function withPicture(html: string, origin: string, c: City): string {
  if (!c.cover && !c.picture) return html;
  if (c.cover) html = html.replace(/<meta property="og:image:(width|height)"[^>]*>\s*/g, ''); // a screenshot has another shape
  for (const p of ['og:image', 'twitter:image']) html = setMeta(html, p, `${origin}/city/${c.cover ? `photo/${c.cover}` : `picture/${c.rev}`}`);
  return html;
}
/** the page of a city, with its picture */
export function cityPage(html: string, origin: string, c: City | null): string {
  html = html.replace(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex">'); // whoever has the link; search engines don't
  if (!c) return html;
  html = setMeta(pageAbout(html, `${c.name} · Skyline Map`, `A Cities: Skylines city by ${c.by}, on an interactive map.`, `${origin}/c/${c.id}`), 'og:image:alt', c.name);
  return withPicture(html, origin, c);
}

const READ = new Set(['GET', 'HEAD']); // link checkers ask with HEAD
/** The link's address is for whoever was given it: other pages, the site's own included, are told only the site it came from. */
export async function cityLink(req: Request, env: CityEnv, url: URL): Promise<Response> {
  if (!open(env) || !READ.has(req.method)) return env.ASSETS.fetch(req); // the usual "not found" page
  const id = url.pathname.slice('/c/'.length);
  let c: City | null = null, status = 404;
  if (CITY.id.test(id)) {
    // the page asks again itself: a slow database costs the preview, not the map
    try { if (await allowed(req, env, 'view:')) { c = await store(env).city(id); status = c ? 200 : 404; } else status = 200; } catch (e) { console.error('city page', e); status = 200; }
  }
  return guarded(cityPage(await index(env, url), url.origin, c), status);
}

const index = async (env: CityEnv, url: URL) => (await env.ASSETS.fetch(new Request(new URL('/', url)))).text();
const guarded = (html: string, status: number) => new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin', 'Content-Security-Policy': CSP } });

/** The gallery on a page of its own. From here cities open in place, so it comes with the same rules as they do. */
export async function galleryPage(req: Request, env: CityEnv, url: URL): Promise<Response> {
  if (!open(env) || !READ.has(req.method)) return env.ASSETS.fetch(req);
  const at = `${url.origin}/gallery`, by = findOf(url)?.by;
  if (by) {
    // a mayor's cities: named in the preview of the link, and left out of search engines, as the cities are
    let g: Awaited<ReturnType<ReturnType<typeof store>['gallery']>> | null = null;
    try { if (await allowed(req, env, 'view:')) g = await store(env).gallery(null, { by }); } catch (e) { console.error('mayor page', e); }
    let html = (await index(env, url)).replace(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex">');
    if (g?.mayor) {
      html = pageAbout(html, `${g.mayor.name} · Skyline Map`, `Cities: Skylines cities by ${g.mayor.name}, on interactive maps in your browser.`, `${at}?by=${encodeURIComponent(g.mayor.name)}`);
      const c = g.cities.find((x) => x.cover || x.picture);
      if (c) html = withPicture(setMeta(html, 'og:image:alt', c.name), url.origin, c);
    }
    return guarded(html, 200);
  }
  return guarded(pageAbout(await index(env, url), 'Gallery of Cities: Skylines cities · Skyline Map', 'Cities: Skylines cities by their mayors, on interactive maps in your browser.', at).replace(/(<link rel="canonical" href=")[^"]*/, (_, a: string) => a + at), 200);
}
