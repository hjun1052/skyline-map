// Traffic-aware routing: how much slower a road is at the traffic density a save recorded.
//
// The game keeps only NetSegment.m_trafficDensity (0-100) per segment: vehicle length on the segment over the last
// 256 simulation frames (~5.6 in-game minutes) against 40% of its lane length, moved at most 5 points per update
// (RoadBaseAI.SimulationStep). Neither the game nor TM:PE turns it into a speed; the game only randomises route
// cost with it. So the curve below is measured. Up to 45 %: the speed of every private car in 19 saves from 4 cities
// (27,463 cars), divided by its lane's speed limit, averaged per 10-point density band, made non-increasing, and
// expressed relative to the 0-10 band (free flow). Above: the delay of each one-way road in 14 saves from 5 cities,
// averaged by road length, because a trip's time adds up delays and a mean of speeds makes jams look too quick.
// Derivation and validation are in docs/research/traffic-model.md. It is an estimate for a road's
// typical slowdown at that density, not a live speed.
import { SIMPLE_BANDS } from '../traffic-style';

/** [density %, travel-time multiplier] at band mid-points; linear in between, flat outside */
export const TRAFFIC_CURVE: readonly [number, number][] = [
  [5, 1], [15, 1.06], [25, 1.1], [35, 1.11], [45, 1.16], [55, 2.1], [65, 2.9], [75, 3.9], [85, 3.9], [95, 4.8],
];

/** a route stretch's colour by its density, or '' when it is barely slowed (the route's traffic in the 2D route view
 *  and in the navigation simulation); the bands of the map's own traffic layer */
export function trafficColor(pct: number): string {
  const [slow, heavy, jammed] = SIMPLE_BANDS.map(([from]) => from);
  return pct >= jammed ? '#a50e0e' : pct >= heavy ? '#d93025' : pct >= slow ? '#f29900' : '';
}

/** travel-time multiplier (≥ 1) for a segment at `pct` density */
export function trafficFactor(pct: number): number {
  const c = TRAFFIC_CURVE;
  if (!(pct > c[0][0])) return 1; // also NaN
  for (let i = 1; i < c.length; i++) {
    const [x1, y1] = c[i];
    if (pct <= x1) { const [x0, y0] = c[i - 1]; return y0 + ((y1 - y0) * (pct - x0)) / (x1 - x0); }
  }
  return c[c.length - 1][1];
}
