// Accounts: Google's signed statement, nicknames, sessions and the switch that keeps them off.
//   npm run check:account
// and the same requests against a running worker (docs/accounts.md has the wrangler command):
//   ACCOUNT_URL=http://localhost:8797 npm run check:account
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { AccountStore, TERMS, PICK_MS, SESSIONS, SESSION_MS, cookie, hash, looks, nickname, random, signInUrl, verifyIdToken, type Jwk } from '../worker/account-core';
import { b64 } from '../worker/room-core';
import { letter, sendMails, stopPage, type Due } from '../worker/mail';
import { endpoint, keyOf, note, ring, statement } from '../worker/push';
import type { News } from '../worker/talk-core';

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
  ok((await v({}))?.sub === '1234567890', 'a genuine statement gives the person\'s id');
  ok((await v({ iss: 'accounts.google.com' }))?.sub === '1234567890', 'Google\'s other issuer name is accepted');
  ok(!(await v({}, stranger.privateKey)), 'signed by someone else');
  const address = async (email: unknown, email_verified: unknown = true) => (await v({ email, email_verified }))!.email;
  ok((await v({}))!.email === null && (await address('mina.kim+maps@example.com')) === 'mina.kim+maps@example.com' && (await address('a@b.c', false)) === null && (await address('a@b.c', 'true')) === null, 'an address only when Google knows it is theirs');
  for (const bad of [5, '', 'mina', 'a@b@c', 'a b@c.d', 'a@c.d\nBcc: x@y.z', '<a@c.d>', 'a@c.d,e@f.g', `${'x'.repeat(65)}@c.d`]) ok((await address(bad)) === null, `no address: ${JSON.stringify(bad).slice(0, 30)}`);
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
  ok(new URL(await signInUrl(CLIENT, 'https://skylinemap.app', secret, undefined, true)).searchParams.get('scope') === 'openid email', 'but for the address of whoever switches mail on');
  ok(q.get('redirect_uri') === 'https://skylinemap.app/account/return' && q.get('response_mode') === 'form_post', 'the answer is posted, so it never appears in an address');
  ok(!u.href.includes(secret) && q.get('state') === (await hash('state', secret)) && q.get('nonce') === (await hash('nonce', secret)) && q.get('state') !== q.get('nonce'), 'the cookie\'s secret itself is not sent');
  ok(cookie(`a=1; __Host-login=${secret}; b=2`, '__Host-login') === secret, 'a cookie is found among others');
  ok(!cookie(`x__Host-login=${secret}`, '__Host-login') && !cookie('__Host-login=short', '__Host-login') && !cookie(null, '__Host-login'), 'other or malformed cookies are ignored');
}

console.log('nicknames');
for (const [raw, name] of [['  Mina   Kim ', 'Mina Kim'], ['서울시장', '서울시장'], ['Градо-строитель', 'Градо-строитель'], ['城市规划师', '城市规划师'], ['ＡＢＣ', 'ABC'], ['é2', 'é2']]) ok(nickname(raw)?.name === name, `accepted: ${raw}`);
for (const raw of ['', 'a', ' a ', 'a'.repeat(21), '..', '- -', '<b>x</b>', 'a\nb', 'a\u202eb', 'a\u200bb', 'x😀', 'Admin', 'a.d.m.i.n', 'Skyline Map', 'Skyline Map Support', 'Google Security', 'Admin 1', 'Official', '운영자', null, 42, { a: 1 }, 'e\u0316\u0317\u0318\u0319', 'Mina\ufe0f', 'admin\ufe0f', 'Mi\u034fna', '\u3164\u3164', '\u115f\u1160', 'Mina\u{e0100}', 'x'.repeat(5000)]) ok(!nickname(raw), `refused: ${JSON.stringify(raw)?.slice(0, 30)}`);
ok(nickname('Mina Kim')!.key === nickname('MINA_KIM')!.key, 'letter case, spaces and punctuation don\'t make a name different');

for (const raw of ['Admin Team', 'The Mods', 'SkyIine Map', 'Skyl1ne Map', 'Аdmin', 'Ádmin', 'Mayor', '시장', '시장님', 'Owner', 'Skyline Team', 'Site Admin 2', 'M0derator', 'ΑDΜΙΝ', 'Gооgle', 'Adrnin', 'Мэр']) ok(!nickname(raw), `claims to be someone: ${raw}`);
for (const raw of ['Modesta', 'Steam Fan', 'Mina 10', 'Skyline Fan', 'Hostel', 'Владимир', '서울시장', 'Modern City', 'Badminton', 'Teamwork', 'Mayor Kim', 'たかし', 'สมชาย']) ok(nickname(raw), `an honest name: ${raw}`);
ok(looks('Mina') === looks('Мinа') && looks('hjun1O52') === looks('hjunl052') && looks('각') !== looks('가') && looks('が') !== looks('か') && looks('สม') !== looks('สิม'), 'look-alikes are one name; other scripts keep their marks');
{ // a database from before names were compared by their looks
  const db = new DatabaseSync(':memory:'), sql = (q: string, ...v: (string | number | null)[]) => db.prepare(q).all(...v) as Record<string, unknown>[];
  db.exec("CREATE TABLE account (id TEXT PRIMARY KEY, google TEXT NOT NULL UNIQUE, name TEXT, name_key TEXT UNIQUE, created INTEGER NOT NULL); INSERT INTO account VALUES ('a', 'g', 'Mina', 'mina', 1), ('b', 'h', NULL, NULL, 1)");
  new AccountStore(sql); const s = new AccountStore(sql); s.signIn('h', 'x', 2);
  ok(s.rename('x', 'Міna', 3, true) === 'taken' && s.rename('x', 'Joon', 3, true) === 'ok' && sql('SELECT looks FROM account WHERE id = ?', 'a')[0].looks === looks('Mina'), 'names given before count too');
}
console.log('terms');
{ // somebody who had a nickname before there were terms
  const db = new DatabaseSync(':memory:'), sql = (q: string, ...v: (string | number | null)[]) => db.prepare(q).all(...v) as Record<string, unknown>[], s = new AccountStore(sql), now = 1_800_000_000_000;
  s.signIn('g', 'x', now); s.signIn('h', 'y', now); const id = s.who('x', now)!.id;
  ok(s.rename('x', 'Mina', now) === 'terms' && s.rename('x', 'Mina', now, true) === 'ok' && s.who('x', now)!.name === 'Mina' && s.was(id) === null, 'a nickname comes with agreeing');
  ok(s.rename('x', 'Mina K', now + 5) === 'ok' && sql('SELECT terms, agreed FROM account WHERE id = ?', id).every((r) => r.terms === TERMS && r.agreed === now), 'once; which terms and when is kept');
  sql('UPDATE account SET terms = 0');
  ok(s.who('x', now)!.name === null && s.was(id) === 'Mina K' && s.rename('x', 'Other', now) === 'terms' && s.was(id) === 'Mina K', 'older terms: treated as without a nickname, which is remembered');
  ok(s.rename('y', 'Mina K', now, true) === 'taken' && s.rename('x', 'Mina K', now, true) === 'ok' && s.who('x', now)!.name === 'Mina K', 'nobody else gets it meanwhile, and it is back after agreeing');
}
console.log('accounts and sessions');
{
  const db = new DatabaseSync(':memory:');
  const s = new AccountStore((q, ...v) => { const st = db.prepare(q); return st.all(...v) as Record<string, unknown>[]; });
  const t = 1_800_000_000_000, count = (table: string) => (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
  s.signIn('g1', 's1', t); s.signIn('g1', 's2', t + 1); s.signIn('g2', 's3', t);
  ok(s.who('s1', t)?.id === s.who('s2', t)?.id && s.who('s1', t)?.id !== s.who('s3', t)?.id, 'the same Google user gets the same account, another gets another');
  ok(s.who('s1', t)!.name === null && s.who('nope', t) === null, 'no nickname yet; an unknown session is nobody');
  ok(!JSON.stringify(s.who('s1', t)).includes('g1'), 'Google\'s id is not handed out');
  ok(s.rename('s1', 'Mina Kim', t, true) === 'ok' && s.who('s2', t)!.name === 'Mina Kim', 'a nickname belongs to the account, not the session');
  ok(s.rename('s3', 'mina-kim', t, true) === 'taken' && s.who('s3', t)!.name === null, 'a taken nickname is refused');
  ok(s.rename('s3', 'Mіnа Kіm', t, true) === 'taken' && s.rename('s3', 'M1na K1m', t, true) === 'taken', 'nor one that looks the same');
 
  ok(s.rename('s1', 'MINA KIM', t, true) === 'ok', 'one\'s own nickname can be written differently');
  ok(s.rename('s1', '<x>', t, true) === 'invalid' && s.rename('nope', 'Someone', t, true) === 'signed-out', 'bad names and strangers are refused');
  s.signOut('s1');
  ok(!s.who('s1', t) && s.who('s2', t), 'signing out ends one session only');
  ok(s.who('s2', t + SESSION_MS) && !s.who('s2', t + 1 + SESSION_MS), 'a session ends after its time');
  ok(!s.remove('nope', t) && s.remove('s2', t) && !s.who('s2', t), 'an account can be deleted by its owner');
  ok(count('account') === 1 && count('session') === 1, 'nothing of a deleted account stays');
  ok(s.rename('s3', 'Mina Kim', t, true) === 'ok', 'the nickname of a deleted account is free again');
  for (let i = 0; i < SESSIONS + 3; i++) s.signIn('g3', `m${i}`, t + i);
  ok(!s.who('m2', t) && s.who('m3', t) && s.who(`m${SESSIONS + 2}`, t), 'the oldest devices are signed out past the limit');
  // the desktop app's: a code first, that becomes the session
  s.signIn('g3', 'code', t + 50, PICK_MS);
  ok(s.who('code', t + 50) && s.pick('code', 'app', t + 51) && s.who('app', t + 50 + SESSION_MS)?.id === s.who(`m${SESSIONS + 2}`, t)?.id, 'a code becomes a session, also with the most devices signed in');
  ok(!s.pick('code', 'app2', t + 52) && !s.who('app2', t + 52) && !s.who('code', t + 52), 'once only');
  s.signIn('g3', 'code', t + 60, PICK_MS);
  ok(!s.pick('code', 'app2', t + 60 + PICK_MS) && !s.who('app2', t + 60), 'and not late');
  s.signIn('g4', 'late', t + 2 * SESSION_MS);
  ok(count('session') === 1, 'old sessions are cleared away');
}

console.log('mail');
{
  const due = (more: Partial<Due> = {}): Due => ({ account: 'a1', mail: 'mina@example.com', lang: 'en', stop: 's'.repeat(43), comments: '2', likes: 3, votes: 0, updates: 0, city: 'Port <b> & "Co"', before: 1, turn: 1, claimed: 2, ...more });
  const m = letter(due()), url = `https://skylinemap.app/account/stop?t=${'s'.repeat(43)}&l=en`;
  ok(m.subject === 'New reactions to Port <b> & "Co"' && m.html.includes('Port &lt;b&gt; &amp; &quot;Co&quot;') && !m.html.includes('<b>') && m.text.includes('Comments and replies: 2\nLikes: 3\n') && m.text.includes(url), 'how many comments and likes, the city\'s name made safe, and how to stop it');
  ok(m.headers['List-Unsubscribe'] === `<${url}>` && m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && m.to === 'mina@example.com', 'mail programs can stop it too');
  const ko = letter(due({ lang: 'ko', city: null, comments: '0', likes: 1 })); ok(/[가-힣]/.test(ko.subject) && ko.text.includes('좋아요 1개') && !ko.text.includes('댓글과') && !/\{\w+\}/.test(ko.html), 'in the language they chose, without what there is none of');
  ok(letter(due({ lang: 'ko', comments: '0', likes: 0, votes: 4 })).text.includes('투표 참여 4명') && !m.text.includes('Votes'), 'votes, when there are any');
  { const u = letter(due({ comments: '0', likes: 0, updates: 2, city: null })); ok(u.subject === 'Cities you like have been updated' && u.text.includes('Updated cities you like: 2') && !u.text.includes('Likes:') && letter(due({ updates: 1, city: null })).subject === 'New reactions on Skyline Map', 'cities they like that were updated'); }
  ok(letter(due({ city: '$& {n}' })).subject === 'New reactions to $& {n}', 'a name is only a name');
  const run = async (fails: Record<string, string>) => {
    const log: string[] = [], error = console.error; console.error = (...a) => { log.push('error:' + a.join()); };
    const book = { next: async (d: Due | null) => { const x = 'abc'['abc'.indexOf(d?.account ?? '-') + 1]; return x ? due({ account: x, mail: x + '@x.y' }) : null; }, back: async (d: Due) => { log.push('back:' + d.account); }, unmail: async (x: string) => { log.push('off:' + x); } };
    const n = await sendMails(book, { send: async (x) => { const code = fails[x.to[0]]; if (code) throw Object.assign(new Error(`to ${x.to}`), { code }); log.push(x.to[0]); } });
    console.error = error; return `${n} ${log.join(' ')}`;
  };
  ok((await run({})) === '3 a b c', 'everybody gets theirs');
  ok((await run({ a: 'E_RECIPIENT_SUPPRESSED', b: 'E_DELIVERY_FAILED' })) === '1 error:mail,E_RECIPIENT_SUPPRESSED off:a error:mail,E_DELIVERY_FAILED back:b c', 'an address that refuses is dropped, one that fails today is tried again, and no address is logged');
  ok((await run({ a: 'E_INTERNAL_SERVER_ERROR' })) === '2 error:mail,E_INTERNAL_SERVER_ERROR back:a b c' && (await run({ a: 'E_X', b: 'E_X', c: 'E_X' })) === '0 error:mail,E_X back:a error:mail,E_X back:b error:mail,E_X back:c', 'one that fails for another reason doesn\'t cost the others theirs');
  ok((await run({ b: 'E_DAILY_LIMIT_EXCEEDED' })) === '1 a error:mail,E_DAILY_LIMIT_EXCEEDED back:b', 'when the day\'s mails are used up, the rest wait');
  const page = async (q: string, stopped: boolean | null = null) => { const r = stopPage(new URL('https://x/account/stop?' + q), stopped); return { t: await r.text(), h: r.headers }; };
  ok((await page('l=ko')).t.includes('<form method="post">') && !(await page('l=ko', true)).t.includes('<form') && !(await page('l=en', false)).t.includes('deleted') && (await page('l=<script>')).t.includes('lang="en"') && /default-src 'none'/.test((await page('')).h.get('Content-Security-Policy')!), 'the page with the button, and after it');
}

console.log('notifications from the browser');
{
  for (const [url, good] of [['https://fcm.googleapis.com/fcm/send/abc:123', true], ['https://jmt17.google.com/fcm/send/abc:123', true], ['https://www.google.com/fcm/send/abc:123', false], ['https://updates.push.services.mozilla.com/wpush/v2/x', true], ['https://web.push.apple.com/Q', true], ['https://wns2-by3p.notify.windows.com/w/?token=a', true],
    ['http://fcm.googleapis.com/x', false], ['https://fcm.googleapis.com.evil.example/x', false], ['https://evil.example/fcm.googleapis.com', false], ['https://fcm.googleapis.com:8443/x', false], ['https://a@fcm.googleapis.com/x', false], ['https://xpush.apple.com/x', false], ['https://127.0.0.1/', false], ['https://web.push.apple.com/' + 'x'.repeat(1000), false], [5, false]] as const) ok((endpoint(url) !== null) === good, `${good ? 'a' : 'no'} browser's address: ${String(url).slice(0, 50)}`);
  const ec = { name: 'ECDSA', namedCurve: 'P-256' }, made = await crypto.subtle.generateKey(ec, true, ['sign', 'verify']), key = keyOf(JSON.stringify(await crypto.subtle.exportKey('jwk', made.privateKey)))!;
  const un = (x: string) => Buffer.from(x, 'base64url'), at = Date.now(), [, h, p, sig, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(await statement(key, 'https://web.push.apple.com/abc', at))!, says = JSON.parse(String(un(p)));
  ok(await crypto.subtle.verify({ ...ec, hash: 'SHA-256' }, await crypto.subtle.importKey('raw', un(k), ec, false, ['verify']), un(sig), Buffer.from(`${h}.${p}`)) && says.aud === 'https://web.push.apple.com' && says.exp - at / 1000 < 86_400 && /^https:/.test(says.sub), 'signed for one service and for less than a day');
  ok([undefined, '', 'x', '{}', JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA', d: 'AA' })].every((x) => keyOf(x) === null), 'without a proper key there are none');
  const F = 'https://fcm.googleapis.com/', rung: RequestInit[] = [], error = console.error, log: string[] = []; console.error = (...a) => { log.push(a.join()); };
  const { gone, reached } = await ring([F + 'a', F + 'gone', F + 'lost', F + 'down'], key, (async (u: string, i: RequestInit) => { rung.push(i); if (u.endsWith('down')) throw new Error(u); return new Response(null, { status: u.endsWith('gone') ? 410 : u.endsWith('lost') ? 500 : 201 }); }) as typeof fetch);
  console.error = error; ok(gone.join() === F + 'gone' && reached.join() === F + 'a' && rung.length === 4 && rung.every((i) => i.body === undefined && i.redirect === 'manual') && log.length === 2 && !log.join().includes('/'), 'nothing in them, those that are gone are known, no address is logged');
  const n = (more: object) => ({ kind: 'comment', city: 'abcdefghij', name: '$& {n}', at: 1, fresh: true, by: 'Bo', text: 'hi', comment: 7, ...more }) as News;
  ok(JSON.stringify(note([n({})], 'en')) === JSON.stringify({ title: 'Bo commented on $& {n}', body: 'hi', url: '/c/abcdefghij?comment=7' }) && note([n({}), n({})], 'ko').body === 'hi\n외 1개' && note([n({}), n({})], 'ko').url === '/?news' && note([], 'ru').url === '/?news', 'the newest one, and how many more');
  for (const lang of ['en', 'ko', 'ru', 'zh'] as const) for (const kind of ['comment', 'reply', 'city-liked', 'liked', 'loved', 'voted', 'updated'] as const) { const x = note([n({ kind, name: 'Q', n: 3 })], lang).title; ok(x.includes('Q') && !/[{}]|undefined/.test(x), `${lang} ${kind}`); }
}

console.log('the switch');
{
  // the build, the worker and the privacy page have to be opened together
  const deploy = readFileSync('.github/workflows/deploy.yml', 'utf8'), config = readFileSync('wrangler.relay.jsonc', 'utf8'), privacy = readFileSync('privacy.html', 'utf8');
  const on = [/VITE_ACCOUNTS: '1'/.test(deploy), /VITE_ACCOUNTS=1/.test(readFileSync('package.json', 'utf8').match(/"deploy":.*/)![0]), /^\s*"vars": \{ "GOOGLE_CLIENT_ID"/m.test(config), privacy.includes('__Host-session'), /^\s*"r2_buckets"/m.test(config)];
  ok(on.every((x) => x === on[0]), `accounts are opened everywhere or nowhere (deploy workflow, npm run deploy, worker, privacy page, file store: ${on.join(', ')})`);
  ok(!/GOOGLE_AUTH|GOOGLE_KEYS/.test(config), 'the stand-in for Google is never configured in production');
  // mail: something to send with, a time to do it, and a privacy page that says so
  const mail = [/^\s*"send_email"/m.test(config), /^\s*"triggers"/m.test(config), privacy.includes('id="mail"')];
  ok(mail.every((x) => x === mail[0]), `mail is switched on everywhere or nowhere (worker, daily run, privacy page: ${mail.join(', ')})`);
  ok(privacy.includes('id="push"') && /self\.addEventListener\('push'/.test(readFileSync('public/sw.js', 'utf8')) && !/'fetch'/.test(readFileSync('public/sw.js', 'utf8')), 'the privacy page speaks of notifications, and no request goes through their script');
}

/** every request, answered by `send`; Google is the small server below */
const google = createServer((req, res) => { res.setHeader('Cache-Control', 'max-age=60'); res.end(req.url === '/broken' ? '{}' : JSON.stringify({ keys })); });
const PORT = 8795;
async function requests(base: string, send: typeof fetch) {
  const get = (p: string, c = '') => send(base + p, { redirect: 'manual', headers: { Cookie: c } });
  const post = (p: string, c = '', body?: BodyInit, origin = base) => send(base + p, { method: 'POST', redirect: 'manual', headers: { Cookie: c, Origin: origin }, body });
  const jar = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(name + '='));
  const value = (c?: string) => c?.split(';')[0] ?? '';
  const signIn = async (sub: string, spoil: { state?: string; nonce?: string; cookie?: string } = {}, how = '') => {
    const r = await get('/account/login' + how), q = new URL(r.headers.get('Location')!).searchParams, now = Date.now();
    const id_token = await sign(pair.privateKey, claims(now, { sub, nonce: spoil.nonce ?? q.get('nonce') }));
    return post('/account/return', spoil.cookie ?? value(jar(r, '__Host-login')), new URLSearchParams({ state: spoil.state ?? q.get('state')!, id_token }), 'https://accounts.google.com');
  };
  {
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
    ok(JSON.stringify(await (await get('/account/me', s)).json()) === '{"signedIn":true,"name":null,"news":0}', 'signed in, without a nickname');
    const name = `T${Date.now().toString(36)}`;
    for (const agrees of [undefined, false, 1, 'true']) ok((await post('/account/name', s, JSON.stringify({ name, agrees }))).status === 403, `no nickname without agreeing to the terms (${agrees})`);
    ok((await post('/account/name', s, JSON.stringify({ name, agrees: true }), 'https://evil.example')).status === 403, 'another site can\'t change anything');
    ok((await (await post('/account/name', s, JSON.stringify({ name, agrees: true }))).json()).name === name, 'the nickname is kept');
    ok((await post('/account/name', s, 'not json')).status === 400 && (await post('/account/name', s, JSON.stringify({ name: 'x'.repeat(2000), agrees: true }))).status === 400, 'junk is refused');
    const o = value(jar(await signIn(sub + 'b'), '__Host-session'));
    ok((await post('/account/name', o, JSON.stringify({ name: name.toLowerCase(), agrees: true }))).status === 409, 'someone else\'s nickname is taken');
    ok((await post('/account/logout', o)).status === 200 && (await (await get('/account/me', o)).json()).signedIn === false, 'signed out: the old cookie is worth nothing');
    { // the desktop app: the browser brings a code to it, and the session is for whoever has the secret
      const secret = random(), how = `?app=${await hash('app', secret)}&port=50123`, r = await signIn(sub, {}, how), page = await r.text();
      const code = /location\.replace\('http:\/\/127\.0\.0\.1:50123\/\?code=([\w-]{43})'\)/.exec(page)?.[1] ?? '';
      const come = (body: object, origin = base) => post('/account/app', '', JSON.stringify(body), origin);
      ok(r.status === 200 && code && !jar(r, '__Host-session') && !page.includes('postMessage'), 'for the app the browser gets a code to bring, and isn\'t signed in itself');
      ok((await (await get('/account/me', `__Host-session=${code}`)).json()).signedIn === false, 'the code alone is no session');
      ok((await come({ code, secret: random() })).status === 401 && (await come({ code: random(), secret })).status === 401 && (await come({ code })).status === 400 && (await come({ code, secret }, 'https://evil.example')).status === 403, 'nor with another secret, or from another site');
      const got = await come({ code, secret }), c = jar(got, '__Host-session') ?? '';
      ok(got.status === 200 && /Secure; HttpOnly; SameSite=Lax/.test(c) && (await (await get('/account/me', value(c))).json()).name === name, 'the app gets the session of the same account');
      ok((await come({ code, secret })).status === 401, 'a code works once');
      ok(/code='/.test(await (await signIn(sub, { state: random() }, how)).text()), 'when it didn\'t work, the app is told');
      for (const bad of ['?app=x&port=50123', `${how}0`, '?port=50123', how.replace(/&.*/, ''), `${how.replace(/50123/, '80')}`, `${how.replace(/50123/, "5012'")}`]) ok((await get('/account/login' + bad)).status === 400, `refused: ${bad.slice(-14)}`);
    }
    ok((await get('/account/delete', s)).status === 405 && (await get('/account/nothing')).status === 404, 'other methods and addresses are refused');
    ok((await post('/account/delete', s)).status === 200 && (await post('/account/delete', s)).status === 401, 'a deleted account is gone');
  }
}
/** a genuine answer from Google, ready to be posted */
async function answer(send: typeof fetch, base: string, sub: string): Promise<RequestInit> {
  const r = await send(base + '/account/login', { redirect: 'manual' }), q = new URL(r.headers.get('Location')!).searchParams;
  const id_token = await sign(pair.privateKey, claims(Date.now(), { sub, nonce: q.get('nonce') }));
  return { method: 'POST', headers: { Cookie: r.headers.getSetCookie()[0].split(';')[0], Origin: 'https://accounts.google.com' }, body: new URLSearchParams({ state: q.get('state')!, id_token }) };
}
await new Promise<void>((r) => google.listen(PORT, '127.0.0.1', r));
try {
  console.log('requests');
  // the worker's own code, with a stand-in for the one Cloudflare module it imports
  registerHooks({ resolve: (s, c, next) => (s === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true } : next(s, c)) });
  // by a name TypeScript doesn't follow: the worker has a type check of its own (npx tsc -p worker)
  const file = '../worker/account';
  const { account, Accounts } = (await import(file)) as { account: (req: Request, env: object, url: URL) => Promise<Response>; Accounts: new (ctx: object, env: object) => object };
  const db = new DatabaseSync(':memory:');
  const exec = (q: string, ...v: (string | number | null)[]) => { const rows = db.prepare(q).all(...v); return { toArray: () => rows }; };
  const store = new Accounts({ storage: { sql: { exec }, setAlarm: async () => {} } }, {});
  const env = { GOOGLE_CLIENT_ID: CLIENT, GOOGLE_KEYS: `http://127.0.0.1:${PORT}/`, ACCOUNTS: { idFromName: () => '', get: () => store } };
  // a browser always says how long its body is
  const worker = (more: object = {}) => ((url: string, init: RequestInit) => {
    const headers = new Headers(init.headers); headers.set('Content-Length', String(init.body ? new TextEncoder().encode(String(init.body)).length : 0));
    return account(new Request(url, { ...init, headers }), { ...env, ...more }, new URL(url));
  }) as typeof fetch;
  const base = 'http://localhost';
  const failed = async (what: string, r: Response, status: number) => ok(r.status === status && /postMessage\(false\)/.test(await r.text()), `${what}: the window says so and closes`);

  // a useless answer from Google must not be remembered: the requests after it still work
  const bad = worker({ GOOGLE_KEYS: `http://127.0.0.1:${PORT}/broken` });
  const log = console.error, expected: unknown[] = []; // the troubles below are made on purpose; the worker logs them
  const quiet = async (f: () => Promise<void>) => { console.error = (...a) => void (String(a[0]).startsWith('/account/') ? expected.push(a) : log(...a)); try { await f(); } finally { console.error = log; } };
  await quiet(async () => { await failed('a useless answer about Google\'s keys', await bad(base + '/account/return', await answer(bad, base, 'x')), 503); });
  await requests(base, worker());

  { // notifications: a browser of somebody signed in, rung for comments and by the daily run
    const secret = JSON.stringify(await crypto.subtle.exportKey('jwk', (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])).privateKey));
    let busy: Promise<unknown> = Promise.resolve(), rung: string[] = [], dead = '', down = false; const real = globalThis.fetch;
    type Store = { ringAll(): Promise<number>; say(s: string, id: string, text: string, p: undefined, note: boolean, client: string, to: number | null): Promise<string>; next(l: null): { account: string } | null };
    const EMAIL = { send: async () => {} }, own = new DatabaseSync(':memory:'), run = (q: string, ...v: (string | number | null)[]) => { const rows = own.prepare(q).all(...v); return { toArray: () => rows }; };
    const bells = new Accounts({ storage: { sql: { exec: run }, setAlarm: async () => {} }, waitUntil: (p: Promise<unknown>) => { busy = p; } }, { VAPID_KEY: secret, EMAIL }) as Store, on = worker({ ACCOUNTS: { idFromName: () => '', get: () => bells } });
    const come = async (sub: string, name: string) => { const c = (await on(base + '/account/return', await answer(on, base, sub))).headers.getSetCookie().find((x) => x.startsWith('__Host-session='))!.split(';')[0]; await on(base + '/account/name', { method: 'POST', headers: { Cookie: c, Origin: base }, body: JSON.stringify({ name, agrees: true }) }); return c; };
    const push = (c: string, body: object, origin = base) => on(base + '/account/push', { method: 'POST', headers: { Cookie: c, Origin: origin }, body: JSON.stringify(body) }), get = async (c: string, what: string) => (await on(`${base}/account/${what}`, { headers: { Cookie: c } })).json();
    const E = (x: string) => 'https://fcm.googleapis.com/fcm/send/' + x, count = () => own.prepare('SELECT COUNT(*) AS n FROM push').get()!.n, key = (c: string) => hash('session', c.split('=')[1]), id = (name: string) => own.prepare('SELECT id FROM account WHERE name = ?').get(name)!.id as string;
    const mia = await come('p1', 'Mia'), ned = await come('p2', 'Ned'), city = 'abcdefghij', t0 = Date.now() - 86_400_000;
    globalThis.fetch = (async (u: string | Request, i?: RequestInit) => { const to = String(u); if (!to.startsWith('https://fcm')) return real(u, i); rung.push(to.slice(36)); return new Response(null, { status: down ? 503 : to.endsWith(dead) && dead ? 410 : 201 }); }) as typeof fetch;
    try {
      ok(!('push' in (await (await worker()(base + '/account/me', { headers: {} })).json())) && (await get(mia, 'me')).push.on === null && (await get(mia, 'me')).push.any === false, 'off at first');
      ok((await push(mia, { endpoint: 'https://evil.example/', lang: 'ko' })).status === 400 && (await push(mia, { endpoint: E('m') })).status === 400 && (await push(mia, { endpoint: E('m'), lang: 'ko' }, 'https://evil.example')).status === 403 && (await push('', { endpoint: E('m'), lang: 'ko' })).status === 401 && count() === 0, 'only our own page, signed in, with a browser\'s address');
      ok((await (await push(mia, { endpoint: E('m'), lang: 'ko' })).json()).push.on === 'ko' && (await get(ned, 'me')).push.on === null, 'on, in this browser');
      run('INSERT INTO city (id, account, name, rev, size, picture, created, updated, listed) VALUES (?, ?, ?, ?, 1, 0, ?, ?, 1)', city, id('Mia'), 'Newtown', 'r', t0, t0);
      const later = () => new Promise((r) => setTimeout(r, 3)); // two things in the same millisecond have no order
      const say = async (c: string, text: string, to: number | null = null) => { await later(); rung = []; ok(await bells.say(await key(c), city, text, undefined, false, 'x', to) === 'ok', text); await busy; return rung.join(); };
      ok(await say(ned, 'hello') === 'm', 'rung for a comment'); ok(await say(ned, 'again') === '', 'not twice in a short time'); ok(await say(mia, 'mine') === '', 'nor for one\'s own');
      const n = await get(mia, 'note'); ok(n.title === 'Ned님이 Newtown에 댓글을 남겼어요' && n.body === 'again\n외 1개' && n.url === '/?news' && (await on(base + '/account/note', {})).status === 401, 'the browser asks what it is about');
      await push(ned, { endpoint: E('n'), lang: 'en' }); const first = own.prepare("SELECT id FROM comment WHERE text = 'hello'").get()!.id as number; ok(await say(mia, 'thanks', first) === 'n', 'an answer rings for whoever asked');
      const daily = async () => { await later(); rung = []; const n = await bells.ringAll(); return `${n} ${rung.sort().join()}`; };
      ok(await daily() === '1 m' && await daily() === '0 ', 'the daily run rings for the comment that came too soon after another, and for nothing twice');
      const ago = (ms: number) => { run('UPDATE account SET told = told - ?, daily = daily - ?, seen = 0', ms, ms); run('UPDATE comment SET at = at - 5000'); };
      ago(5000); run('INSERT INTO liked (city, account, at) VALUES (?, ?, ?)', city, id('Ned'), Date.now() - 1000); ok(await daily() === '1 m' && await daily() === '0 ', 'but of a like, once');
      { // the service is down for a while
        const ages = () => JSON.stringify(own.prepare('SELECT id, told, daily FROM account').all()); down = true;
        run('UPDATE account SET told = 0'); const zero = ages(); ok(await say(ned, 'lost') === 'm' && ages() === zero, 'a comment nobody could be told of counts as not told');
        ago(5000); const before = ages(); ok(await daily() === '0 m,n' && ages() === before, 'nor does the daily run that reached nobody'); down = false; ok(await daily() === '2 m,n' && await daily() === '0 ', 'and the next one makes up for it, once');
      }
      ago(60_000); run('UPDATE city SET updated = ?', Date.now() - 500); ok((await daily()).endsWith('m,n') && (await get(ned, 'note')).title.includes('has been updated'), 'and of a newer map');
      run("UPDATE account SET mail = 'mia@x.y', lang = 'ko', stop = 's', mailed = 0, seen = 0 WHERE name = 'Mia'"); ok(bells.next(null) === null, 'no mail besides'); await push(mia, {}); ok((await get(mia, 'me')).push.on === null && bells.next(null)?.account === id('Mia'), 'off: the mail is back');
      dead = 'n'; ago(60_000); run('UPDATE city SET updated = ?', Date.now() - 100); await daily(); ok(count() === 0, 'a browser that is gone is forgotten'); dead = '';
      await push(mia, { endpoint: E('m'), lang: 'ko' }); await push(ned, { endpoint: E('m'), lang: 'ru' }); ok(count() === 1 && (await get(mia, 'me')).push.on === null, 'one browser belongs to whoever signed in there last');
      await on(base + '/account/logout', { method: 'POST', headers: { Cookie: ned, Origin: base } }); ok(count() === 0, 'signed out, it is silent');
      await push(mia, { endpoint: E('m'), lang: 'ko' }); await on(base + '/account/delete', { method: 'POST', headers: { Cookie: mia, Origin: base } }); ok(count() === 0, 'nothing is left of a deleted account');
    } finally { globalThis.fetch = real; }
  }
  { // mail: switched on by somebody signed in, through Google, and off again
    const EMAIL = { send: async () => {} }, cookieOf = (r: Response, n: string) => r.headers.getSetCookie().find((c) => c.startsWith(n + '='))?.split(';')[0] ?? '';
    const withMail = new Accounts({ storage: { sql: { exec }, setAlarm: async () => {} } }, { EMAIL }), on = worker({ EMAIL, ACCOUNTS: { idFromName: () => '', get: () => withMail } });
    const s = cookieOf(await on(base + '/account/return', await answer(on, base, 'mail-1')), '__Host-session');
    const me = async () => (await on(base + '/account/me', { headers: { Cookie: s } })).json() as Promise<{ mail?: string | null }>;
    const ask = (how: string, c = s) => on(base + '/account/login' + how, { redirect: 'manual', headers: { Cookie: c } });
    const back = async (r: Response, more: object) => {
      const q = new URL(r.headers.get('Location')!).searchParams, id_token = await sign(pair.privateKey, claims(Date.now(), { nonce: q.get('nonce'), ...more }));
      return on(base + '/account/return', { method: 'POST', headers: { Cookie: cookieOf(r, '__Host-login'), Origin: 'https://accounts.google.com' }, body: new URLSearchParams({ state: q.get('state')!, id_token }) });
    };
    const post = (path: string, c = '', origin?: string) => on(base + path, { method: 'POST', headers: { Cookie: c, ...(origin && { Origin: origin }) } }), row = () => db.prepare("SELECT mail, lang, stop FROM account WHERE google = 'mail-1'").get() as { mail: string | null; lang: string | null; stop: string | null };
    ok(!('mail' in (await (await worker()(base + '/account/me', { headers: { Cookie: s } })).json())) && (await me()).mail === null, 'offered only where mail can be sent, and off at first');
    ok((await worker()(base + '/account/login?mail=ko', { headers: { Cookie: s } })).status === 400 && (await ask('?mail=ko', '')).status === 400 && (await ask('?mail=xx')).status === 400 && (await ask('?mail=')).status === 400, 'only for somebody signed in, in a language there is');
    const q = await ask('?mail=ko'); ok(q.status === 302 && new URL(q.headers.get('Location')!).searchParams.get('scope') === 'openid email', 'Google is asked for the address');
    const no = await back(await ask('?mail=ko'), { sub: 'mail-1', email: 'mina@example.com', email_verified: false }); ok(no.status === 400 && (await me()).mail === null, 'not with an address that may be somebody else\'s');
    const people = () => db.prepare('SELECT COUNT(*) AS n FROM account').get()!.n, before = people();
    const yes = await back(q, { sub: 'another-google-account', email: 'mina@example.com', email_verified: true });
    ok(yes.status === 200 && !cookieOf(yes, '__Host-session') && (await me()).mail === 'mina@example.com' && row().lang === 'ko' && people() === before, 'the address goes to the account that asked, whichever Google account it is of; nobody is signed in or made by it');
    const secret = row().stop!;
    ok((await on(`${base}/account/stop?t=${secret}&l=ko`, {})).status === 200 && row().mail === 'mina@example.com', 'opening the link changes nothing: programs open links too');
    ok((await post(`/account/stop?t=${random()}`)).status === 404 && row().mail === 'mina@example.com' && (await post(`/account/stop?t=${secret}`, '', 'https://mail.example')).status === 200 && row().mail === null, 'its button stops the mails and deletes the address, from anywhere, with the right secret only');
    await back(await ask('?mail=en'), { email: 'mina@example.com', email_verified: true }); ok(row().mail && (await post('/account/mail', s, 'https://evil.example')).status === 403 && row().mail && row().stop === secret, 'on again; no other site switches it off, and the link of an old mail still does');
    ok(((await (await post('/account/mail', s, base)).json()) as { mail: null }).mail === null && row().mail === null && row().lang === null, 'off: the address is gone');
    await back(await ask('?mail=en'), { email: 'mina@example.com', email_verified: true }); await post('/account/delete', s, base); ok(!JSON.stringify(db.prepare('SELECT * FROM account').all()).includes('mina@example.com'), 'it goes with the account');
    const gone = await back(q, { email: 'mina@example.com', email_verified: true }); ok(gone.status === 400, 'nothing for an account that is gone');
  }

  const down = { ACCOUNTS: { idFromName: () => '', get: () => new Proxy({}, { get: () => async () => { throw new Error('overloaded'); } }) } };
  const sent = await answer(worker(), base, 'y'), busy = worker(down), slow = worker({ ACCOUNT_LIMIT: { limit: async () => ({ success: false }) } });
  await quiet(async () => {
  await failed('the database is down', await busy(base + '/account/return', sent), 503);
  await failed('too many attempts, on the way back', await slow(base + '/account/return', sent), 429);
  await failed('too many attempts, on the way to Google', await slow(base + '/account/login', {}), 429);
  const turned = await slow(base + `/account/login?app=${random()}&port=50123`, {});
  ok(turned.status === 429 && /127\.0\.0\.1:50123\/\?code='/.test(await turned.text()), 'too many attempts from the app: it is told');
  ok((await busy(base + '/account/me', { headers: { Cookie: `__Host-session=${random()}` } })).status === 503, 'the database is down: the map is told, nobody is signed out');
  });
  ok(expected.length === 3, 'troubles are logged');
  ok((await worker({ GOOGLE_CLIENT_ID: undefined })(base + '/account/login', {})).status === 503, 'switched off: refused');

  if (process.env.ACCOUNT_URL) { console.log(`requests to ${process.env.ACCOUNT_URL}`); await requests(process.env.ACCOUNT_URL, fetch); ok((await fetch(process.env.ACCOUNT_URL)).status === 200, 'the map is still served'); }
} finally { google.close(); }

if (failures) { console.error(`\n${failures} account check(s) failed`); process.exit(1); }
console.log('account checks passed');
