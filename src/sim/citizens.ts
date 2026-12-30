// CitizenManager section reader, reduced to per-building occupancy. Mirrors CitizenManager.Data.Serialize
// (acs/CitizenManager.cs:13), format 121034; 118011 per the Deserialize branches. CitizenUnit.m_building is not saved: a building's units are the
// chain from Building.m_citizenUnits via m_nextUnit, which is also how the game's info panels walk them.
import { SaveData, SaveError, section, endSection } from './reader';
import { SaveBuildings, BUILDING_COUNT } from './buildings';

// Array32<Citizen>(1048576u), Array32<CitizenUnit>(524288u), Array16<CitizenInstance>(65536u) (CitizenManager.cs:930-932)
const NC = 1048576, NU = 524288, NI = 65536;

// Citizen.Flags (Citizen.cs:9) / CitizenUnit.Flags (CitizenUnit.cs:7)
const C_DEAD = 0x8, C_MOVING_IN = 0x20, C_LOCATION_SHIFT = 19, LOC_VISIT = 2;
// CitizenInstance.Flags: m_targetBuilding is a net node (the next stop of a tour), not a building
const TARGET_IS_NODE = 0x8000000;
const U_HOME = 0x10, U_WORK = 0x20, U_VISIT = 0x40, U_STUDENT = 0x100, U_HOTEL = 0x200;

/**
 * Per building id, counted the way the game's info panels count. -1 = the building has no CitizenUnit of that kind
 * (or the slot is unused), so the number does not apply; 0 means "has the units, nobody there".
 * "Present" below = slot citizen id != 0, citizen not Dead, not MovingIn (Citizen.Flags).
 *
 * No capacities for work/student/visit: the panels take those from the prefab (PrivateBuildingAI.CalculateWorkplaceCount,
 * PlayerBuildingAI.CountWorkPlaces, SchoolAI.StudentCount), which the save does not hold. Units are allocated
 * ceil(places / 5) (CitizenManager.CreateUnits:1148), so 5 x units would only be an upper bound.
 */
export interface BuildingOccupancy {
  /** present citizens in Home units — ZonedBuildingWorldInfoPanel.UpdateResidential:529 (the age/education chart total) */
  residents: Int32Array;
  /** Home units with >= 1 present citizen — "Households: {households}/{homes}", ResidentialBuildingAI.GetLocalizedStatusActive:242
   *  via CommonBuildingAI.GetHomeBehaviour:3454 (aliveHomeCount) */
  households: Int32Array;
  /** number of Home units (one per household, CreateUnits:1175) — the panel's household capacity (homeCount) */
  homes: Int32Array;
  /** present citizens in Work units — "Workers: {workers}/..." ZonedBuildingWorldInfoPanel.UpdateWorkers:426,
   *  CityServiceWorldInfoPanel.UpdateWorkers:1445 */
  workers: Int32Array;
  /** present citizens in Student units — CommonBuildingAI.GetStudentBehaviour:3510 aliveCount, which SchoolAI stores in
   *  m_customBuffer1 and shows as "Students" (SchoolAI.cs:67, 322) */
  students: Int32Array;
  /** present citizens in Visit units whose location is Visit — GetVisitBehaviour:3530 aliveCount (Citizen.GetCitizenVisitBehaviour:1766);
   *  includes tourists. Park/monument panels show a weekly peak of this (m_customBuffer2), not the live value. */
  visitors: Int32Array;
  /** how many visitors fit: 5 per Visit unit, so up to 4 more than the building's own limit (CitizenManager.CreateUnits rounds up) */
  visitPlaces: Int32Array;
}

/** Citizen.Flags bits and fields (Citizen.cs:9), checked against Seorang and Хольмслонд saves */
export const CF = { tourist: 0x2, sick: 0x4, movingIn: C_MOVING_IN, dead: C_DEAD, student: 0x10, criminal: 0x80, arrested: 0x100 } as const;
/** schools finished, 0-3 (Education1/2/3 = 0x800/0x1000/0x2000, each set as the level is reached) */
export const education = (f: number) => ((f >>> 11) & 1) + ((f >>> 12) & 1) + ((f >>> 13) & 1);
/** Citizen.Wealth: 0 low, 1 medium, 2 high */
export const wealth = (f: number) => (f >>> 17) & 3;
/** Citizen.Location: 0 home, 1 work, 2 visit, 3 moving */
export const location = (f: number) => (f >>> C_LOCATION_SHIFT) & 3;
/** Citizen.Flags.Unemployed is a 0-7 counter of weeks without work, not a single bit */
export const unemployedWeeks = (f: number) => (f >>> 21) & 7;
/** Citizen.GetAgeGroup: 0 child, 1 teen, 2 young, 3 adult, 4 senior */
export const ageGroup = (age: number) => (age < 15 ? 0 : age < 45 ? 1 : age < 90 ? 2 : age < 180 ? 3 : 4);

/**
 * Every citizen, indexed by citizen id (0 = unused slot). Dropped after aggregation (sim/people.ts): the page never
 * gets these. ponytail: id-indexed (~15 MB for 1M slots) instead of packed; pack if phones run short of memory.
 */
export interface SavePeople {
  flags: Uint32Array; age: Uint16Array;
  /** Citizen.TouristType 0-4: generic, sightseeing, shopping, business, nature (tourists only) */
  touristType: Uint8Array;
  /** building of the citizen's Home / Work / Student / Visit / Hotel unit, 0 = none */
  home: Uint16Array; work: Uint16Array; school: Uint16Array; visit: Uint16Array; hotel: Uint16Array;
  /** CitizenUnits: 5 citizen slots each (0 = empty) at members[u * 5], and the next unit of the chain (0 = last) */
  units: { members: Uint32Array; next: Uint32Array };
  /** CitizenInstance of every citizen on the move: its citizen, the building it left and the one it heads for (0 = none, or a stop of a tour), its path unit */
  trips: { citizen: Uint32Array; source: Uint16Array; target: Uint16Array; path: Uint32Array; pathIndex: Uint8Array;
    /** CitizenInstance.Flags, and where they are (metres) */
    flags: Uint32Array; x: Float32Array; z: Float32Array };
}

/** `unread`: buildings whose people a mod keeps outside the game's own units */
export function readOccupancy(sd: SaveData, b: SaveBuildings): { occupancy: BuildingOccupancy; unread: Set<number> } { return readCitizens(sd, b); }

export function readCitizens(sd: SaveData, b: SaveBuildings): { occupancy: BuildingOccupancy; people: SavePeople; unread: Set<number> } {
  const sec = section(sd, 'CitizenManager');
  if (!sec) throw new SaveError('corrupt', 'CitizenManager section missing');
  const { s, end } = sec;

  const cflags = new Uint32Array(NC);
  s.eaU32(NC - 1, cflags.subarray(1));
  let nc = 0;
  for (let i = 1; i < NC; i++) if (cflags[i]) nc++;
  const b8 = new Uint8Array(nc), ages = new Uint16Array(nc), tt = new Uint8Array(nc);
  s.eaU8(nc, b8); s.eaU8(nc, b8); if (sd.version >= 113007) s.eaU16(nc, ages); else ages.set(s.eaU8(nc)); s.eaU8(nc, b8); if (sd.version >= 112007) s.eaU8(nc, b8); if (sd.version >= 117002) s.eaU8(nc, tt); // health wellbeing age family jobTitle touristType
  const age = new Uint16Array(NC), touristType = new Uint8Array(NC);
  for (let i = 1, k = 0; i < NC; i++) if (cflags[i]) { age[i] = ages[k]; touristType[i] = tt[k++]; }

  const uflags = new Uint16Array(NU);
  s.eaU16(NU - 1, uflags.subarray(1));
  // per unit: next unit, and counts of present / present-at-Visit citizens (citizen flags are already read)
  const next = new Uint32Array(NU), present = new Uint8Array(NU), presentVisit = new Uint8Array(NU);
  // unit members (5 slots per unit, 0 = empty), to tie each citizen to its home, work, school and visit building
  const members = new Uint32Array(NU * 5);
  let nu = 0;
  for (let u = 1; u < NU; u++) {
    if (!uflags[u]) continue;
    nu++;
    const m = s.u8();
    let p = 0, pv = 0;
    for (let k = 0; k < 5; k++) {
      if (!(m & (1 << k))) continue;
      const c = s.u24(), fl = cflags[c];
      members[u * 5 + k] = c;
      if (fl & (C_DEAD | C_MOVING_IN)) continue;
      p++;
      if (((fl >>> C_LOCATION_SHIFT) & 3) === LOC_VISIT) pv++;
    }
    present[u] = p; presentVisit[u] = pv;
    if (m & 0x20) next[u] = s.u24();
  }
  s.eaU16(nu); // m_goods

  const iflags = new Uint32Array(NI);
  s.eaU32(NI - 1, iflags.subarray(1));
  let ni = 0;
  for (let i = 1; i < NI; i++) if (iflags[i]) ni++;
  s.eaU16(ni); // PrefabCollection<CitizenInfo> indices
  const psz = s.u16();
  for (let i = 0; i < psz; i++) s.ustr();
  // performer/racerIndex from 121028; 121028 also had a u16 that 121029 dropped (Deserialize:661)
  const extra = sd.version >= 121029 ? 2 : sd.version >= 121028 ? 4 : 0;
  const tc: number[] = [], tpi: number[] = [], ts: number[] = [], tt2: number[] = [], tp: number[] = [], tf: number[] = [], tx: number[] = [], tz: number[] = [];
  for (let i = 1; i < NI; i++) {
    if (!iflags[i]) continue;
    // velocity, position (Vector3), targetPos (Vector4), targetDir (Vector2); [rgb if CustomColor]; citizen, path (u24);
    // pathPositionIndex lastPathOffset waitCounter targetSeed; [performer racer]; source, target building (u16)
    s.skip(12);
    const x = s.f32(); s.f32(); const z = s.f32();
    s.skip(24 + (iflags[i] & 0x1000000 ? 3 : 0));
    const c = s.u24(), path = s.u24();
    const pi = s.u8(); // >> 1 = position in the path unit, as for vehicles
    s.skip(3 + extra);
    const src = s.u16(), dst = iflags[i] & TARGET_IS_NODE ? (s.u16(), 0) : s.u16();
    if (c && location(cflags[c]) === 3 && !(cflags[c] & C_DEAD)) { tc.push(c); ts.push(src); tt2.push(dst); tp.push(path); tpi.push(pi); tf.push(iflags[i]); tx.push(x); tz.push(z); }
  }
  s.skip(8); // oldest original resident (temp, final), fully educated original residents
  endSection(s, end, 'CitizenManager');

  const N = BUILDING_COUNT, unread = new Set<number>();
  const mk = () => new Int32Array(N).fill(-1);
  const o: BuildingOccupancy = { residents: mk(), households: mk(), homes: mk(), workers: mk(), students: mk(), visitors: mk(), visitPlaces: mk() };
  const home = new Uint16Array(NC), work = new Uint16Array(NC), school = new Uint16Array(NC), visit = new Uint16Array(NC), hotel = new Uint16Array(NC);
  for (let id = 1; id < N; id++) {
    if (!b.flags[id]) continue;
    let homes = 0, households = 0, residents = 0, workers = 0, students = 0, visitors = 0, visitPlaces = 0, hasW = false, hasS = false, hasV = false;
    // same walk as CommonBuildingAI.GetHomeBehaviour & co.; the game logs "Invalid list" past 524288 steps, we refuse the data
    let u = b.citizenUnits[id];
    for (let guard = 0; u !== 0 && u < NU; u = next[u]) {
      if (++guard > NU) throw new SaveError('corrupt', `citizen unit chain of building ${id} loops`);
      const fl = uflags[u];
      for (let k = u * 5; k < u * 5 + 5; k++) {
        const c = members[k];
        if (!c) continue;
        if (fl & U_HOME) home[c] = id;
        if (fl & U_WORK) work[c] = id;
        if (fl & U_STUDENT) school[c] = id;
        if (fl & U_VISIT) visit[c] = id;
        if (fl & U_HOTEL) hotel[c] = id;
      }
      if (fl & U_HOME) { homes++; residents += present[u]; if (present[u]) households++; }
      if (fl & U_WORK) { hasW = true; workers += present[u]; }
      if (fl & U_STUDENT) { hasS = true; students += present[u]; }
      if (fl & U_VISIT) { hasV = true; visitors += presentVisit[u]; visitPlaces += 5; }
    }
    if (u) { unread.add(id); continue; } // goes on in units a mod keeps elsewhere: unknown, not too few
    if (homes) { o.homes[id] = homes; o.households[id] = households; o.residents[id] = residents; }
    if (hasW) o.workers[id] = workers;
    if (hasS) o.students[id] = students;
    if (hasV) { o.visitors[id] = visitors; o.visitPlaces[id] = visitPlaces; }
  }
  const trips = { citizen: Uint32Array.from(tc), source: Uint16Array.from(ts), target: Uint16Array.from(tt2), path: Uint32Array.from(tp), pathIndex: Uint8Array.from(tpi),
    flags: Uint32Array.from(tf), x: Float32Array.from(tx), z: Float32Array.from(tz) };
  return { occupancy: o, unread, people: { flags: cflags, age, touristType, home, work, school, visit, hotel, trips, units: { members, next } } };
}
