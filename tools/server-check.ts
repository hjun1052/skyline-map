// The site's own server in Cloudflare's own runtime (workerd, through miniflare): every request that writes something is sent once and has
// to be answered with 200, and so are the clean-up alarm and the daily mail. The other checks run the same code on Node's SQLite, which
// allows more than Cloudflare's: on 2026-12-30 they all passed while nobody could share a city for four hours.
import { readFileSync } from 'node:fs';
import { build } from 'vite';
import { convertV4MiniflareOptions, Miniflare, Response as Reply } from 'miniflare';
import { PHOTO } from '../worker/photo-core';

const ENTRY = '\0server-check', root = process.cwd(), config = readFileSync('wrangler.relay.jsonc', 'utf8');
// the real worker, and four doors of its own that the real one hasn't: signing in without Google, asking for mail, the alarm, the daily run
const entry = `
import site, { Accounts as Real, TransferRoom, RelayBudget } from '${root}/worker/index.ts';
import { hash } from '${root}/worker/account-core.ts';
export { TransferRoom, RelayBudget };
export class Accounts extends Real {
  clean() { return this.alarm(); }
  /** as if they had asked for mail the day before */
  waited() { this.ctx.storage.sql.exec('UPDATE account SET mailed = mailed - 86400000 WHERE mail IS NOT NULL'); }
}
export default { async fetch(req, env) {
  const url = new URL(req.url), store = env.ACCOUNTS.get(env.ACCOUNTS.idFromName('accounts')), who = url.searchParams.get('who');
  if (url.pathname === '/test/in') { const key = await hash('session', who.repeat(43)); await store.signIn(who, key); return Response.json(await store.rename(key, 'Mayor ' + who, true)); }
  if (url.pathname === '/test/mail') { await store.mail(await hash('session', who.repeat(43)), 'mayor@example.com', 'en'); await store.waited(); return Response.json('ok'); }
  if (url.pathname === '/test/alarm') { await store.clean(); return Response.json('ok'); }
  if (url.pathname === '/test/daily') { const sent = []; await site.scheduled(null, { ...env, EMAIL: { send: async (m) => { sent.push(m.subject); } } }); return Response.json(sent); }
  return site.fetch(req, env);
} };`;
const built = await build({ configFile: false, logLevel: 'error', plugins: [{ name: 'entry', enforce: 'pre', resolveId: (id) => (id === 'server-check' ? ENTRY : null), load: (id) => (id === ENTRY ? entry : null) }],
  build: { write: false, ssr: true, target: 'es2022', minify: false, rollupOptions: { input: 'server-check', external: [/^cloudflare:/], output: { format: 'es', codeSplitting: false } } }, ssr: { noExternal: true } });
const script = ([built].flat()[0] as { output: { code: string }[] }).output[0].code;

const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true, script, compatibilityDate: /"compatibility_date": "([\d-]+)"/.exec(config)![1],
  durableObjects: { ACCOUNTS: { className: 'Accounts', useSQLite: true }, ROOMS: { className: 'TransferRoom', useSQLite: true }, BUDGET: { className: 'RelayBudget', useSQLite: true } },
  r2Buckets: ['CITIES'], bindings: { GOOGLE_CLIENT_ID: 'test', RELAY_SECRET: 'test', OPENROUTER_KEY: 'test', OPENROUTER_URL: 'https://photo.test/' },
  // nothing leaves this computer; the only one asked is the photo check, which finds every picture fine
  outboundService: () => new Reply(JSON.stringify({ answers: { kind: { probabilities: { city_game: 1 } }, bad: { noul: 0 } } }), { headers: { 'Content-Type': 'application/json' } }),
}));

const SITE = 'https://skylinemap.app', tried = new Set<string>();
let bad = 0;
/** asks as `who` and says how it went. Whatever isn't a 200 fails the check */
async function ask(who: string, path: string, body?: object | FormData): Promise<any> {
  const q = body instanceof FormData ? new Response(body) : null, bytes = q ? Buffer.from(await q.arrayBuffer()) : body ? Buffer.from(JSON.stringify(body)) : undefined;
  const r = await mf.dispatchFetch(SITE + path, { method: body ? 'POST' : 'GET', body: bytes, headers: { Cookie: `__Host-session=${who.repeat(43)}`, Origin: SITE, 'CF-Connecting-IP': '192.0.2.1',
    ...(bytes && { 'Content-Type': q?.headers.get('Content-Type') ?? 'application/json', 'Content-Length': String(bytes.length) }) } });
  const text = await r.text();
  if (body) tried.add(path.split('/')[2]);
  if (r.status !== 200) bad++;
  console.log(r.status === 200 ? '  ✓' : '  ✗', path, r.status === 200 ? '' : `${r.status} ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return {}; }
}
const must = (c: unknown, what: string) => { if (!c) { bad++; console.log('  ✗', what); } };
const form = (o: Record<string, string | Blob>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const side = PHOTO.min, jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, side >> 8, side & 255, side >> 8, side & 255, 1, 1, 0x11, 0, 0xff, 0xd9])]), map = new Blob(['SKYCITY, as far as the server looks']);

try {
  for (const who of ['a', 'b', 'c']) must((await ask(who, `/test/in?who=${who}`)) === 'ok', `${who} signs in`);
  await mf.dispatchFetch(`${SITE}/test/mail?who=a`);
  // a shares a city, then a newer map of it; b answers it in every way there is
  const { id } = await ask('a', '/city/save', form({ name: 'Test', gallery: '1', buildings: '5', population: '10', file: map, picture: jpeg }));
  await ask('a', '/city/save', form({ id: String(id), name: 'Test', gallery: '1', file: map, picture: jpeg }));
  const { photo } = await ask('a', '/city/snap', form({ id: String(id), photo: jpeg }));
  await ask('a', '/city/caption', { photo: photo?.id, text: 'Harbour', place: null, cover: true });
  await ask('b', '/city/like', { id, on: true });
  await ask('b', '/city/say', { id, text: 'Nice' });
  const comment = (await ask('b', `/city/talk/${id}`)).comments?.[0]?.id;
  await ask('a', '/city/like', { comment, on: true }); await ask('a', '/city/say', { id, text: 'Thanks', to: comment });
  const { poll } = await ask('a', '/city/poll', { id, question: 'Where next?', options: [{ text: 'North' }, { text: 'South' }] });
  await ask('b', '/city/vote', { id, poll: poll?.id, option: 0 });
  await ask('c', '/city/report', { comment, reason: 'test' });
  const [card] = (await ask('b', '/city/gallery')).cities ?? [];
  must(card?.id === id && card?.last, 'the gallery shows the city with its latest comment');
  for (const path of [`/city/of/${id}`, '/city/gallery?new', '/city/gallery?q=test', '/city/gallery?by=Mayor%20a', '/city/liked', '/city/mine', '/account/me']) await ask('b', path);
  must((await ask('a', '/test/daily')).length === 1, 'the daily run sends the mayor one mail');
  await ask('a', '/city/news', {});
  // and takes everything back
  await ask('a', '/city/unpoll', { id }); await ask('b', '/city/like', { id, on: false }); await ask('b', '/city/delete', { comment }); await ask('a', '/city/delete', { photo: photo?.id });
  await ask('a', '/city/comments', { id, on: false }); await ask('a', '/city/list', { id, on: true }); await ask('a', '/city/rename', { id, name: 'Other' }); await ask('a', '/city/delete', { id });
  await ask('a', '/test/alarm');
  // only whoever runs the site may do these
  const ADMIN = ['settle', 'block', 'helper'], source = readFileSync('worker/city.ts', 'utf8'), posts = [...source.matchAll(/\['(\w+)', 'POST'\]/g)].map((m) => m[1]);
  const missing = posts.filter((p) => !tried.has(p) && !ADMIN.includes(p));
  must(posts.length > 10 && !missing.length, `never tried: ${missing.join(', ')}`);
} finally { await mf.dispose(); }
console.log(bad ? `server check FAILED (${bad})` : `server check passed in Cloudflare's runtime (not tried: what only the site's owner may do, notifications from the browser, Send to Phone)`);
process.exit(bad ? 1 : 0);
