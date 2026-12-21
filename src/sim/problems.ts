// The notification icons over buildings (Building.m_problems, Notification.Problem1 / Problem2), as kinds of our own.
// Checked in tools/sim-check.ts.
import type { SaveBuildings } from './buildings';

/** Building.Flags */
const ABANDONED = 0x40000, COLLAPSED = 0x400000;
/** Notification.Problem1.MajorProblem, FatalProblem */
const MAJOR = 1n << 62n, FATAL = 1n << 63n;
/** top bit of a building's mask: the game shows the problem as a major one */
export const SERIOUS = 0x80000000;

/** [name, Problem1 bits, Problem2 bits]. The index is the bit in SimData.buildings.problems, which .skysave files keep: only add at the end */
export const PROBLEMS: [string, bigint, bigint?][] = [
  ['Burned down or collapsed', 0n], ['Abandoned', 0n], // from the building's flags
  ['On fire', 0x8n],
  ['No electricity', 0x402n], // Electricity, ElectricityNotConnected
  ['No water', 0x2004n], // Water, WaterNotConnected
  ['Sewage backing up', 0x4000n],
  ['No heating', 0x180000000n], // HeatingNotConnected, Heating
  ['Garbage piling up', 0x1n],
  ['Crime', 0x20n],
  ['Dead waiting to be collected', 0x8000n],
  ['Pollution, dirty water or noise', 0x1000050n], // DirtyWater, Pollution, Noise
  ['Flooded', 0x10000000n],
  ['Can\'t be reached', 0x1004040000001000n, 0x8n], // RoadNotConnected, PathNotConnected (park, campus, airport); CannotBeReached
  ['Not enough workers', 0x400000n],
  ['Not enough educated workers', 0x800000n],
  ['Not enough customers', 0x40000n],
  ['Not enough goods to sell', 0x20001000100000n], // NoGoods, NoFood, NoFishingGoods
  ['Not enough raw materials', 0x800000080000n], // NoResources, NoInputProducts
  ['No room for products', 0x200000000200000n], // NoPlaceforGoods, NoPlaceForFishingGoods
  ['No fuel', 0x800n],
  ['Storage full', 0x400000000010000n], // LandfillFull, WasteTransferFacilityFull
  ['Taxes too high', 0x4000000n],
  ['Low land value or too few services', 0x300n],
];
/** any other icon */
export const OTHER_PROBLEM = 30;
// states, not problems: TurnedOff, Emptying, EmptyingFinished, StructureVisited, Evacuating, StructureVisitedService; and MajorProblem, FatalProblem
const IGNORE = 0x80n | 0x2000000n | 0x8000000n | 0x800000000n | 0x2000000000n | 0x4000000000n | MAJOR | FATAL;
const KNOWN = PROBLEMS.reduce((a, p) => a | p[1], IGNORE), KNOWN2 = PROBLEMS.reduce((a, p) => a | (p[2] ?? 0n), 0n);

/** the problems of a building: a bit per kind, and SERIOUS */
export function problemsOf(b: Pick<SaveBuildings, 'flags' | 'problems1' | 'problems2'>, id: number): number {
  const p1 = b.problems1[id], p2 = b.problems2[id];
  // the icon says so (parts of an asset collapse without one); what led to it is over
  if (p1 & FATAL) {
    if (b.flags[id] & COLLAPSED) return (1 | SERIOUS) >>> 0;
    if (b.flags[id] & ABANDONED) return (2 | SERIOUS) >>> 0;
  }
  let m = 0;
  PROBLEMS.forEach(([, a, z = 0n], k) => { if (p1 & a || p2 & z) m |= 1 << k; });
  if (p1 & ~KNOWN || p2 & ~KNOWN2) m |= 1 << OTHER_PROBLEM;
  return (m && p1 & MAJOR ? m | SERIOUS : m) >>> 0;
}
/** the kinds in a mask */
export const kindsOf = (mask: number) => [...PROBLEMS.keys(), OTHER_PROBLEM].filter((k) => mask & (1 << k));
export const problemName = (k: number) => PROBLEMS[k]?.[0] ?? 'Other';
