// Accounts at /account/*: sign in with Google, a nickname, sign out, delete. What is checked and kept is in account-core.ts.
//   GET  /account/login    to Google, with a short-lived cookie that ties the answer to this browser
//   POST /account/return   Google's answer, posted by the browser; starts a session
//   POST /account/app      the desktop app comes for its session, with the code that the browser brought it
//   GET  /account/me       { signedIn, name }, name null until there is one and the terms are agreed to (`was`: the one from before), for whoever runs the site also `todo`
//   POST /account/name, /account/logout, /account/delete   only from our own pages
// Mail about new comments and likes (mail.ts), off until its owner asks for it:
//   GET  /account/login?mail=<language>   Google is asked for the address too; signed in already, and nothing else changes
//   POST /account/mail     off again, the address is deleted
//   GET, POST /account/stop?t=<secret>    the link in every mail: a page with a button, and what the button does
// Notifications from the browser (push.ts), off until switched on in that browser:
//   POST /account/push     { endpoint, lang } on, {} off
//   GET  /account/note     what to show when one arrives (public/sw.js)
import { DurableObject } from 'cloudflare:workers';
import { isLang, type Lang } from '../src/lang';
import { alarmed, type AlertEnv } from './alert';
import { MAIL, stopPage, type Due, type Mailer } from './mail';
import { PUSH, endpoint, keyOf, note, ring, type Note } from './push';
import { clientOf, networkOf } from './room-core';
import { AccountStore, GOOGLE, PICK_MS, SESSION_MS, TOKEN_RE, cookie, hash, random, signInUrl, verifyIdToken, type Jwk, type NameResult } from './account-core';
import { CITY, CityStore, type About, type Figures, type City, type Report, type StartResult, type Find } from './city-core';
import type { Photo, PhotoReport } from './photo-core';
import type { LookEnv } from './look';
import type { CommentReport, Place, Poll, SayResult, Talk, News } from './talk-core';

export interface AccountEnv extends LookEnv, AlertEnv {
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  /** the public client id of the Google project; without it accounts are switched off and every request here is refused */
  GOOGLE_CLIENT_ID?: string;
  /** the files of shared cities; without it nothing can be shared (city.ts) */
  CITIES?: R2Bucket;
  /** the account id of whoever runs the site: sees reports and may take cities down */
  ADMIN?: string;
  /** the relay's secret; internet addresses are scrambled with it too (city.ts) */
  RELAY_SECRET?: string;
  /** the key for notifications from the browser (docs/accounts.md); without it nobody is offered any */
  VAPID_KEY?: string;
  /** sends mail; without it nobody is offered any */
  EMAIL?: Mailer;
  ACCOUNT_LIMIT?: RateLimit;
  /** set to anything: nobody can upload, write, like or vote; looking, reporting and deleting go on */
  WRITES_OFF?: string;
  /** the same for a whole IPv6 network of 65,536 such addresses, which one customer can have */
  NETWORK_LIMIT?: RateLimit;
  /** test-only: a stand-in for Google (tools/account-check.ts); unset in production */
  GOOGLE_AUTH?: string; GOOGLE_KEYS?: string;
}

// ponytail: one object holds every account (about a thousand requests a second); split by session hash if that is ever near
export class Accounts extends DurableObject<AccountEnv> {
  private store = new AccountStore((q, ...v) => this.ctx.storage.sql.exec(q, ...v).toArray());
  signIn(google: string, session: string, lasts?: number) { this.store.signIn(google, session, Date.now(), lasts); }
  pick(code: string, session: string) { return this.store.pick(code, session, Date.now()); }
  who(session: string) { return this.store.who(session, Date.now()); }
  rename(session: string, name: unknown, agrees: boolean): NameResult { return this.store.rename(session, name, Date.now(), agrees); }
  signOut(session: string) { this.store.signOut(session); }
  mail(session: string, address: string, lang: Lang) { return this.store.mail(session, address, lang, Date.now()); }
  noMail(session: string) { const me = this.who(session); if (me) this.store.unmail('id', me.id); }
  stopMail(secret: string) { return this.store.unmail('stop', secret); }
  // the daily run (sendMails)
  // ponytail: looks at everybody who wants mail; with tens of thousands of them, note who has something new when it happens
  next(last: Due | null): Due | null {
    const now = Date.now();
    for (const { id, since, ...to } of this.store.waiting(now, MAIL.gap, last)) {
      const what = this.cities.talk.since(id, since);
      if (what) return this.store.claim(id, now, MAIL.perDay) ? { account: id, ...to, ...what, claimed: now } : null;
    }
    return null;
  }
  back(d: Due, failed: boolean) { this.store.unclaim(d.account, d.claimed, d.before, failed); }
  unmail(account: string) { this.store.unmail('id', account); }
  // notifications from the browser (push.ts)
  private key = keyOf(this.env.VAPID_KEY);
  push(session: string, endpoint: string | null, lang: Lang) { if (this.key) this.store.push(session, endpoint, lang, Date.now()); }
  note(session: string): Note | null { const me = this.who(session); return me && note(this.cities.talk.news(me.id).filter((x) => x.fresh), this.store.pushLang(session) ?? 'en'); }
  /** claimed before, so that nobody is rung twice for the same; whoever can't be reached gets their turn again. `before`: when they were last told */
  private async ring(who: { id: string; before: number }[], what: 'told' | 'daily', now: number): Promise<number> {
    const to = who.map((x) => ({ ...x, bells: this.store.bells(x.id, now) })), { reached, gone } = await ring(to.flatMap((x) => x.bells), this.key!);
    for (const e of gone) this.store.mute(e);
    const missed = to.filter((x) => !x.bells.some((e) => reached.includes(e)));
    for (const x of missed) this.store.untell(what, x.id, now, x.before);
    return who.length - missed.length;
  }
  /** the daily run: whoever has something new they weren't told of */
  async ringAll(): Promise<number> {
    if (!this.key) return 0;
    const now = Date.now(), { talk } = this.cities;
    const who = this.store.listeners(now).filter(({ id, said, rest }) => { const x = talk.since(id, rest); return !!x && (!!(x.likes || x.votes || x.updates) || (talk.since(id, said)?.comments ?? '0') !== '0'); });
    for (const { id } of who) this.store.toldAll(id, now);
    return this.ring(who.map(({ id, daily }) => ({ id, before: daily })), 'daily', now);
  }
  /** the account goes, and its cities with it */
  async remove(session: string) {
    const me = this.who(session);
    if (!me) return false;
    this.cities.removeAll(me.id, Date.now());
    this.store.remove(session, Date.now());
    await this.sweepSoon();
    return true;
  }

  // shared cities (city.ts)
  private cities = new CityStore((q, ...v) => this.ctx.storage.sql.exec(q, ...v).toArray());
  constructor(ctx: DurableObjectState, env: AccountEnv) { super(ctx, env); if (!this.key) this.store.muteAll(); }
  city(id: string): City | null { return this.cities.get(id); }
  /** who is signed in, where their mail goes (null: they want none), whether this browser gets notifications (`on`: in which language) or any of theirs does (`any`), and how many notifications are new; for whoever runs the site also how much waits for them */
  me(session: string): { name: string | null; was?: string; news: number; todo?: number; mail?: string | null; push?: { key: string; on: Lang | null; any: boolean } } | null {
    const me = this.who(session), was = me && !me.name && this.store.was(me.id);
    return me && { name: me.name, ...(was && { was }), news: this.cities.talk.news(me.id).filter((x) => x.fresh).length, ...(this.env.EMAIL && { mail: this.store.mailOf(me.id) }), ...(this.key && { push: { key: this.key.pub, on: this.store.pushLang(session), any: !!this.store.bells(me.id, Date.now()).length } }), ...(me.id === this.env.ADMIN && { todo: this.cities.reported() + this.cities.talk.reported() + this.cities.photos.reported() }) };
  }
  /** `adds`: photos can be added; `links`: how many cities may be for people with the link only */
  mine(session: string): { cities: City[]; adds: boolean; links: number; reports?: Report[]; reported?: number; comments?: CommentReport[]; reportedComments?: number; photos?: PhotoReport[]; reportedPhotos?: number } | null {
    const me = this.who(session);
    return me && { cities: this.cities.of(me.id), adds: !!this.env.OPENROUTER_KEY, links: CITY.perAccountLinks, ...(me.id === this.env.ADMIN && { reports: this.cities.reports(), reported: this.cities.reported(), comments: this.cities.talk.reports(), reportedComments: this.cities.talk.reported(), photos: this.cities.photos.reports(), reportedPhotos: this.cities.photos.reported() }) };
  }

  // likes and comments (talk-core.ts)
  /** `me` null: nobody is signed in; `host`: may delete every comment here; `adds`: may add photos */
  talk(session: string, id: string, before: number | null): (Talk & { me: { name: string | null } | null; host: boolean; owner: boolean; photos?: Photo[]; adds?: boolean }) | null {
    const me = session ? this.who(session) : null, r = this.cities.talk.read(id, me?.id ?? null, before, this.env.ADMIN);
    const owner = !!me && this.cities.owns(me.id, id);
    return r && { ...r, me: me && { name: me.name }, host: owner || (!!me && me.id === this.env.ADMIN), owner, ...(before === null && { photos: this.cities.photos.of(id, owner), adds: owner && !!this.env.OPENROUTER_KEY }) };
  }
  async like(session: string, id: string | number, on: boolean, client: string) {
    const me = this.who(session), r = !me ? 'signed-out' : !me.name ? 'no-name' : this.cities.like(me.id, id, on, client, Date.now());
    if (r === 'ok') await this.sweepSoon();
    return r;
  }
  news(session: string): News[] | null { const me = this.who(session); return me && this.cities.talk.look(me.id, Date.now()); }
  async say(session: string, id: string, text: string, places: Place[] | undefined, note: boolean, client: string, to: number | null): Promise<SayResult | 'signed-out'> {
    const me = this.who(session), r = me ? this.cities.say(me, id, text, places, note, client, Date.now(), to) : 'signed-out';
    if (r === 'ok') {
      await this.sweepSoon();
      const now = Date.now();
      if (this.key && !note) {
        const who = this.cities.talk.hears(me!.id, id, to).filter((x) => this.store.bells(x, now).length).flatMap((x) => { const before = this.store.tell(x, now, PUSH.gap); return before === null ? [] : [{ id: x, before }]; });
        if (who.length) this.ctx.waitUntil(this.ring(who, 'told', now));
      }
    }
    return r;
  }
  /** the poll as its reader sees it from then on, or why not */
  async ask(session: string, id: string, question: unknown, options: unknown, client: string): Promise<Poll | string> {
    const me = this.who(session), r = me ? this.cities.ask(me, id, question, options, client, Date.now()) : 'signed-out';
    if (r !== 'ok') return r;
    await this.sweepSoon();
    return this.cities.talk.poll(id, me!.id)!;
  }
  async vote(session: string, id: string, poll: number, option: number, client: string): Promise<Poll | string> {
    const me = this.who(session), r = me ? !me.name ? 'no-name' : this.cities.vote(me.id, id, poll, option, client, Date.now()) : 'signed-out';
    if (r === 'ok') await this.sweepSoon();
    return r === 'ok' ? this.cities.talk.poll(id, me!.id)! : r;
  }
  unask(session: string, id: string) { const me = this.who(session); return !me ? 'signed-out' : this.cities.talk.unask(me.id === this.env.ADMIN ? null : me.id, id) ? 'ok' : 'not-found'; }
  setTalk(session: string, id: string, on: boolean) { const me = this.who(session); return !me ? 'signed-out' : this.cities.setTalk(me.id, id, on) ? 'ok' : 'not-found'; }
  unsay(session: string, comment: number) { const me = this.who(session); return !me ? 'signed-out' : this.cities.talk.unsay(me.id === this.env.ADMIN ? null : me.id, comment) ? 'ok' : 'not-found'; }

  liked(session: string, from: number) { const me = this.who(session); return me && this.cities.liked(me.id, from); }
  gallery(before: number | null, find: Find = {}) { return this.cities.gallery(before, find); }
  list(session: string, id: string, on: boolean) {
    const me = this.who(session);
    if (!me) return 'signed-out';
    // whoever runs the site takes out other people's; with their own they are like everybody
    if (!on && me.id === this.env.ADMIN && !this.cities.owns(me.id, id)) return this.cities.decline(id) ? 'ok' : 'not-found';
    return this.cities.list(me.id, id, on, Date.now());
  }
  // photos (photo-core.ts, look.ts)
  async startPhoto(session: string, city: string, client: string): Promise<StartResult | { ok: false; error: 'signed-out' }> {
    const me = this.who(session);
    if (!me) return { ok: false, error: 'signed-out' };
    const r = this.cities.startPhoto(me, city, client, Date.now());
    if (r.ok) await this.sweepSoon();
    return r;
  }
  finishPhoto(session: string, city: string, rev: string, size: number, w: number, h: number) { const me = this.who(session); return me && this.cities.finishPhoto(me.id, city, rev, size, w, h, Date.now()); }
  editPhoto(session: string, id: number, b: { text?: unknown; place?: unknown; cover?: unknown }) { const me = this.who(session); return !me ? 'signed-out' : this.cities.photos.edit(me.id, id, b); }
  async removePhoto(session: string, id: number) {
    const me = this.who(session);
    if (!me) return 'signed-out';
    const ok = this.cities.removePhoto(me.id === this.env.ADMIN ? null : me.id, id, Date.now());
    await this.sweepSoon();
    return ok ? 'ok' : 'not-found';
  }
  async startCity(session: string, id: string | null, client: string, listed: boolean): Promise<StartResult | { ok: false; error: 'signed-out' }> {
    const me = this.who(session);
    if (!me) return { ok: false, error: 'signed-out' };
    const r = this.cities.start(me, id, client, Date.now(), listed);
    if (r.ok) await this.sweepSoon();
    return r;
  }
  async finishCity(session: string, id: string, rev: string, fresh: boolean, name: string, size: number, picture: boolean, about: Figures) {
    const me = this.who(session), ok = !!me && this.cities.finish(me.id, id, rev, fresh, name, size, picture, Date.now(), about);
    await this.sweepSoon();
    return ok;
  }
  renameCity(session: string, id: string, name: string) { const me = this.who(session); return !me ? 'signed-out' : this.cities.rename(me.id, id, name) ? 'ok' : 'not-found'; }
  async removeCity(session: string, id: string) {
    const me = this.who(session);
    if (!me) return 'signed-out';
    const ok = this.cities.remove(me.id === this.env.ADMIN ? null : me.id, id, Date.now());
    await this.sweepSoon();
    return ok ? 'ok' : 'not-found';
  }
  /** a city, a comment (a number) or a photo; so for `block` and `settle` */
  async report(id: About, reason: string, client: string) { const r = this.cities.tell(id, reason, client, Date.now()); if (r === 'ok') await this.sweepSoon(); return r; }
  async block(session: string, id: About) {
    const me = this.who(session);
    if (!me) return 'signed-out';
    const ok = me.id === this.env.ADMIN && this.cities.block(id, Date.now(), me.id);
    await this.sweepSoon();
    return ok ? 'ok' : 'not-found';
  }
  settle(session: string, id: About) { const me = this.who(session); if (!me) return 'signed-out'; if (me.id !== this.env.ADMIN) return 'not-found'; typeof id === 'object' ? this.cities.photos.settle(id.photo) : typeof id === 'number' ? this.cities.talk.settle(id) : this.cities.settle(id); return 'ok'; }

  /** whoever runs the site says who helped to build it */
  helper(session: string, name: string, on: boolean) { const me = this.who(session); return !me ? 'signed-out' : me.id === this.env.ADMIN && this.cities.helper(name, on) ? 'ok' : 'not-found'; }

  /** files nobody can reach any more are deleted by the alarm; when that fails, it tries again every minute */
  private async sweepSoon() { const at = this.cities.nextDue(); if (at !== null) await this.ctx.storage.setAlarm(Math.max(at, Date.now())); }
  async alarm() { try { await this.clean(); } catch (e) { await alarmed(this.env, 'clean-up', e); throw e; } }
  private async clean() {
    this.cities.forget(Date.now());
    const revs = this.cities.due(Date.now());
    if (!this.env.CITIES) return;
    try { if (revs.length) await this.env.CITIES.delete(revs.flatMap((r) => [`file/${r}`, `picture/${r}`, `photo/${r}`])); }
    catch (e) { console.error('city files', e); return this.ctx.storage.setAlarm(Date.now() + 60_000); }
    this.cities.gone(revs);
    await this.sweepSoon();
  }
}

/** no flood from one address or network: checked before the database is asked (approximate, per location) */
export async function allowed(req: Request, env: AccountEnv, what = ''): Promise<boolean> {
  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown', net = networkOf(ip);
  return (!env.ACCOUNT_LIMIT || (await env.ACCOUNT_LIMIT.limit({ key: what + clientOf(ip) })).success) && (!net || !env.NETWORK_LIMIT || (await env.NETWORK_LIMIT.limit({ key: what + net })).success);
}

export const SESSION = '__Host-session';
const LOGIN = '__Host-login';
const set = (name: string, value: string, seconds: number, site: 'Lax' | 'None') => `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=${site}`;
/** the first page of the gallery is what every visitor of the start page asks for: from Cloudflare's cache for a minute, so that they don't all ask the one database */
export const shelf = (): Cache | undefined => (globalThis as { caches?: { default?: Cache } }).caches?.default;
/** after a change: here at once, in Cloudflare's other places within the minute */
export const emptyShelf = (req: Request) => shelf()?.delete(new URL('/city/gallery', req.url).href);
export const json = (body: object, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
export const fail = (status: number, error: string) => json({ error }, status);

/** Google's signing keys, kept as long as Google says; asked again for a key we don't know, at most once a minute */
let cached: { keys: Jwk[]; until: number; at: number } | null = null;
async function googleKeys(env: AccountEnv, token: string, now: number): Promise<Jwk[]> {
  let kid = '';
  try { kid = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).kid; } catch { return []; }
  if (cached && now < cached.until && (cached.keys.some((k) => k.kid === kid) || now - cached.at < 60_000)) return cached.keys;
  const r = await fetch(env.GOOGLE_KEYS ?? GOOGLE.keys);
  if (!r.ok) throw new Error(`Google's keys: ${r.status}`);
  const { keys } = (await r.json()) as { keys?: Jwk[] };
  if (!Array.isArray(keys) || !keys.length) throw new Error('Google\'s keys: none'); // not remembered: the next sign-in asks again
  const age = Number(/max-age=(\d+)/.exec(r.headers.get('Cache-Control') ?? '')?.[1] ?? 3600);
  cached = { keys, until: now + age * 1000, at: now };
  return keys;
}

/**
 * The desktop app signs in through the browser, as Google wants it. It opens /account/login with the hash of a secret it keeps
 * (`app`) and the port it listens on, on its own computer only. The browser brings a code there, and the app gets the session
 * for the code and the secret together. So a link somebody else made is no use to them: the code goes to the computer of whoever
 * signed in, where no app knows the secret. Both wait in the login cookie while Google asks.
 */
interface App { hash: string; port: string }
/** somebody signed in here switches mail on: whose account it is, by its session, as Google's answer comes without that cookie. Any of their Google addresses will do, so the one chosen needn't be the one they sign in with */
interface Wish { lang: Lang; session: string }
const LOGIN_RE = /^([A-Za-z0-9_-]{43})(?:\.([1-9]\d{3,4}|[a-z]{2})\.([A-Za-z0-9_-]{43}))?$/;
const login = (header: string | null): { secret: string; app: App | null; wish: Wish | null } => { const [, secret = '', what, hash] = LOGIN_RE.exec(cookie(header, LOGIN, LOGIN_RE)) ?? []; return { secret, app: what && !isLang(what) ? { hash, port: what } : null, wish: isLang(what) ? { lang: what, session: hash } : null }; };
/** the login cookie's value, '' when the address is wrong */
const loginValue = (url: URL, secret: string, session = '') => {
  const lang = url.searchParams.get('mail');
  if (lang !== null) return isLang(lang) && session ? `${secret}.${lang}.${session}` : '';
  const port = url.searchParams.get('port'), app = url.searchParams.get('app'), value = port === null && app === null ? secret : `${secret}.${port}.${app}`;
  return LOGIN_RE.test(value) && (port === null || Number(port) < 65536) ? value : '';
};
/** what is stored until the app comes */
const codeKey = (code: string, app: string) => hash('code', `${code}.${app}`);

/** the last page of the sign-in window: tells the map's page, then closes. Opened in the map's own tab, it goes back to the map. For the app it goes to the app (without a code: it didn't work). */
function done(ok: boolean, cookies: string[], status = 200, app: App | null = null, code = ''): Response {
  const to = app ? `http://127.0.0.1:${app.port}/?code=${code}` : '/';
  const nonce = random();
  const h = new Headers({
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>Skyline Map</title><p><a href="${to}">Skyline Map</a></p>
<script nonce="${nonce}">${app ? '' : `new BroadcastChannel('account').postMessage(${ok}); close(); `}setTimeout(() => location.replace('${to}'), ${app ? 0 : 500});</script>`, { status, headers: h });
}

/** the sign-in window shows a page, so every trouble there has to end in one that closes it and tells the map */
const inWindow = (url: URL) => /\/(login|return)$/.test(url.pathname);
const refuse = (req: Request, url: URL, status: number, error: string) => (inWindow(url) ? done(false, [], status, login(url.pathname.endsWith('/login') ? `${LOGIN}=${loginValue(url, random())}` : req.headers.get('Cookie')).app) : fail(status, error));

export async function account(req: Request, env: AccountEnv, url: URL): Promise<Response> {
  // the database or Google's keys may be out of reach for a moment
  try { return await answer(req, env, url); } catch (e) { await alarmed(env, url.pathname.split('/').slice(0, 3).join('/'), e); return refuse(req, url, 503, 'busy'); }
}
async function answer(req: Request, env: AccountEnv, url: URL): Promise<Response> {
  const path = url.pathname.slice('/account/'.length), post = req.method === 'POST';
  // from a mail, on any device and by the mail program itself: the secret in the address is the proof, so it is taken from everywhere
  if (path === 'stop') {
    if (!post && req.method !== 'GET') return fail(405, 'method');
    if (!(await allowed(req, env))) return fail(429, 'slow-down');
    const secret = url.searchParams.get('t') ?? '';
    return stopPage(url, post ? TOKEN_RE.test(secret) && (await env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts')).stopMail(secret)) : null);
  }
  const expected = { login: 'GET', me: 'GET', note: 'GET', return: 'POST', app: 'POST', name: 'POST', mail: 'POST', push: 'POST', logout: 'POST', delete: 'POST' }[path];
  if (!expected) return fail(404, 'not-found');
  if (req.method !== expected) return fail(405, 'method');
  const id = env.GOOGLE_CLIENT_ID;
  if (!id) return fail(503, 'off');
  // everything that changes something comes from our own page; only Google's answer comes from elsewhere, and its cookie proves it was asked for
  if (post && path !== 'return' && req.headers.get('Origin') !== url.origin) return fail(403, 'origin');
  const session = cookie(req.headers.get('Cookie'), SESSION);
  // most visitors have no account: answered without a database request
  if (path === 'me' && !session) return json({ signedIn: false });
  if (!(await allowed(req, env))) return refuse(req, url, 429, 'slow-down');
  const store = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));
  const drop = set(SESSION, '', 0, 'Lax'), key = TOKEN_RE.test(session) ? await hash('session', session) : '';

  if (path === 'login') {
    const secret = random(), mail = url.searchParams.has('mail'), value = loginValue(url, secret, key);
    if (!value || (mail && !env.EMAIL)) return done(false, [], 400);
    // SameSite=None: Google's answer is a POST from Google's page, and the cookie has to come with it
    return new Response(null, { status: 302, headers: { Location: await signInUrl(id, url.origin, secret, env.GOOGLE_AUTH, mail), 'Set-Cookie': set(LOGIN, value, 600, 'None'), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }
  if (path === 'return') {
    const clear = set(LOGIN, '', 0, 'None'), { secret, app, wish } = login(req.headers.get('Cookie'));
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 16_384) return done(false, [clear], 400, app);
    const form = new URLSearchParams(await req.text()), token = form.get('id_token') ?? '';
    if (!secret || form.get('state') !== (await hash('state', secret)) || !token) return done(false, [clear], 400, app);
    const now = Date.now();
    const google = await verifyIdToken(token, await googleKeys(env, token, now), id, await hash('nonce', secret), now);
    if (!google) return done(false, [clear], 400, app);
    if (wish) { const ok = !!google.email && (await store.mail(wish.session, google.email, wish.lang)); return done(ok, [clear], ok ? 200 : 400); }
    const fresh = random();
    // the app gets the session, not this browser
    if (app) { await store.signIn(google.sub, await codeKey(fresh, app.hash), PICK_MS); return done(true, [clear], 200, app, fresh); }
    await store.signIn(google.sub, await hash('session', fresh));
    return done(true, [clear, set(SESSION, fresh, SESSION_MS / 1000, 'Lax')]);
  }

  if (path === 'app') {
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 1024) return fail(400, 'invalid');
    const { code, secret } = ((await req.json().catch(() => null)) ?? {}) as { code?: unknown; secret?: unknown }, fresh = random();
    if (typeof code !== 'string' || typeof secret !== 'string' || !TOKEN_RE.test(code) || !TOKEN_RE.test(secret)) return fail(400, 'invalid');
    if (!(await store.pick(await codeKey(code, await hash('app', secret)), await hash('session', fresh)))) return fail(401, 'signed-out');
    return json({ signedIn: true }, 200, { 'Set-Cookie': set(SESSION, fresh, SESSION_MS / 1000, 'Lax') });
  }

  if (path === 'logout') { if (key) await store.signOut(key); return json({ signedIn: false }, 200, { 'Set-Cookie': drop }); }
  if (!key) return fail(401, 'signed-out');
  if (path === 'delete') { if (!(await store.remove(key))) return fail(401, 'signed-out'); await emptyShelf(req); return json({ signedIn: false }, 200, { 'Set-Cookie': drop }); }
  if (path === 'note') { const n = await store.note(key); return n ? json(n) : fail(401, 'signed-out'); }
  if (path === 'mail') await store.noMail(key);
  if (path === 'push') {
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 2048) return fail(400, 'invalid');
    const b = (await req.json().catch(() => null)) as { endpoint?: unknown; lang?: unknown } | null, to = endpoint(b?.endpoint);
    if (typeof b?.endpoint === 'string' && !to) console.warn('push: unknown service', URL.parse(b.endpoint)?.hostname.slice(0, 100)); // only whose it is, not the address
    if (!b || (b.endpoint !== undefined && !(to && isLang(b.lang)))) return fail(400, 'invalid');
    await store.push(key, to, isLang(b.lang) ? b.lang : 'en');
  }
  if (path === 'name') {
    if (env.WRITES_OFF) return fail(503, 'busy');
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 1024) return fail(400, 'invalid');
    const body = (await req.json().catch(() => null)) as { name?: unknown; agrees?: unknown } | null;
    const r = await store.rename(key, body?.name, body?.agrees === true);
    if (r !== 'ok') return fail({ 'signed-out': 401, terms: 403, taken: 409, invalid: 400 }[r], r);
    await emptyShelf(req); // their cities carry the name
  }
  const me = await store.me(key);
  return me ? json({ signedIn: true, ...me }) : json({ signedIn: false }, 200, { 'Set-Cookie': drop });
}
