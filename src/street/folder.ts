// Finds the game, its Workshop items, the player's own assets, saves and the maps exported from the game in the folder that was dropped or chosen: Steam's, its
// steamapps, the game's own, or one further in, and on a Mac "Application Support", which has them all. Only the known places are looked into, never other games.
import { inBlocks, type Disk } from '../../local/disk';
import { MOM } from '../../local/mom';
import { ASSET_SAVE_META, readCrp, readSaveMeta } from '../sim/reader';

/** the files the models are read from, named game/…, workshop/<item>/… and addons/…, the settings of the Ploppable RICO mod in rico/…, exported maps, named maps/…, and saves, named saves/… */
export type Found = Map<string, File>;

const BETWEEN = ['', 'common/', 'steamapps/', 'steamapps/common/', 'Steam/steamapps/', 'Steam/steamapps/common/'];
const GAME = BETWEEN.flatMap((b) => [b, `${b}Cities_Skylines/`]).flatMap((b) => ['', 'Contents/Resources/Data', 'Cities.app/Contents/Resources/Data', 'Cities_Data'].map((d) => b + d));
const ITEMS = ['', 'content/', 'workshop/content/', 'steamapps/workshop/content/', 'Steam/steamapps/workshop/content/'].map((b) => `${b}255710`);
const OWN = ['', 'Cities_Skylines/', 'Colossal Order/Cities_Skylines/'];
/** CSLMapView and CSLModernMap write beside the game */
const MAPS = ['CSLMapView', 'CSLModernMap'], EXPORT = /\.(cslmap|cmm)(\.gz)?$/i;
const CRP = /\.crp$/i;
/** beside the game: the player's own settings for the Ploppable RICO mod */
const RICO_OWN = 'LocalRICOSettings.xml';
/** in a Workshop item's folder: its author's settings for the mod */
export const RICO_FILE = 'PloppableRICODefinition.xml';
/** of what was found, the files that say what a road or building type is (asset-files.ts) */
export const isAssetFile = (path: string) => /^(workshop|addons|rico)\/.*\.(crp|xml)$/i.test(path);

const isDir = (e: FileSystemEntry): e is FileSystemDirectoryEntry => e.isDirectory;
const folder = (d: FileSystemDirectoryEntry, path: string) => path ? new Promise<FileSystemDirectoryEntry | null>((ok) => d.getDirectory(path.replace(/\/$/, ''), {}, (e) => ok(e as FileSystemDirectoryEntry), () => ok(null))) : Promise.resolve(d);
async function inside(d: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const r = d.createReader(), out: FileSystemEntry[] = [];
  for (;;) { const l = await new Promise<FileSystemEntry[]>((ok, no) => r.readEntries(ok, no)); if (!l.length) return out; out.push(...l); }
}
/** the files of a folder that `want` names, and of the folders in it when `deep`; one that can't be opened is left out */
async function take(out: Found, d: FileSystemDirectoryEntry, as: string, want: (name: string) => boolean, deep = false): Promise<void> {
  await Promise.all((await inside(d).catch(() => [])).map(async (e) => {
    if (isDir(e)) { if (deep) await take(out, e, `${as}/${e.name}`, want, true); }
    else if (want(e.name)) { const f = await new Promise<File | null>((ok) => (e as FileSystemFileEntry).file(ok, () => ok(null))); if (f) out.set(`${as}/${e.name}`, f); }
  }));
}
const first = async <X>(paths: string[], look: (path: string) => Promise<X | null>): Promise<X | null> => { for (const p of paths) { const x = await look(p); if (x) return x; } return null; };

/** dropped folders; the entries have to be taken from the drop before anything is awaited */
export async function findIn(dropped: FileSystemEntry[]): Promise<Found> {
  const out: Found = new Map();
  for (const root of dropped.filter(isDir)) {
    const game = await first(GAME, async (p) => { const d = await folder(root, p); return d && await new Promise<FileSystemDirectoryEntry | null>((ok) => d.getFile('resources.assets', {}, () => ok(d), () => ok(null))); });
    // another game's data has the same file: one dropped by itself has to be told by its name
    if (game && /Cities_Skylines|Cities_Data|Cities\.app|^\/(Data$|Contents\/)/.test(game.fullPath)) await take(out, game, 'game', () => true);
    const items = root.name === '255710' ? root : await first(ITEMS, (p) => folder(root, p));
    if (items) await Promise.all((await inside(items)).filter(isDir).map((d) => take(out, d, `workshop/${d.name}`, d.name === MOM ? () => true : (n) => CRP.test(n) || n === RICO_FILE, d.name === MOM)));
    const own = root.name === 'Assets' ? root : await folder(root, root.name === 'Addons' ? 'Assets' : '-') ?? await first(OWN, (p) => folder(root, `${p}Addons/Assets`)), saves = root.name === 'Saves' ? root : await first(OWN, (p) => folder(root, `${p}Saves`));
    if (own) await take(out, own, 'addons', (n) => CRP.test(n), true);
    if (saves) await take(out, saves, 'saves', (n) => CRP.test(n));
    const beside = await first(BETWEEN.flatMap((b) => [b, `${b}Cities_Skylines/`]), async (p) => { const d = await folder(root, p); return d && await new Promise<FileSystemDirectoryEntry | null>((ok) => d.getFile(RICO_OWN, {}, () => ok(d), () => ok(null))); });
    if (beside) await take(out, beside, 'rico', (n) => n === RICO_OWN);
    for (const m of MAPS) { const d = root.name === m ? root : await first(BETWEEN.flatMap((b) => [`${b}${m}`, `${b}Cities_Skylines/${m}`]), (p) => folder(root, p)); if (d) await take(out, d, 'maps', (n) => EXPORT.test(n)); }
  }
  return out;
}

/** the same from a chosen folder, of which the browser lists every file */
export function pickFrom(files: Iterable<File>): Found {
  const out: Found = new Map();
  for (const f of files) {
    const path = f.webkitRelativePath, game = /(?:^|\/)(?:Cities_Data|Cities\.app\/Contents\/Resources\/Data)\/([^/]+)$|^Data\/([^/]+)$/.exec(path), item = /(?:^|\/)255710\/((\d+)\/(?:.*\/)?([^/]+))$/.exec(path), own = /(?:^|\/)(Addons\/Assets|Saves(?=\/[^/]+$))\/(.+)$/.exec(path) ?? /^(Assets)\/(.+)$/.exec(path);
    if (game) out.set(`game/${game[1] ?? game[2]}`, f);
    else if (item) { if (item[2] === MOM || ((CRP.test(item[3]) || item[3] === RICO_FILE) && item[1] === `${item[2]}/${item[3]}`)) out.set(`workshop/${item[1]}`, f); }
    else if (own && CRP.test(own[2])) out.set(`${own[1] === 'Saves' ? 'saves' : 'addons'}/${own[2]}`, f);
    else if (f.name === RICO_OWN) out.set(`rico/${f.name}`, f);
    else if (EXPORT.test(f.name) && MAPS.includes(path.split('/').at(-2)!)) out.set(`maps/${f.name}`, f);
  }
  return out;
}

/** takes the files under a name out of what was found */
export const apart = (found: Found, as: string): File[] => [...found].filter(([k]) => k.startsWith(as)).map(([k, f]) => { found.delete(k); return f; });

/** the city a save is of; only its first and last bytes are read */
export async function cityOf(save: File): Promise<string | undefined> {
  const bytes = async (at: number, n: number) => new Uint8Array(await save.slice(at, at + n).arrayBuffer());
  const e = readCrp(await bytes(0, 1 << 16)).entries.find((x) => x.type === ASSET_SAVE_META);
  return e && readSaveMeta(await bytes(e.offset, e.size), { ...e, offset: 0 }).cityName;
}
/** The save a map was exported with, or null. The mods export while the game saves: the two files are seconds apart */
export async function saveOf(saves: File[], city: string, exported: number): Promise<File | null> {
  const far = (f: File) => Math.abs(f.lastModified - exported);
  for (const f of saves.filter((x) => far(x) < 600_000).sort((a, b) => far(a) - far(b))) if ((await cityOf(f).catch(() => undefined))?.normalize() === city.normalize()) return f;
  return null;
}

/** what was found, for the readers in local/ */
export function diskOf(files: Found, read: (b: Blob) => ArrayBuffer): Disk {
  const dirs = new Map<string, Set<string>>();
  for (const path of files.keys()) {
    const l = path.split('/');
    for (let i = l.length - 1; i > 0; i--) { const d = l.slice(0, i).join('/'), names = dirs.get(d); if (names) names.add(l[i]); else dirs.set(d, new Set([l[i]])); }
  }
  return {
    list: (dir) => [...dirs.get(dir) ?? []],
    open(path) { const f = files.get(path); return f ? inBlocks(path, f.size, (at, n) => new Uint8Array(read(f.slice(at, at + n)))) : null; },
  };
}
