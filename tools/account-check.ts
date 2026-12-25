// Accounts: Google's signed statement, nicknames, sessions and the switch that keeps them off.
//   npm run check:account
// and against a running worker, with a stand-in for Google (docs/accounts.md has the wrangler command):
//   ACCOUNT_URL=http://localhost:8797 npm run check:account
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { AccountStore, SESSIONS, SESSION_MS, cookie, hash, nickname, random, signInUrl, verifyIdToken, type Jwk } from '../worker/account-core';
import { b64 } from '../worker/room-core';

let failures = 0;
const ok = (c: unknown, m: string) => { if (!c) { failures++; console.error('  ✗ ' + m); } };
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const newKey = () => crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
const part = (o: object) => b64(new TextEncoder().encode(JSON.stringify(o)));
const sign = async (key: CryptoKey, claims: object, head: object = { alg: 'RS256', kid: 'k1', typ: 'JWT' }) => {
  const body = `${part(head)}.${part(claims)}`;
  return `${body}.${b64(await crypto.subtle.sign(RSA, key, new TextEncoder().encode(body)))}`;
};
const CLIENT = 'test-client.apps.googleusercontent.com';
const pair = await newKey(), stranger = await newKey();
const keys: Jwk[] = [{ ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' }];
const claims = (now: number, more: object = {}) => ({ iss: 'https://accounts.google.com', aud: CLIENT, sub: '1234567890', nonce: 'n', iat: now / 1000 - 5, exp: now / 1000 + 3600, ...more });

console.log('Google\'s statement');
{
  const now = Date.now(), v = async (more: object, key = pair.privateKey, head?: object) => verifyIdToken(await sign(key, claims(now, more), head), keys, CLIENT, 'n', now);
  ok((await v({})) === '1234567890', 'a genuine statement gives the person\'s id');
  ok((await v({ iss: 'accounts.google.com' })) === '1234567890', 'Google\'s other issuer name is accepted');
  ok(!(await v({}, stranger.privateKey)), 'signed by someone else');
  for (const [what, more] of Object.entries({
    'another issuer': { iss: 'https://evil.example' }, 'another client id': { aud: 'other' }, 'a list of client ids': { aud: [CLIENT] }, 'another attempt': { nonce: 'x' }, 'no nonce': { nonce: undefined },
    expired: { exp: now / 1000 - 61 }, 'no expiry': { exp: undefined }, 'from the future': { iat: now / 1000 + 120 }, 'no id': { sub: undefined }, 'an empty id': { sub: '' },
  })) ok(!(await v(more)), `refused: ${what}`);
  ok(!(await v({}, pair.privateKey, { alg: 'none', kid: 'k1' })) && !(await v({}, pair.privateKey, { alg: 'HS256', kid: 'k1' })), 'only RS256 is accepted');
  ok(!(await v({}, pair.privateKey, { alg: 'RS256', kid: 'k2' })) && !(await v({}, pair.privateKey, { alg: 'RS256' })), 'an unknown or missing key id is refused');
  const t = (await sign(pair.privateKey, claims(now))).split('.');
  ok(!(await verifyIdToken(`${t[0]}.${part(claims(now, { sub: '999' }))}.${t[2]}`, keys, CLIENT, 'n', now)), 'a changed statement is refused');
  for (const junk of ['', '.', '..', 'a.b.c', `${t[0]}.${t[1]}.`, `${t.join('.')}.x`]) ok(!(await verifyIdToken(junk, keys, CLIENT, 'n', now)), `junk is refused: ${junk.slice(0, 12)}`);
  ok(!(await verifyIdToken(await sign(pair.privateKey, claims(now, { nonce: '' })), keys, CLIENT, '', now)), 'an empty nonce never matches');
}

console.log('the way to Google');
{
  const secret = random(), u = new URL(await signInUrl(CLIENT, 'https://skylinemap.app', secret)), q = u.searchParams;
  ok(u.origin === 'https://accounts.google.com' && q.get('client_id') === CLIENT, 'goes to Google with our client id');
  ok(q.get('scope') === 'openid', 'asks for no name, picture or email address');
  ok(q.get('redirect_uri') === 'https://skylinemap.app/account/return' && q.get('response_mode') === 'form_post', 'the answer is posted, so it never appears in an address');
  ok(!u.href.includes(secret) && q.get('state') === (await hash('state', secret)) && q.get('nonce') === (await hash('nonce', secret)) && q.get('state') !== q.get('nonce'), 'the cookie\'s secret itself is not sent');
  ok(cookie(`a=1; __Host-login=${secret}; b=2`, '__Host-login') === secret, 'a cookie is found among others');
  ok(!cookie(`x__Host-login=${secret}`, '__Host-login') && !cookie('__Host-login=short', '__Host-login') && !cookie(null, '__Host-login'), 'other or malformed cookies are ignored');
}

console.log('nicknames');
for (const [raw, name] of [['  Mina   Kim ', 'Mina Kim'], ['서울시장', '서울시장'], ['Градо-строитель', 'Градо-строитель'], ['城市规划师', '城市规划师'], ['ＡＢＣ', 'ABC'], ['é2', 'é2']]) ok(nickname(raw)?.name === name, `accepted: ${raw}`);
for (const raw of ['', 'a', ' a ', 'a'.repeat(21), '..', '- -', '<b>x</b>', 'a\nb', 'a\u202eb', 'a\u200bb', 'x😀', 'Admin', 'a.d.m.i.n', 'Skyline Map', '운영자', null, 42, { a: 1 }, 'e\u0316\u0317\u0318\u0319', 'x'.repeat(5000)]) ok(!nickname(raw), `refused: ${JSON.stringify(raw)?.slice(0, 30)}`);
ok(nickname('Mina Kim')!.key === nickname('MINA_KIM')!.key, 'letter case, spaces and punctuation don\'t make a name different');

console.log('accounts and sessions');
{
  const db = new DatabaseSync(':memory:');
  const s = new AccountStore((q, ...v) => { const st = db.prepare(q); return st.all(...v) as Record<string, unknown>[]; });
  const t = 1_800_000_000_000, count = (table: string) => (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
  s.signIn('g1', 's1', t); s.signIn('g1', 's2', t + 1); s.signIn('g2', 's3', t);
  ok(s.who('s1', t)?.id === s.who('s2', t)?.id && s.who('s1', t)?.id !== s.who('s3', t)?.id, 'the same Google user gets the same account, another gets another');
  ok(s.who('s1', t)!.name === null && s.who('nope', t) === null, 'no nickname yet; an unknown session is nobody');
  ok(!JSON.stringify(s.who('s1', t)).includes('g1'), 'Google\'s id is not handed out');
  ok(s.rename('s1', 'Mina Kim', t) === 'ok' && s.who('s2', t)!.name === 'Mina Kim', 'a nickname belongs to the account, not the session');
  ok(s.rename('s3', 'mina-kim', t) === 'taken' && s.who('s3', t)!.name === null, 'a taken nickname is refused');
  ok(s.rename('s1', 'MINA KIM', t) === 'ok', 'one\'s own nickname can be written differently');
  ok(s.rename('s1', '<x>', t) === 'invalid' && s.rename('nope', 'Someone', t) === 'signed-out', 'bad names and strangers are refused');
  s.signOut('s1');
  ok(!s.who('s1', t) && s.who('s2', t), 'signing out ends one session only');
  ok(s.who('s2', t + SESSION_MS) && !s.who('s2', t + 1 + SESSION_MS), 'a session ends after its time');
  ok(!s.remove('nope', t) && s.remove('s2', t) && !s.who('s2', t), 'an account can be deleted by its owner');
  ok(count('account') === 1 && count('session') === 1, 'nothing of a deleted account stays');
  ok(s.rename('s3', 'Mina Kim', t) === 'ok', 'the nickname of a deleted account is free again');
  for (let i = 0; i < SESSIONS + 3; i++) s.signIn('g3', `m${i}`, t + i);
  ok(!s.who('m2', t) && s.who('m3', t) && s.who(`m${SESSIONS + 2}`, t), 'the oldest devices are signed out past the limit');
  s.signIn('g4', 'late', t + 2 * SESSION_MS);
  ok(count('session') === 1, 'old sessions are cleared away');
}

console.log('the switch');
{
  // the build, the worker and the privacy page have to be opened together
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8'), config = readFileSync('wrangler.relay.jsonc', 'utf8'), privacy = readFileSync('privacy.html', 'utf8');
  const on = [/VITE_ACCOUNTS: '1'/.test(deploy), /VITE_ACCOUNTS=1/.test(readFileSync('package.json', 'utf8').match(/"deploy":.*/)![0]), /^\s*"vars": \{ "GOOGLE_CLIENT_ID"/m.test(config), privacy.includes('__Host-session')];
  ok(on.every((x) => x === on[0]), `accounts are opened everywhere or nowhere (deploy workflow, npm run deploy, worker, privacy page: ${on.join(', ')})`);
  ok(!/GOOGLE_AUTH|GOOGLE_KEYS/.test(config), 'the stand-in for Google is never configured in production');
}

/** against `wrangler dev`: real cookies, database and rate limit; Google is the small server below */
async function live(base: string) {
  console.log(`\nworker at ${base}`);
  const google = createServer((_, res) => { res.setHeader('Cache-Control', 'max-age=60'); res.end(JSON.stringify({ keys })); });
  await new Promise<void>((r) => google.listen(8795, '127.0.0.1', r));
  const get = (p: string, c = '') => fetch(base + p, { redirect: 'manual', headers: { Cookie: c } });
  const post = (p: string, c = '', body?: BodyInit, origin = base) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { Cookie: c, Origin: origin }, body });
  const jar = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(name + '='));
  const value = (c?: string) => c?.split(';')[0] ?? '';
  const signIn = async (sub: string, spoil: { state?: string; nonce?: string; cookie?: string } = {}) => {
    const r = await get('/account/login'), q = new URL(r.headers.get('Location')!).searchParams, now = Date.now();
    const id_token = await sign(pair.privateKey, claims(now, { sub, nonce: spoil.nonce ?? q.get('nonce') }));
    return post('/account/return', spoil.cookie ?? value(jar(r, '__Host-login')), new URLSearchParams({ state: spoil.state ?? q.get('state')!, id_token }), 'https://accounts.google.com');
  };
  try {
    const l = await get('/account/login'), lc = jar(l, '__Host-login') ?? '';
    ok(l.status === 302 && /Secure; HttpOnly; SameSite=None/.test(lc) && /Max-Age=600/.test(lc), 'signing in starts with a short-lived cookie');
    const me = await get('/account/me');
    ok(me.status === 200 && (await me.json()).signedIn === false && me.headers.get('Cache-Control') === 'no-store', 'a visitor is not signed in');
    const sub = `live-${Date.now()}`, r = await signIn(sub), sc = jar(r, '__Host-session') ?? '', s = value(sc);
    ok(r.status === 200 && /Secure; HttpOnly; SameSite=Lax/.test(sc) && /Max-Age=0/.test(jar(r, '__Host-login') ?? ''), 'a genuine answer signs in and uses up the first cookie');
    ok(/script-src 'nonce-/.test(r.headers.get('Content-Security-Policy') ?? ''), 'the last page runs only its own script');
    for (const [what, spoil] of Object.entries({ 'another state': { state: random() }, 'another nonce': { nonce: random() }, 'another browser': { cookie: `__Host-login=${random()}` }, 'no cookie': { cookie: '' } })) {
      const b = await signIn(sub, spoil); ok(b.status === 400 && !jar(b, '__Host-session'), `an answer with ${what} doesn't sign in`);
    }
    ok(JSON.stringify(await (await get('/account/me', s)).json()) === '{"signedIn":true,"name":null}', 'signed in, without a nickname');
    const name = `T${Date.now().toString(36)}`;
    ok((await post('/account/name', s, JSON.stringify({ name }), 'https://evil.example')).status === 403, 'another site can\'t change anything');
    ok((await (await post('/account/name', s, JSON.stringify({ name }))).json()).name === name, 'the nickname is kept');
    ok((await post('/account/name', s, 'not json')).status === 400 && (await post('/account/name', s, JSON.stringify({ name: 'x'.repeat(2000) }))).status === 400, 'junk is refused');
    const o = value(jar(await signIn(sub + 'b'), '__Host-session'));
    ok((await post('/account/name', o, JSON.stringify({ name: name.toLowerCase() }))).status === 409, 'someone else\'s nickname is taken');
    ok((await post('/account/logout', o)).status === 200 && (await (await get('/account/me', o)).json()).signedIn === false, 'signed out: the old cookie is worth nothing');
    ok((await get('/account/delete', s)).status === 405 && (await get('/account/nothing')).status === 404, 'other methods and addresses are refused');
    ok((await post('/account/delete', s)).status === 200 && (await post('/account/delete', s)).status === 401, 'a deleted account is gone');
    ok((await get('/')).status === 200, 'the map is still served');
  } finally { google.close(); }
}
if (process.env.ACCOUNT_URL) await live(process.env.ACCOUNT_URL);

if (failures) { console.error(`\n${failures} account check(s) failed`); process.exit(1); }
console.log('account checks passed');
