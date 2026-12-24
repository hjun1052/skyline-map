// Finds the installed game, the subscribed Workshop assets and the player's own assets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inBlocks, type Disk } from './disk';
import type { Folders } from './library';

export const nodeDisk: Disk = {
  list(dir) { try { return fs.readdirSync(dir); } catch { return []; } },
  open(file) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st?.isFile() ? inBlocks(file, st.size, (at, n) => {
      const fd = fs.openSync(file, 'r'), b = new Uint8Array(n);
      try { for (let got = 0; got < n;) { const k = fs.readSync(fd, b, got, n - got, at + got); if (!k) throw new Error('file ends early'); got += k; } } finally { fs.closeSync(fd); }
      return b;
    }) : null;
  },
};

const APP = '255710';
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** the Data folder of an install: inside the app bundle on a Mac, next to the program elsewhere */
function dataIn(install: string): string | null {
  for (const p of [install, path.join(install, 'Cities.app/Contents/Resources/Data'), path.join(install, 'Contents/Resources/Data'), path.join(install, 'Cities_Data')])
    if (fs.existsSync(path.join(p, 'resources.assets'))) return p;
  return null;
}

/** every Steam library: the main folder and those listed in libraryfolders.vdf */
function steamLibraries(): string[] {
  const home = os.homedir(), env = process.env;
  const roots = process.platform === 'darwin' ? [path.join(home, 'Library/Application Support/Steam')]
    : process.platform === 'win32' ? [path.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam'), path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Steam'), ...'CDEFGH'.split('').flatMap((d) => [`${d}:\\Steam`, `${d}:\\SteamLibrary`])]
    : [path.join(home, '.local/share/Steam'), path.join(home, '.steam/steam'), path.join(home, '.var/app/com.valvesoftware.Steam/.local/share/Steam')];
  const out = new Set<string>();
  for (const r of roots) {
    if (!isDir(path.join(r, 'steamapps'))) continue;
    out.add(r);
    try { for (const m of fs.readFileSync(path.join(r, 'steamapps/libraryfolders.vdf'), 'utf8').matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)) out.add(m[1].replace(/\\\\/g, '\\')); } catch { /* only one library */ }
  }
  return [...out];
}

/** game: a folder given by hand (the install or its Data folder), otherwise Steam's libraries are searched */
export function findFolders(game?: string): Folders | null {
  const libs = steamLibraries();
  const data = game ? dataIn(path.resolve(game)) : libs.map((l) => dataIn(path.join(l, 'steamapps/common/Cities_Skylines'))).find((d) => d) ?? null;
  if (!data) return null;
  const home = os.homedir();
  const user = process.platform === 'darwin' ? path.join(home, 'Library/Application Support') : process.platform === 'win32' ? process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local') : path.join(home, '.local/share');
  const addons = path.join(user, 'Colossal Order/Cities_Skylines/Addons/Assets');
  return { game: data, workshop: libs.map((l) => path.join(l, 'steamapps/workshop/content', APP)).find(isDir) ?? null, addons: isDir(addons) ? addons : null };
}
