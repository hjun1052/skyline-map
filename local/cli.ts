// npm run local: serves the built app from this computer together with the player's own game models, so the street
// view can show them. Listens on the loopback address only and reads the game's folders without changing them.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { findFolders } from './folders';
import { localHandler } from './handler';

const { values } = parseArgs({ options: { game: { type: 'string' }, port: { type: 'string', default: '5178' }, 'no-open': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
if (values.help) {
  console.log('Skyline Atlas with your own game models\n\n  npm run local -- [--game <Cities_Skylines folder>] [--port 5178] [--no-open]');
  process.exit(0);
}
const root = path.join(import.meta.dirname, '../dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('The app is not built yet. Run: npm run build'); process.exit(1); }
const folders = findFolders(values.game);
if (!folders) { console.error(values.game ? `No Cities: Skylines data in ${values.game}` : 'Cities: Skylines was not found in your Steam libraries. Point to it with --game <folder>.'); process.exit(1); }
console.log(`Game:     ${folders.game}\nWorkshop: ${folders.workshop ?? 'none found'}`);

const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp', woff2: 'font/woff2', wasm: 'application/wasm', ico: 'image/x-icon', txt: 'text/plain', xml: 'application/xml', webmanifest: 'application/manifest+json', mp4: 'video/mp4' };
const local = localHandler(() => folders);
const port = Number(values.port);
const server = http.createServer((req, res) => local(req, res, () => {
  let name: string;
  try { name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  const file = path.join(root, name.endsWith('/') ? `${name}index.html` : name);
  const hit = [file, `${file}.html`].find((f) => f.startsWith(root + path.sep) && fs.statSync(f, { throwIfNoEntry: false })?.isFile());
  if (!hit) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(hit).slice(1)] ?? 'application/octet-stream', 'Content-Length': fs.statSync(hit).size });
  fs.createReadStream(hit).pipe(res);
}));
server.on('error', (e: NodeJS.ErrnoException) => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port.` : e.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}/`;
  console.log(`\nOpen ${url}  (Ctrl+C stops it)`);
  if (values['no-open']) return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
});
