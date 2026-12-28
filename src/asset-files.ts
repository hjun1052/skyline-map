// What the player's own files say of a road or building type that src/asset-names.json doesn't have, for opening a save as a
// map (savemap.ts): the asset itself, from the Workshop or the game's asset editor, and what the Ploppable RICO mod makes of
// a building. A package is opened only when a type of it is asked for, and only its list and that one object are read.
import { text, type Disk } from '../local/disk';
import { Package } from '../local/package';
import type { Fields } from '../local/unity';
import { unescapeXml } from './parse';
import { RICO_FILE } from './street/folder';

export interface AssetFiles {
  net(name: string): { icls: string; halfWidth: number; lanes: Fields[] } | null;
  building(name: string): { icls: string } | null;
  /** service and subservice as the mod's settings name them, and the level from 1 */
  rico(name: string): { kind: string; level: number } | null;
}

/** the mod's settings name a building with or without its item's number and the ending the game gives it */
const plain = (name: string) => name.replace(/^\d+\./, '').replace(/_Data$/, '');
/** null: the mod is told to leave this building alone */
function readRico(disk: Disk, file: string): Map<string, { kind: string; level: number } | null> {
  const out: ReturnType<typeof readRico> = new Map(), f = disk.open(file);
  if (!f || f.size > 4e6) return out;
  for (const [, tag] of text(f.read(0, f.size)).matchAll(/<Building\s([^>]*)>/g)) {
    const a = new Map([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], unescapeXml(m[2])])), name = a.get('name');
    if (name) out.set(plain(name), a.get('enable-rico') === 'false' ? null : { kind: `${a.get('service') ?? ''}/${a.get('sub-service') || 'none'}`, level: +(a.get('level') ?? 1) || 1 });
  }
  return out;
}

export function assetFiles(disk: Disk): AssetFiles {
  const packs = new Map<string, Package[]>(), settings = new Map<string, ReturnType<typeof readRico>>();
  const open = (dir: string) => disk.list(dir).filter((f) => /\.crp$/i.test(f)).flatMap((f) => { try { return [new Package(disk, `${dir}/${f}`)]; } catch { return []; /* damaged, or not an asset */ } });
  let own: Package[] | undefined;
  const packages = (id: string) => {
    let p = packs.get(id);
    if (!p) packs.set(id, p = /^\d+$/.test(id) ? open(`workshop/${id}`) : (own ??= open('addons')).filter((x) => x.name === id));
    return p;
  };
  const info = (name: string, type: string): Fields | null => {
    const dot = name.indexOf('.');
    if (dot < 1) return null;
    for (const pack of packages(name.slice(0, dot))) try {
      const e = pack.entries.find((x) => x.type === 1 && x.name === name.slice(dot + 1)), found = e && pack.object({ checksum: e.checksum }).components.find((c) => c.type === type);
      if (found?.fields) return found.fields;
    } catch { /* this one can't be read: estimated like one that isn't there */ }
    return null;
  };
  const rico = (file: string) => { let s = settings.get(file); if (!s) settings.set(file, s = readRico(disk, file)); return s; };
  return {
    net(name) {
      const f = info(name, 'NetInfo');
      return f && typeof f.m_class === 'string' && f.m_class && Number.isFinite(f.m_halfWidth) && Array.isArray(f.m_lanes) ? { icls: f.m_class, halfWidth: f.m_halfWidth, lanes: f.m_lanes } : null;
    },
    building(name) { const f = info(name, 'BuildingInfo'); return f && typeof f.m_class === 'string' && f.m_class ? { icls: f.m_class } : null; },
    rico(name) {
      const id = /^(\d+)\./.exec(name)?.[1];
      if (!id && !/_Data$/.test(name)) return null;
      const mine = rico('rico/LocalRICOSettings.xml').get(plain(name)); // the player's word goes before the author's
      return mine !== undefined ? mine : (id ? rico(`workshop/${id}/${RICO_FILE}`).get(plain(name)) : undefined) ?? null;
    },
  };
}
