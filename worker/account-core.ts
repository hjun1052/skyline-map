// Accounts without the Cloudflare parts (those are in account.ts), so `npm run check:account` can run them in Node.
// Signing in: Google signs a short statement ("this is user <sub>", an ID token) for our client id, the browser posts it to
// /account/return, and we check Google's signature ourselves. No client secret exists, and Google is asked for the
// `openid` scope only, so it never tells us a name or an email address. Only whoever switches mail on (mail.ts) is asked for `email` too.
import { b64 } from './room-core';
import type { Lang } from '../src/lang';

export const GOOGLE = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', keys: 'https://www.googleapis.com/oauth2/v3/certs' };
export const SESSION_MS = 90 * 86400_000;
/** how long the desktop app has to come for its session */
export const PICK_MS = 2 * 60_000;
/** the version of the terms (/terms) people agree to. Raise it when an important part of them changes: until somebody agrees anew, they are treated as having no nickname, so they can look but not post */
export const TERMS = 1;
/** devices signed in to one account at a time; the oldest is signed out first */
export const SESSIONS = 10;

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** what is stored or sent instead of a secret: its hash, made for one purpose only */
export const hash = async (purpose: string, secret: string) => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${purpose}:${secret}`)));

export function cookie(header: string | null, name: string, like = TOKEN_RE): string {
  for (const c of (header ?? '').split(';')) { const i = c.indexOf('='); if (c.slice(0, i).trim() === name) { const v = c.slice(i + 1).trim(); return like.test(v) ? v : ''; } }
  return '';
}

/** where the browser goes to sign in. `secret` stays in its cookie; Google gets two hashes of it and returns them, which
 *  ties the answer to this browser (state) and the signed statement to this attempt (nonce) */
export async function signInUrl(clientId: string, origin: string, secret: string, auth = GOOGLE.auth, mail = false): Promise<string> {
  const u = new URL(auth);
  u.search = new URLSearchParams({
    client_id: clientId, redirect_uri: `${origin}/account/return`, response_type: 'id_token', response_mode: 'form_post', scope: mail ? 'openid email' : 'openid',
    state: await hash('state', secret), nonce: await hash('nonce', secret), prompt: 'select_account',
  }).toString();
  return u.toString();
}

export type Jwk = JsonWebKey & { kid?: string };
/** an address we would write to */
const ADDRESS = /^[^\s@<>"(),:;\\[\]]{1,64}@[a-z0-9.-]{1,189}$/i;
/** Google's id for the person, and their address if it was asked for and Google knows it is theirs; or null unless every check holds: signed by one of Google's keys, issued by Google, for our
 *  client id, for this attempt, and still valid */
export async function verifyIdToken(token: string, keys: Jwk[], clientId: string, nonce: string, now: number): Promise<{ sub: string; email: string | null } | null> {
  try {
    const [h, p, s, ...more] = token.split('.');
    if (!s || more.length) return null;
    const read = (part: string) => JSON.parse(new TextDecoder().decode(bytes(part)));
    const head = read(h), jwk = keys.find((k) => k.kid === head.kid && k.kty === 'RSA');
    if (head.alg !== 'RS256' || !head.kid || !jwk) return null;
    const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, alg, false, ['verify']);
    if (!(await crypto.subtle.verify(alg, key, bytes(s), new TextEncoder().encode(`${h}.${p}`)))) return null;
    const c = read(p), t = now / 1000, skew = 60;
    if (c.iss !== 'https://accounts.google.com' && c.iss !== 'accounts.google.com') return null;
    if (c.aud !== clientId || !nonce || c.nonce !== nonce) return null;
    if (typeof c.exp !== 'number' || typeof c.iat !== 'number' || c.exp < t - skew || c.iat > t + skew) return null;
    return typeof c.sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(c.sub) ? { sub: c.sub, email: c.email_verified === true && typeof c.email === 'string' && ADDRESS.test(c.email) ? c.email : null } : null;
  } catch { return null; }
}

/** letters that look like a Latin one, in the order of LATIN */
const ALIKE = 'авеёкмнорстухѕіїјԁԛԝӏαβεηικνορτυχωıɩłøđɑɡμζ', LATIN = 'abeekmhopctyxsiijdqwlabenikvoptuxwiilodagmz';
const TWIN = new Map([...ALIKE].map((c, i) => [c, LATIN[i]]));
/** how a name looks: accents, look-alike letters of other scripts, and I, l and 1, or O and 0, don't count */
// ponytail: the common look-alikes of Cyrillic and Greek; Unicode's full confusables table if someone finds another
export const looks = (s: string) => [...s.normalize('NFKD').replace(/[ΝΗΥ]/g, (c) => 'NHY'['ΝΗΥ'.indexOf(c)]).toLowerCase().replace(/([\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}])\p{M}+/gu, '$1').normalize('NFC')]
  .map((c) => TWIN.get(c) ?? c).join('').replace(/[ ._-]/g, '').replace(/[i1]/g, 'l').replace(/0/g, 'o').replace(/rn/g, 'm').replace(/vv/g, 'w');
/** who a nickname must not claim to be, as it is shown under cities and comments: the whole name, its beginning or end, or anywhere in it */
const RESERVED = new Set(['mod', 'mods', 'mod team', 'the mods', 'staff', 'system', 'skyline', 'owner', 'site owner', 'the owner', 'mayor', 'the mayor', 'host', 'developer', 'webmaster', 'root', '시장', '시장님', '주인', '개발자', '市长', '开发者', 'мэр', 'владелец', 'разработчик'].map(looks));
const EDGE = ['admin', 'админ'].map(looks), SITE = looks('skyline'), ROLES = ['team', 'staff', 'crew', 'mod', 'mods', 'dev', 'owner'].map(looks);
const OFFICIAL = ['skyline map', 'skyline atlas', 'google', 'cloudflare', 'administrator', 'moderator', 'official', 'support', '관리자', '운영자', '운영진', '운영팀', '공식', '管理员', '官方', 'администратор', 'модератор'].map(looks);
const claims = (name: string) => [name, name.replace(/[\d ._-]+$/, '')].map(looks).some((s) => RESERVED.has(s) || EDGE.some((w) => s.startsWith(w) || s.endsWith(w)) || OFFICIAL.some((w) => s.includes(w)) || (s.startsWith(SITE) && ROLES.includes(s.slice(SITE.length))));
/** the nickname as it is shown, and the key that makes it unique (letter case, spaces and punctuation don't count) */
export function nickname(raw: unknown): { name: string; key: string } | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const name = raw.normalize('NFKC').trim().replace(/ +/g, ' ');
  const n = [...name].length;
  if (n < 2 || n > 20 || !/^[\p{L}\p{M}\p{N} ._-]+$/u.test(name) || /\p{M}{3}/u.test(name)) return null;
  // characters that show nothing would make a second "Mina", or a blank name
  if (/\p{Default_Ignorable_Code_Point}/u.test(name)) return null;
  const key = name.toLowerCase().replace(/[ ._-]/g, '');
  return key && /[\p{L}\p{N}]/u.test(key) && !claims(name) ? { name, key } : null;
}

/** a SQLite database: the Durable Object's own, or node:sqlite in the check */
export type Sql = (query: string, ...values: (string | number | null)[]) => Record<string, unknown>[];
export type NameResult = 'ok' | 'taken' | 'invalid' | 'terms' | 'signed-out';

/** every account and session. Only Google's id for the person, the nickname and a few dates are kept, and an address for mail only while its owner wants that. */
export class AccountStore {
  constructor(private sql: Sql) {
    sql('CREATE TABLE IF NOT EXISTS account (id TEXT PRIMARY KEY, google TEXT NOT NULL UNIQUE, name TEXT, name_key TEXT UNIQUE, created INTEGER NOT NULL)');
    // added later: how the name looks, so that nobody can be taken for someone else
    const has = new Set(sql('PRAGMA table_info(account)').map((c) => c.name));
    if (!has.has('looks')) sql('ALTER TABLE account ADD COLUMN looks TEXT');
    if (!has.has('seen')) sql('ALTER TABLE account ADD COLUMN seen INTEGER NOT NULL DEFAULT 0'); // when the notifications were last opened
    // badges: the number of an early mayor (city-core.ts), and whether they helped to build the site
    if (!has.has('early')) sql('ALTER TABLE account ADD COLUMN early INTEGER');
    if (!has.has('helper')) sql('ALTER TABLE account ADD COLUMN helper INTEGER NOT NULL DEFAULT 0');
    for (const r of sql('SELECT id, name FROM account WHERE looks IS NULL AND name IS NOT NULL')) sql('UPDATE account SET looks = ? WHERE id = ?', looks(r.name as string), r.id as string);
    // mail: where to, in which language, when the last one went out, and the secret in the link that stops it
    if (!has.has('mail')) { for (const c of ['mail TEXT', 'lang TEXT', 'mailed INTEGER NOT NULL DEFAULT 0', 'stop TEXT']) sql(`ALTER TABLE account ADD COLUMN ${c}`); }
    // when a mail to them last failed
    if (!has.has('tried')) sql('ALTER TABLE account ADD COLUMN tried INTEGER NOT NULL DEFAULT 0');
    // which version of the terms they agreed to, and when
    if (!has.has('terms')) { for (const c of ['terms INTEGER NOT NULL DEFAULT 0', 'agreed INTEGER']) sql(`ALTER TABLE account ADD COLUMN ${c}`); }
    sql('CREATE INDEX IF NOT EXISTS account_stop ON account (stop)');
    sql('CREATE TABLE IF NOT EXISTS mails (day INTEGER PRIMARY KEY, n INTEGER NOT NULL)'); // how many today (UTC)
    sql('CREATE INDEX IF NOT EXISTS account_looks ON account (looks)');
    sql('CREATE INDEX IF NOT EXISTS account_name ON account (name)');
    sql('CREATE TABLE IF NOT EXISTS session (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS session_account ON session (account, expires)');
    sql('CREATE INDEX IF NOT EXISTS session_expires ON session (expires)');
    // browsers that want notifications (push.ts), each with its session: where nobody is signed in any more, none arrive
    sql('CREATE TABLE IF NOT EXISTS push (session TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, lang TEXT NOT NULL)');
    // when their owner was last told of a comment, and of everything by the daily run
    if (!has.has('told')) for (const c of ['told', 'daily']) sql(`ALTER TABLE account ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
  }
  /** the account of this Google user (made on the first visit), with a new session, or with what `pick` turns into one */
  signIn(google: string, session: string, now: number, lasts = SESSION_MS) {
    this.sql('DELETE FROM session WHERE expires <= ?', now);
    let id = this.sql('SELECT id FROM account WHERE google = ?', google)[0]?.id as string | undefined;
    if (!id) { id = crypto.randomUUID(); this.sql('INSERT INTO account (id, google, created) VALUES (?, ?, ?)', id, google, now); }
    this.sql('INSERT INTO session (hash, account, expires) VALUES (?, ?, ?)', session, id, now + lasts);
    this.sql('DELETE FROM session WHERE account = ? AND hash NOT IN (SELECT hash FROM session WHERE account = ? ORDER BY rowid DESC LIMIT ?)', id, id, SESSIONS);
    this.still();
  }
  /** the desktop app comes for its session: once, and not late */
  pick(code: string, session: string, now: number): boolean {
    return !!this.sql('UPDATE session SET hash = ?, expires = ? WHERE hash = ? AND expires > ? RETURNING 1', session, now + SESSION_MS, code, now).length;
  }
  /** `name` is null until there is one and its owner has agreed to the terms */
  who(session: string, now: number): { id: string; name: string | null } | null {
    const r = this.sql('SELECT account.id, CASE WHEN account.terms >= ? THEN account.name END AS name FROM session JOIN account ON account.id = session.account WHERE session.hash = ? AND session.expires > ?', TERMS, session, now)[0];
    return r ? { id: r.id as string, name: r.name as string | null } : null;
  }
  /** the nickname somebody chose before there were terms, or older ones */
  was = (id: string) => (this.sql('SELECT name FROM account WHERE id = ? AND terms < ?', id, TERMS)[0]?.name ?? null) as string | null;
  /** `agrees`: to the terms, needed until they have */
  rename(session: string, raw: unknown, now: number, agrees = false): NameResult {
    const me = this.who(session, now), n = nickname(raw);
    if (!me) return 'signed-out';
    if (!agrees && !me.name) return 'terms';
    if (!n) return 'invalid';
    if (this.sql('SELECT 1 FROM account WHERE (name_key = ? OR looks = ?) AND id != ?', n.key, looks(n.name), me.id).length) return 'taken';
    this.sql('UPDATE account SET name = ?, name_key = ?, looks = ? WHERE id = ?', n.name, n.key, looks(n.name), me.id);
    if (agrees) this.sql('UPDATE account SET terms = ?, agreed = ? WHERE id = ? AND terms < ?', TERMS, now, me.id, TERMS);
    return 'ok';
  }
  /** from now on: what is already there doesn't bring a mail */
  mail(session: string, address: string, lang: Lang, now: number): boolean {
    const me = this.who(session, now);
    return !!me && !!this.sql('UPDATE account SET mail = ?, lang = ?, mailed = ?, stop = COALESCE(stop, ?) WHERE id = ? RETURNING 1', address, lang, now, random(), me.id).length;
  }
  mailOf = (id: string) => (this.sql('SELECT mail FROM account WHERE id = ?', id)[0]?.mail ?? null) as string | null;
  /** the address is forgotten, by its owner's wish; `by`: their account, or the secret of a link. That one stays, so that the link in an old mail also stops later ones. False: nobody has that secret */
  unmail(by: 'id' | 'stop', value: string): boolean { return !!this.sql(`UPDATE account SET mail = NULL, lang = NULL WHERE ${by} = ? RETURNING 1`, value).length; }
  /** one of the day's mails for this account; false when they are used up */
  claim(id: string, now: number, perDay: number): boolean {
    const day = Math.floor(now / 86400_000);
    this.sql('DELETE FROM mails WHERE day != ?', day);
    if (!this.sql('INSERT INTO mails (day, n) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n', day, perDay).length) return false;
    this.sql('UPDATE account SET mailed = ? WHERE id = ?', now, id);
    return true;
  }
  /** it didn't go out: what was new stays new. `failed`: because of the address, so the others come first next time */
  unclaim(id: string, claimed: number, before: number, failed = true) { this.sql('UPDATE account SET mailed = ?, tried = CASE WHEN ? THEN ? ELSE tried END WHERE id = ? AND mailed = ?', before, +failed, claimed, id, claimed); }
  /** who wants mail, gets no notifications from a browser and has had none for `gap`, those who wait longest first, after the one that is given, and since when they haven't looked */
  waiting(now: number, gap: number, after: { turn: number; account: string } | null = null) {
    return this.sql('SELECT id, mail, lang, stop, mailed AS before, MAX(mailed, tried) AS turn, MAX(seen, mailed) AS since FROM account WHERE mail IS NOT NULL AND MAX(mailed, tried) <= ? AND (MAX(mailed, tried), id) > (?, ?) AND NOT EXISTS (SELECT 1 FROM push JOIN session ON session.hash = push.session WHERE session.account = account.id AND session.expires > ?) ORDER BY turn, id', now - gap, after?.turn ?? -1, after?.account ?? '', now) as { id: string; mail: string; lang: Lang; stop: string; before: number; turn: number; since: number }[];
  }
  /** this browser from now on, or not any more */
  push(session: string, endpoint: string | null, lang: Lang, now: number) {
    const me = this.who(session, now);
    if (!me) return;
    if (!endpoint) { this.sql('DELETE FROM push WHERE session = ?', session); return; }
    this.sql('UPDATE account SET daily = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM push JOIN session ON session.hash = push.session WHERE session.account = account.id)', now, me.id);
    this.sql('INSERT OR REPLACE INTO push (session, endpoint, lang) VALUES (?, ?, ?)', session, endpoint, lang);
  }
  pushLang = (session: string) => (this.sql('SELECT lang FROM push WHERE session = ?', session)[0]?.lang ?? null) as Lang | null;
  /** the browsers of an account */
  bells = (id: string, now: number) => this.sql('SELECT push.endpoint FROM push JOIN session ON session.hash = push.session WHERE session.account = ? AND session.expires > ?', id, now).map((r) => r.endpoint as string);
  /** may this account be told of a comment now? When it last was, for `untell`, or null: too soon */
  tell(id: string, now: number, gap: number): number | null {
    const told = this.sql('SELECT told FROM account WHERE id = ? AND told <= ?', id, now - gap)[0]?.told as number | undefined;
    if (told !== undefined) this.sql('UPDATE account SET told = ? WHERE id = ?', now, id);
    return told ?? null;
  }
  /** no browser of theirs could be reached: it counts as not told, of a comment or by the daily run */
  untell(what: 'told' | 'daily', id: string, now: number, before: number) { this.sql(`UPDATE account SET ${what} = ? WHERE id = ? AND ${what} = ?`, before, id, now); }
  /** everybody with such a browser, and since when they weren't told: of a comment, of the rest */
  listeners(now: number) {
    return this.sql('SELECT id, MAX(seen, told, daily) AS said, MAX(seen, daily) AS rest, daily FROM account WHERE id IN (SELECT session.account FROM push JOIN session ON session.hash = push.session WHERE session.expires > ?)', now) as { id: string; said: number; rest: number; daily: number }[];
  }
  toldAll(id: string, now: number) { this.sql('UPDATE account SET daily = ? WHERE id = ?', now, id); }
  /** the browser is gone, or doesn't want any more */
  mute(endpoint: string) { this.sql('DELETE FROM push WHERE endpoint = ?', endpoint); }
  /** for everybody, when notifications can't be sent */
  muteAll() { this.sql('DELETE FROM push'); }
  private still() { this.sql('DELETE FROM push WHERE session NOT IN (SELECT hash FROM session)'); }
  signOut(session: string) { this.sql('DELETE FROM session WHERE hash = ?', session); this.still(); }
  /** the account and everything kept about it */
  remove(session: string, now: number): boolean {
    const me = this.who(session, now);
    if (!me) return false;
    this.sql('DELETE FROM session WHERE account = ?', me.id);
    this.still();
    this.sql('DELETE FROM account WHERE id = ?', me.id);
    return true;
  }
}
