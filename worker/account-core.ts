// Accounts without the Cloudflare parts (those are in account.ts), so `npm run check:account` can run them in Node.
// Signing in: Google signs a short statement ("this is user <sub>", an ID token) for our client id, the browser posts it to
// /account/return, and we check Google's signature ourselves. No client secret exists, and Google is asked for the
// `openid` scope only, so it never tells us a name or an email address.
import { b64 } from './room-core';

export const GOOGLE = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', keys: 'https://www.googleapis.com/oauth2/v3/certs' };
export const SESSION_MS = 90 * 86400_000;
/** devices signed in to one account at a time; the oldest is signed out first */
export const SESSIONS = 10;

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** what is stored or sent instead of a secret: its hash, made for one purpose only */
export const hash = async (purpose: string, secret: string) => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${purpose}:${secret}`)));

export function cookie(header: string | null, name: string): string {
  for (const c of (header ?? '').split(';')) { const i = c.indexOf('='); if (c.slice(0, i).trim() === name) { const v = c.slice(i + 1).trim(); return TOKEN_RE.test(v) ? v : ''; } }
  return '';
}

/** where the browser goes to sign in. `secret` stays in its cookie; Google gets two hashes of it and returns them, which
 *  ties the answer to this browser (state) and the signed statement to this attempt (nonce) */
export async function signInUrl(clientId: string, origin: string, secret: string, auth = GOOGLE.auth): Promise<string> {
  const u = new URL(auth);
  u.search = new URLSearchParams({
    client_id: clientId, redirect_uri: `${origin}/account/return`, response_type: 'id_token', response_mode: 'form_post', scope: 'openid',
    state: await hash('state', secret), nonce: await hash('nonce', secret), prompt: 'select_account',
  }).toString();
  return u.toString();
}

export type Jwk = JsonWebKey & { kid?: string };
/** Google's id for the person, or null unless every check holds: signed by one of Google's keys, issued by Google, for our
 *  client id, for this attempt, and still valid */
export async function verifyIdToken(token: string, keys: Jwk[], clientId: string, nonce: string, now: number): Promise<string | null> {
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
    return typeof c.sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(c.sub) ? c.sub : null;
  } catch { return null; }
}

const RESERVED = new Set(['admin', 'administrator', 'moderator', 'mod', 'staff', 'support', 'official', 'system', 'skyline', 'skylinemap', 'skylineatlas', 'google', '관리자', '운영자', '운영진', '공식', '管理员', '官方', 'администратор', 'модератор']);
/** not anywhere in a nickname either: it is shown as "shared by …" */
const OFFICIAL = /skylinemap|skylineatlas|google|cloudflare|administrator|moderator|official|support|관리자|운영자|운영진|공식|管理员|官方|администратор|модератор|^admin\d*$|^mod\d*$/;
/** the nickname as it is shown, and the key that makes it unique (letter case, spaces and punctuation don't count) */
// ponytail: look-alike letters of different scripts (Latin a, Cyrillic а) count as different; add a confusables table if someone abuses it
export function nickname(raw: unknown): { name: string; key: string } | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const name = raw.normalize('NFKC').trim().replace(/ +/g, ' ');
  const n = [...name].length;
  if (n < 2 || n > 20 || !/^[\p{L}\p{M}\p{N} ._-]+$/u.test(name) || /\p{M}{3}/u.test(name)) return null;
  // characters that show nothing would make a second "Mina", or a blank name
  if (/\p{Default_Ignorable_Code_Point}/u.test(name)) return null;
  const key = name.toLowerCase().replace(/[ ._-]/g, '');
  return key && /[\p{L}\p{N}]/u.test(key) && !RESERVED.has(key) && !OFFICIAL.test(key) ? { name, key } : null;
}

/** a SQLite database: the Durable Object's own, or node:sqlite in the check */
export type Sql = (query: string, ...values: (string | number | null)[]) => Record<string, unknown>[];
export type NameResult = 'ok' | 'taken' | 'invalid' | 'signed-out';

/** every account and session. Only Google's id for the person, the nickname and two dates are kept. */
export class AccountStore {
  constructor(private sql: Sql) {
    sql('CREATE TABLE IF NOT EXISTS account (id TEXT PRIMARY KEY, google TEXT NOT NULL UNIQUE, name TEXT, name_key TEXT UNIQUE, created INTEGER NOT NULL)');
    sql('CREATE TABLE IF NOT EXISTS session (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS session_account ON session (account, expires)');
    sql('CREATE INDEX IF NOT EXISTS session_expires ON session (expires)');
  }
  /** the account of this Google user (made on the first visit), with a new session */
  signIn(google: string, session: string, now: number) {
    this.sql('DELETE FROM session WHERE expires <= ?', now);
    let id = this.sql('SELECT id FROM account WHERE google = ?', google)[0]?.id as string | undefined;
    if (!id) { id = crypto.randomUUID(); this.sql('INSERT INTO account (id, google, created) VALUES (?, ?, ?)', id, google, now); }
    this.sql('INSERT INTO session (hash, account, expires) VALUES (?, ?, ?)', session, id, now + SESSION_MS);
    this.sql('DELETE FROM session WHERE account = ? AND hash NOT IN (SELECT hash FROM session WHERE account = ? ORDER BY expires DESC, rowid DESC LIMIT ?)', id, id, SESSIONS);
  }
  who(session: string, now: number): { id: string; name: string | null } | null {
    const r = this.sql('SELECT account.id, account.name FROM session JOIN account ON account.id = session.account WHERE session.hash = ? AND session.expires > ?', session, now)[0];
    return r ? { id: r.id as string, name: r.name as string | null } : null;
  }
  rename(session: string, raw: unknown, now: number): NameResult {
    const me = this.who(session, now), n = nickname(raw);
    if (!me) return 'signed-out';
    if (!n) return 'invalid';
    if (this.sql('SELECT 1 FROM account WHERE name_key = ? AND id != ?', n.key, me.id).length) return 'taken';
    this.sql('UPDATE account SET name = ?, name_key = ? WHERE id = ?', n.name, n.key, me.id);
    return 'ok';
  }
  signOut(session: string) { this.sql('DELETE FROM session WHERE hash = ?', session); }
  /** the account and everything kept about it */
  remove(session: string, now: number): boolean {
    const me = this.who(session, now);
    if (!me) return false;
    this.sql('DELETE FROM session WHERE account = ?', me.id);
    this.sql('DELETE FROM account WHERE id = ?', me.id);
    return true;
  }
}
