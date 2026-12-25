// Accounts at /account/*: sign in with Google, a nickname, sign out, delete. What is checked and kept is in account-core.ts.
//   GET  /account/login    to Google, with a short-lived cookie that ties the answer to this browser
//   POST /account/return   Google's answer, posted by the browser; starts a session
//   GET  /account/me       { signedIn, name }
//   POST /account/name, /account/logout, /account/delete   only from our own pages
import { DurableObject } from 'cloudflare:workers';
import { clientOf } from './room-core';
import { AccountStore, GOOGLE, SESSION_MS, TOKEN_RE, cookie, hash, random, signInUrl, verifyIdToken, type Jwk, type NameResult } from './account-core';

export interface AccountEnv {
  ACCOUNTS: DurableObjectNamespace<Accounts>;
  /** the public client id of the Google project; without it accounts are switched off and every request here is refused */
  GOOGLE_CLIENT_ID?: string;
  ACCOUNT_LIMIT?: RateLimit;
  /** test-only: a stand-in for Google (tools/account-check.ts); unset in production */
  GOOGLE_AUTH?: string; GOOGLE_KEYS?: string;
}

// ponytail: one object holds every account (about a thousand requests a second); split by session hash if that is ever near
export class Accounts extends DurableObject<AccountEnv> {
  private store = new AccountStore((q, ...v) => this.ctx.storage.sql.exec(q, ...v).toArray());
  signIn(google: string, session: string) { this.store.signIn(google, session, Date.now()); }
  who(session: string) { return this.store.who(session, Date.now()); }
  rename(session: string, name: unknown): NameResult { return this.store.rename(session, name, Date.now()); }
  signOut(session: string) { this.store.signOut(session); }
  remove(session: string) { return this.store.remove(session, Date.now()); }
}

const LOGIN = '__Host-login', SESSION = '__Host-session';
const set = (name: string, value: string, seconds: number, site: 'Lax' | 'None') => `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=${site}`;
const json = (body: object, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const fail = (status: number, error: string) => json({ error }, status);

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

/** the last page of the sign-in window: tells the map's page, then closes. Opened in the map's own tab, it goes back to the map. */
function done(ok: boolean, cookies: string[], status = 200): Response {
  const nonce = random();
  const h = new Headers({
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>Skyline Map</title><p><a href="/">Skyline Map</a></p>
<script nonce="${nonce}">new BroadcastChannel('account').postMessage(${ok}); close(); setTimeout(() => location.replace('/'), 500);</script>`, { status, headers: h });
}

/** the sign-in window shows a page, so every trouble there has to end in one that closes it and tells the map */
const inWindow = (url: URL) => /\/(login|return)$/.test(url.pathname);
const refuse = (url: URL, status: number, error: string) => (inWindow(url) ? done(false, [], status) : fail(status, error));

export async function account(req: Request, env: AccountEnv, url: URL): Promise<Response> {
  // the database or Google's keys may be out of reach for a moment
  try { return await answer(req, env, url); } catch (e) { console.error('account', e); return refuse(url, 503, 'busy'); }
}
async function answer(req: Request, env: AccountEnv, url: URL): Promise<Response> {
  const path = url.pathname.slice('/account/'.length), post = req.method === 'POST';
  const expected = { login: 'GET', me: 'GET', return: 'POST', name: 'POST', logout: 'POST', delete: 'POST' }[path];
  if (!expected) return fail(404, 'not-found');
  if (req.method !== expected) return fail(405, 'method');
  const id = env.GOOGLE_CLIENT_ID;
  if (!id) return fail(503, 'off');
  // everything that changes something comes from our own page; only Google's answer comes from elsewhere, and its cookie proves it was asked for
  if (post && path !== 'return' && req.headers.get('Origin') !== url.origin) return fail(403, 'origin');
  const session = cookie(req.headers.get('Cookie'), SESSION);
  // most visitors have no account: answered without a database request
  if (path === 'me' && !session) return json({ signedIn: false });
  if (env.ACCOUNT_LIMIT && !(await env.ACCOUNT_LIMIT.limit({ key: clientOf(req.headers.get('CF-Connecting-IP') ?? 'unknown') })).success) return refuse(url, 429, 'slow-down');
  const store = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts'));
  const drop = set(SESSION, '', 0, 'Lax');

  if (path === 'login') {
    const secret = random();
    // SameSite=None: Google's answer is a POST from Google's page, and the cookie has to come with it
    return new Response(null, { status: 302, headers: { Location: await signInUrl(id, url.origin, secret, env.GOOGLE_AUTH), 'Set-Cookie': set(LOGIN, secret, 600, 'None'), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }
  if (path === 'return') {
    const clear = set(LOGIN, '', 0, 'None'), secret = cookie(req.headers.get('Cookie'), LOGIN);
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 16_384) return done(false, [clear], 400);
    const form = new URLSearchParams(await req.text()), token = form.get('id_token') ?? '';
    if (!secret || form.get('state') !== (await hash('state', secret)) || !token) return done(false, [clear], 400);
    const now = Date.now();
    const google = await verifyIdToken(token, await googleKeys(env, token, now), id, await hash('nonce', secret), now);
    if (!google) return done(false, [clear], 400);
    const fresh = random();
    await store.signIn(google, await hash('session', fresh));
    return done(true, [clear, set(SESSION, fresh, SESSION_MS / 1000, 'Lax')]);
  }

  const key = TOKEN_RE.test(session) ? await hash('session', session) : '';
  if (path === 'logout') { if (key) await store.signOut(key); return json({ signedIn: false }, 200, { 'Set-Cookie': drop }); }
  if (!key) return fail(401, 'signed-out');
  if (path === 'delete') return (await store.remove(key)) ? json({ signedIn: false }, 200, { 'Set-Cookie': drop }) : fail(401, 'signed-out');
  if (path === 'name') {
    if (Number(req.headers.get('Content-Length') ?? Infinity) > 1024) return fail(400, 'invalid');
    const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
    const r = await store.rename(key, body?.name);
    if (r !== 'ok') return fail({ 'signed-out': 401, taken: 409, invalid: 400 }[r], r);
  }
  const me = await store.who(key);
  return me ? json({ signedIn: true, name: me.name }) : json({ signedIn: false }, 200, { 'Set-Cookie': drop });
}
