// Where the game, its Workshop items, the exported maps and the saves are on this computer. Nothing is read but Steam's own list of its libraries.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GAME = '255710', is = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** a folder with something in it */
export const some = (p) => is(p) && fs.readdirSync(p).length > 0;

/** where Steam is installed */
export function steamDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Steam');
  if (process.platform !== 'win32') return path.join(os.homedir(), '.local', 'share', 'Steam');
  try {
    const said = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const at = /SteamPath\s+REG_SZ\s+(.+)/.exec(said)?.[1].trim();
    if (at) return path.normalize(at);
  } catch { /* not in the registry: the usual place */ }
  return path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam');
}
/** where the game keeps saves and one's own assets */
export function ownDir() {
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.platform === 'win32' ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local') : path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Colossal Order', 'Cities_Skylines');
}

/** every Steam library: games can be on another disk */
export function libraries(steam) {
  let list = '';
  try { list = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8'); } catch { /* only the one */ }
  return [...new Set([steam, ...[...list.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => path.normalize(m[1].replace(/\\(.)/g, '$1')))])];
}

/** `all`: every folder the page can use. `fresh`: those among them that the game writes to while it runs. `game`: where the export folders appear */
export function folders(steam = steamDir(), own = ownDir()) {
  const lib = libraries(steam).map((l) => path.join(l, 'steamapps')).find((l) => is(path.join(l, 'common', 'Cities_Skylines')));
  const game = lib && path.join(lib, 'common', 'Cities_Skylines');
  const fresh = [...(game ? ['CSLMapView', 'CSLModernMap'].map((m) => path.join(game, m)) : []), path.join(own, 'Saves')].filter(is);
  return { game, fresh, all: [...(game ? [game, path.join(lib, 'workshop', 'content', GAME)] : []), path.join(own, 'Saves'), path.join(own, 'Addons')].filter(some) };
}
