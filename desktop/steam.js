// Where the game, its Workshop items, the exported maps and the saves are on this computer. Nothing is read but Steam's own list of its libraries.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GAME = '255710', is = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** a folder with a file in it, however deep. Not one that may not be read */
export const some = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).some((e) => !e.name.startsWith('.') && (e.isDirectory() ? some(path.join(p, e.name)) : true)); } catch { return false; } };

/** where Windows' registry says Steam is. The code page is set first: otherwise letters outside the system's own come back broken */
export function registered(key = 'HKCU\\Software\\Valve\\Steam') {
  try {
    const said = execFileSync('cmd', ['/d', '/s', '/c', `chcp 65001>nul & reg query ${key} /v SteamPath`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const at = /SteamPath\s+REG_SZ\s+(.+)/.exec(said)?.[1].trim();
    return at && path.normalize(at);
  } catch { return undefined; /* not there */ }
}
/** where Steam is installed */
export function steamDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Steam');
  if (process.platform !== 'win32') return path.join(os.homedir(), '.local', 'share', 'Steam');
  const at = registered();
  if (at && is(at)) return at;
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

/**
 * `all`: every folder the page can use. `fresh`: those among them that the game writes to while it runs. `games`: the game's folder in each
 * library, the installed one first: when it is moved to another disk, the exports stay behind in a folder of the same name.
 */
export function folders(steam = steamDir(), own = ownDir()) {
  const lib = (game) => path.join(game, '..', '..'), data = (game) => ['Cities_Data', path.join('Cities.app', 'Contents', 'Resources', 'Data')].some((d) => fs.existsSync(path.join(game, d, 'resources.assets')));
  const found = libraries(steam).map((l) => path.join(l, 'steamapps', 'common', 'Cities_Skylines')).filter(is), game = found.find(data) ?? found[0];
  const games = game ? [game, ...found.filter((g) => g !== game)] : [], exports = games.flatMap((g) => ['CSLMapView', 'CSLModernMap'].map((m) => path.join(g, m)));
  return {
    games, fresh: [...exports, path.join(own, 'Saves')].filter(is),
    all: [...games.slice(0, 1), ...exports.slice(2), ...(game ? [path.join(lib(game), 'workshop', 'content', GAME)] : []), path.join(own, 'Saves'), path.join(own, 'Addons')].filter(some),
  };
}
