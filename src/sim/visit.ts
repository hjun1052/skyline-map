// "Places to visit": what a save says about where tourists are and how its parks are doing. Pure functions over SimData,
// used by the page (sim-ui.ts) and checked in tools/sim-check.ts.
import type { SimData } from './index';
import type { ParkStats } from './city';

/** Citizen.TouristType, in enum order */
export const TOURIST_TYPES = 5;

/** DistrictPark.IsParkType (DistrictPark.cs:1720): the park areas people visit for fun, not industry, campuses or airports.
 *  Each with the kind of label the map gives that area (build.ts `poi`), to be sure an id means the same park in both files */
export const VISIT_PARKS: Partial<Record<ParkStats['type'], string>> = { generic: 'park', amusement: 'amusement', zoo: 'zoo', nature: 'nature' };

/**
 * What one visitor paid last week, in cents, or null when nobody did. The price itself isn't in the save: m_ticketPrice only
 * scales a default from the game's assets (GetTicketPrice, DistrictPark.cs:2192), but every visitor's fee is in the income.
 */
export function parkFee(p: ParkStats): number | null {
  const n = p.weekResidents + p.weekTourists;
  return n > 0 && p.ticketIncome > 0 ? p.ticketIncome / n : null;
}

export interface TouristPlace { group: number; n: number; types: number[] }

/** tourists now per place, most first. `groupOf`: the asset a building is part of (its own id when it stands alone), or
 *  undefined for one the map doesn't draw; parts add up, as the map selects such an asset as a whole */
export function touristPlaces(b: NonNullable<SimData['buildings']>, groupOf: (id: number) => number | undefined): TouristPlace[] {
  const by = new Map<number, TouristPlace>();
  if (b.tourists) for (let i = 0; i < b.ids.length; i++) {
    const types = Array.from(b.tourists.subarray(i * TOURIST_TYPES, (i + 1) * TOURIST_TYPES)), n = types.reduce((a, x) => a + x, 0);
    const group = n ? groupOf(b.ids[i]) : undefined;
    if (group === undefined) continue;
    const p = by.get(group);
    if (p) { p.n += n; types.forEach((x, k) => { p.types[k] += x; }); } else by.set(group, { group, n, types });
  }
  return [...by.values()].sort((a, z) => z.n - a.n || a.group - z.group);
}

export interface BusyPlace { group: number; n: number; places: number }

/** visitors now (residents and tourists) per place, most first; `groupOf` as above, undefined also for buildings people don't visit for fun */
export function busyPlaces(b: NonNullable<SimData['buildings']>, groupOf: (id: number) => number | undefined): BusyPlace[] {
  const by = new Map<number, BusyPlace>();
  for (let i = 0; i < b.ids.length; i++) {
    const group = b.visitors[i] >= 0 ? groupOf(b.ids[i]) : undefined;
    if (group === undefined) continue;
    const p = by.get(group) ?? { group, n: 0, places: 0 };
    p.n += b.visitors[i]; p.places += b.visitPlaces?.[i] ?? 0;
    by.set(group, p);
  }
  return [...by.values()].filter((p) => p.n).sort((a, z) => z.n - a.n || a.group - z.group);
}
