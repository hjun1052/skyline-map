// Which props and trees stand where. The game doesn't save them for buildings and roads: it rolls them again from the
// building's or lane's id each time it draws them, so the same dice give the same street (BuildingAI.RenderProps,
// NetLane.RenderInstance, PropInstance / TreeInstance.RenderInstance).
import type { Building, Kind, LaneItem, Prefab, Prop, Tree, Variation } from './assets';
import { at, INVERT, passes, tangent, type Roads } from './roads';

const MUL = 6364136223846793005n, ADD = 1442695040888963407n;
/** ColossalFramework.Math.Randomizer */
export class Dice {
  private seed: bigint;
  constructor(id: number) { this.seed = BigInt.asUintN(64, MUL * BigInt(id) + ADD); }
  /** 0 .. range-1 */
  roll(range: number): number { const r = Number(((this.seed >> 32n) * BigInt(range)) >> 32n); this.seed = BigInt.asUintN(64, MUL * this.seed + ADD); return r; }
}

/** one prop or tree on the ground; shade: a prop's colour 0-3 (-1 = its plain one), or a tree's brightness */
export interface Item { kind: 'prop' | 'tree'; name: string; x: number; y: number; z: number; angle: number; scale: number; shade: number }
export type Lookup = (kind: Kind, name: string) => Prefab | null | undefined;
type Height = (x: number, z: number) => number;

function vary<T extends Prop | Tree>(find: Lookup, kind: 'prop' | 'tree', name: string, dice: Dice): [string, T] | null {
  for (let depth = 0; depth < 5; depth++) {
    const p = find(kind, name) as T | null | undefined;
    if (!p) return null;
    if (!p.variations.length) return [name, p];
    let n = dice.roll(100), next: Variation | undefined;
    for (const v of p.variations) if ((n -= v.prob) < 0) { next = v; break; }
    if (!next || next.name === name) return [name, p];
    name = next.name;
  }
  return null;
}
const between = (dice: Dice, [lo, hi]: [number, number]) => lo + dice.roll(10000) * (hi - lo) * 0.0001;

function prop(find: Lookup, name: string, dice: Dice, x: number, y: number, z: number, angle: number): Item | null {
  const v = vary<Prop>(find, 'prop', name, dice);
  if (!v) return null;
  const scale = between(dice, v[1].scale);
  return { kind: 'prop', name: v[0], x, y, z, angle, scale, shade: v[1].varied ? dice.roll(4) : -1 };
}
function tree(find: Lookup, name: string, dice: Dice, x: number, y: number, z: number, road = false): Item | null {
  const v = vary<Tree>(find, 'tree', name, dice);
  if (!v) return null;
  const scale = between(dice, road && v[1].roadScale[0] > 0 ? v[1].roadScale : v[1].scale);
  return { kind: 'tree', name: v[0], x, y, z, angle: 0, scale, shade: between(dice, v[1].brightness) };
}

/** where a building's model stands: a lot shorter or longer than the model's own shifts it (Building.CalculateMeshPosition) */
export function modelAt(info: Building, x: number, z: number, angle: number, length: number): [number, number] {
  const d = (length - info.length) * (info.expandFront ? 4 : -4);
  return [x + Math.sin(angle) * d, z - Math.cos(angle) * d];
}

/** what stands on a building's lot; x, y, z: where its model stands (modelAt) */
export function onLot(find: Lookup, info: Building, id: number, length: number, x: number, y: number, z: number, angle: number, ground: Height): Item[] {
  const out: Item[] = [], c = Math.cos(angle), s = Math.sin(angle);
  info.items.forEach((p, i) => {
    const dice = new Dice((id << 6) | i);
    if (dice.roll(100) >= p.prob || (info.length && length < Math.ceil(info.length / 2 + Math.abs(p.pos[2]) / 8))) return;
    const px = x + c * p.pos[0] - s * p.pos[2], qz = z + s * p.pos[0] + c * p.pos[2], py = p.fixed ? y + p.pos[1] : ground(px, qz) + p.pos[1];
    const item = p.prop ? prop(find, p.prop, dice, px, py, qz, angle + p.angle * Math.PI / 180) : p.tree ? tree(find, p.tree, dice, px, py, qz) : null;
    if (item) out.push(item);
  });
  return out;
}

/** what stands along a segment's lanes: lamps, signs, signals, trees */
export function alongRoad(find: Lookup, roads: Roads, seg: number, lanes: number[], leftHand: boolean, ground: Height | null): Item[] {
  const net = roads.net, info = roads.info(seg)!, out: Item[] = [], invert = !!(net.segFlags[seg] & INVERT);
  if (!info.lanes.some((l) => l.items.length)) return out;
  const nodes = [net.segStart[seg], net.segEnd[seg]];
  if (invert) nodes.reverse();
  const [a0, a1] = roads.angles(seg), lined = net.segTree.get(seg);
  info.lanes.forEach((lane, li) => {
    if (!lane.items.length || li >= lanes.length) return;
    // with left-hand traffic the lanes that carry vehicles run the other way (NetInfo.m_finalDirection)
    const d0 = lane.direction, way = leftHand && lane.type & 0x35 ? (d0 & 5) << 1 | (d0 & 10) >> 1 : d0, back = (way & 3) === 2 || (way & 12) === 8, turned = back !== invert;
    const [s, e] = back ? [nodes[1], nodes[0]] : nodes, c = roads.lane(seg, lane.pos, lane.y);
    let len = 0;
    for (let i = 0, p = c[0]; i < 8; i++) { const q = at(c, (i + 1) / 8); len += Math.hypot(q[0] - p[0], q[2] - p[2]); p = q; }
    lane.items.forEach((it, i) => {
      if (len < it.minLength || !fits(it, net.laneFlags[lanes[li]], net.nodeFlags[s], net.nodeFlags2[s], net.nodeFlags[e], net.nodeFlags2[e])) return;
      const count = 2 * (it.repeat > 1 ? Math.max(1, Math.round(len / it.repeat)) : 1);
      let shift = it.offset * 0.5;
      if (len) shift = Math.max(-0.5, Math.min(0.5, shift + it.pos[2] / len));
      if (turned) shift = -shift;
      const dice = new Dice(lanes[li] + i);
      for (let j = 1; j <= count; j += 2) {
        if (dice.roll(100) >= it.prob) continue;
        const t = shift + j / count, p = at(c, t);
        let d = tangent(c, t);
        const l = Math.hypot(d[0], d[2]) * (turned ? -1 : 1);
        if (!l) continue;
        d = [d[0] / l, 0, d[2] / l];
        let x = p[0] + d[2] * it.pos[0], z = p[2] - d[0] * it.pos[0], angle = Math.atan2(d[0], -d[2]);
        if (it.corner || it.pos[0]) {
          const turn = wrap(a0 + wrap(a1 - a0) * t - angle);
          angle += turn * it.corner;
          const k = Math.tan(turn) * it.pos[0];
          if (Math.abs(k) < 8) { x += d[0] * k; z += d[2] * k; }
        }
        const y = (ground ? Math.max(p[1] - 1, Math.min(p[1] + 1, ground(x, z))) : p[1]) + it.pos[1];
        const item = it.prop ? prop(find, it.prop, dice, x, y, z, angle + it.angle * Math.PI / 180) : tree(find, (it.upgradable && lined) || it.tree!, dice, x, y, z, true);
        if (item) out.push(item);
      }
    });
  });
  return out;
}
const wrap = (a: number) => a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a;
const fits = (it: LaneItem, lane: number, s: number, s2: number, e: number, e2: number) => ((it.lane[0] | it.lane[1]) & lane) === it.lane[0] && passes(it.start, s, s2) && passes(it.end, e, e2);

/** a prop or tree placed on the map itself */
export function onMap(find: Lookup, kind: 'prop' | 'tree', name: string, id: number, x: number, z: number, angle: number, ground: Height): Item | null {
  const dice = new Dice(id), y = ground(x, z);
  return kind === 'prop' ? prop(find, name, dice, x, y, z, angle) : tree(find, name, dice, x, y, z);
}
