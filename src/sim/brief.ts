// What a save says about its whole city, without a map to match it to: a row of "the city over its saves" (saves-ui.ts).
import { md5 } from './md5';
import { isSkysave, skysaveCity } from '../skysave';
import { readCityStats, type CityStats } from './city';
import { ASSET_DATA, ASSET_SAVE_META, loadBytes, openSaveData, readCrp, readSaveMeta, SaveError } from './reader';
import { readTransport } from './transport';

export interface Brief {
  city: string | null; gameDate: string | null; stats: CityStats;
  /** complete transit lines and their weekly passengers; null when they couldn't be read, and in a .skysave,
   *  which keeps only the lines of its map */
  lines: number | null; riders: number | null;
}

/** throws SaveError, or anything else for a file that can't be read */
export async function briefOf(buf: ArrayBuffer): Promise<Brief> {
  if (isSkysave(new Uint8Array(buf, 0, Math.min(8, buf.byteLength)))) {
    const s = await skysaveCity(new Uint8Array(buf));
    if (typeof s === 'string') throw new SaveError(s, 'no city figures from this .skysave');
    return { ...s, lines: null, riders: null };
  }
  const bytes = await loadBytes(buf), crp = readCrp(bytes);
  const meta = crp.entries.find((e) => e.type === ASSET_SAVE_META), entry = crp.entries.find((e) => e.type === ASSET_DATA);
  if (!meta || !entry) throw new SaveError('not-save', 'not a saved game');
  if (entry.offset + entry.size > bytes.length) throw new SaveError('truncated', 'save data ends early');
  const data = bytes.subarray(entry.offset, entry.offset + entry.size);
  if (/^[0-9a-f]{32}$/.test(entry.checksum) && md5(data) !== entry.checksum) throw new SaveError('damaged', 'data checksum mismatch');
  const sd = openSaveData(data), { parks: _, ...stats } = readCityStats(sd);
  let lines = null;
  try { lines = readTransport(sd).lines.filter((l) => (l.flags & 7) === 5 && l.lineType !== 'walkingTour'); } catch (err) { console.warn('[atlas] sim: transit', err); }
  return { city: readSaveMeta(bytes, meta).cityName ?? null, gameDate: sd.gameDate, stats, lines: lines && lines.length, riders: lines && lines.reduce((n, l) => n + l.weekly.residents + l.weekly.tourists, 0) };
}
