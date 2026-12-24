// The /local/* routes: hands the player's own game models to the page open on the same computer. Read-only. A request
// can only name a prefab, or a key an earlier answer contained, never a file or a path.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Library, type Folders } from './library';
import type { Kind } from '../src/street/assets';

const KINDS = new Set<string>(['building', 'prop', 'tree', 'net', 'vehicle']);
/** only this computer's own names: another site pointing its domain here (DNS rebinding) is refused */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const MAX_BODY = 4 << 20;

export function localHandler(find: () => Folders | null) {
  let lib: Library | null | undefined;
  const library = () => { if (lib === undefined) { const f = find(); lib = f ? new Library(f) : null; } return lib; };
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/local/')) return next();
    const end = (status: number, body: string | Uint8Array, type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    const json = (v: unknown) => end(200, JSON.stringify(v), 'application/json');
    if (!LOCAL.test(req.headers.host ?? '')) return end(403, 'this server only answers on this computer');
    let L: Library | null;
    try { L = library(); } catch (e) { lib = null; console.error('Could not read the game files:', (e as Error).message); L = null; }
    if (url.pathname === '/local/info') return json(L ? L.info() : { game: false });
    if (!L) return end(404, 'game not found');
    if (url.pathname === '/local/ground') return json(L.ground(url.searchParams.get('theme') ?? ''));
    if (url.pathname.startsWith('/local/data/')) {
      try { const d = L.data(url.pathname.slice(12)); return d ? end(200, d, 'application/octet-stream') : end(404, 'unknown key'); } catch (e) { return end(422, (e as Error).message); }
    }
    if (url.pathname === '/local/prefabs' && req.method === 'POST') {
      const parts: Buffer[] = [];
      let size = 0;
      req.on('data', (b: Buffer) => { size += b.length; if (size > MAX_BODY) { end(413, 'too long'); req.destroy(); } else parts.push(b); });
      req.on('end', () => {
        let ask: unknown;
        try { ask = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return end(400, 'not JSON'); }
        if (!Array.isArray(ask)) return end(400, 'expected a list');
        json(ask.map((q) => { if (typeof q !== 'string') return null; const i = q.indexOf('/'), kind = q.slice(0, i); return KINDS.has(kind) ? L.prefab(kind as Kind, q.slice(i + 1)) : null; }));
      });
      return;
    }
    end(404, 'not found');
  };
}
