// PropManager and TreeManager sections: the props and trees placed on the map itself (the ones that belong to a
// building or a road come from that asset instead). Mirrors PropManager.Data.Deserialize (acs/PropManager.cs:100) and
// TreeManager.Data.Deserialize (acs/TreeManager.cs:79); neither changed its columns between the supported formats.
import { SaveError, section, type SaveData } from './reader';
import type { SaveNet } from './net';
import type { SaveBuildings } from './buildings';
import type { Cars } from './vehicles';

/** PropManager.MAX_PROP_COUNT / TreeManager.MAX_TREE_COUNT */
const PROPS = 65536, TREES = 262144;
/** PropInstance.Position: the saved short is a 65536th of the 17,280 m map */
const CELL = 17280 / 65536;
/** Created without Deleted, Hidden (0x4) or, for props, Blocked (0x40: something was built over it) */
const CREATED = 1, GONE = 2 | 4;

/** rows are only the instances that are in use; id keeps the game's slot, which seeds the size and colour it picks */
export interface Placed { id: Uint32Array; prefab: Uint16Array; names: (string | null)[]; x: Float32Array; z: Float32Array; angle: Float32Array | null }

function read(sd: SaveData, name: 'PropManager' | 'TreeManager', count: number, angles: boolean): Placed {
  const sec = section(sd, name);
  if (!sec) throw new SaveError('corrupt', `no ${name} section`);
  const { s } = sec;
  const flags = s.eaU16(count - 1), ids: number[] = [];
  for (let i = 0; i < flags.length; i++) if (flags[i]) ids.push(i + 1);
  const n = ids.length, prefab = s.eaU16(n), names: (string | null)[] = [];
  for (let k = s.u16(); k > 0; k--) names.push(s.ustr());
  const x = s.eaI16(n), z = s.eaI16(n), a = angles ? s.eaU16(n) : null;
  const keep: number[] = [];
  for (let k = 0; k < n; k++) { const f = flags[ids[k] - 1]; if (f & CREATED && !(f & GONE) && !(angles ? f & 0x40 : (f & 0xf00) === 0)) keep.push(k); }
  return {
    id: Uint32Array.from(keep, (k) => ids[k]), prefab: Uint16Array.from(keep, (k) => prefab[k]), names,
    x: Float32Array.from(keep, (k) => x[k] * CELL), z: Float32Array.from(keep, (k) => z[k] * CELL),
    angle: a && Float32Array.from(keep, (k) => a[k] * Math.PI / 32768),
  };
}

export const readProps = (sd: SaveData) => read(sd, 'PropManager', PROPS, true);
export const readTrees = (sd: SaveData) => read(sd, 'TreeManager', TREES, false);

/** what the street view builds its scene from: the save's own placement of everything, unmatched objects included */
export interface Scenery { environment: string; gameDate: string | null; leftHand: boolean; net: SaveNet; buildings: SaveBuildings; props: Placed; trees: Placed; /** null when this save's vehicles can't be read */ cars: Cars | null; /** the colours of transit lines that have one of their own, #rrggbb by id */ lineColours: Map<number, string>; /** SaveGrids.soil */ soil: Uint8Array | null }
export const sceneryOf = (sd: SaveData, net: SaveNet, buildings: SaveBuildings, cars: Cars | null = null, lineColours = new Map<number, string>(), soil: Uint8Array | null = null): Scenery =>
  ({ environment: sd.environment, gameDate: sd.gameDate, leftHand: sd.leftHandTraffic, net, buildings, props: readProps(sd), trees: readTrees(sd), cars, lineColours, soil });
