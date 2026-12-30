// Photos of a shared city: screenshots from the game that its mayor puts there, each with a line of text and a place on the map if
// they like. A part of CityStore (city-core.ts), in the same database. No Cloudflare types here either.
import type { Sql } from './account-core';
import { oneLine } from './talk-core';

export const PHOTO = {
  perCity: 10, perAccountDay: 40, perClientDay: 80, perDay: 500, text: 120, place: 80,
  /** what the page makes of a screenshot (src/photos.ts): what Jev takes, and small enough */
  bytes: 1024 * 1024, min: 280, max: 1568,
  reports: 20,
  /** reported from so many internet addresses, nobody sees it until whoever runs the site has looked */
  hideAt: 2,
};
const DAY = 86_400_000;

/** `cover`: its city's picture in the gallery and in previews of the link. `hidden`: because of reports; only its mayor hears of it */
export interface Photo { id: number; rev: string; w: number; h: number; text: string; place: { name: string; x: number; z: number } | null; cover: boolean; hidden?: boolean }
export interface PhotoReport { photo: number; rev: string; text: string; by: string; city: string; name: string; reasons: string; n: number; at: number; hidden: number }
export type PhotoStart = 'full' | 'not-found' | 'today' | 'busy' | null;

/** width and height of a JPEG, from its header; null: it isn't one */
export function jpegSize(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const kind = b[i + 1], long = (b[i + 2] << 8) | b[i + 3];
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    if (kind === 0xda || long < 2) return null;
    i += 2 + long;
  }
  return null;
}
const metres = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) <= 131_072;

export class PhotoStore {
  constructor(private sql: Sql) {
    // a number is never used again, so a report can't end up on another photo. `hidden`: because of reports; `fine`: looked at and found harmless
    sql('CREATE TABLE IF NOT EXISTS photo (id INTEGER PRIMARY KEY AUTOINCREMENT, city TEXT NOT NULL, rev TEXT NOT NULL, size INTEGER NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL, text TEXT NOT NULL, place TEXT, cover INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, fine INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS photo_city ON photo (city)');
    sql('CREATE TABLE IF NOT EXISTS photo_report (photo INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS photo_report_photo ON photo_report (photo)');
    // from where, as `doubt` in city-core.ts
    sql('CREATE TABLE IF NOT EXISTS photo_doubt (photo INTEGER NOT NULL, client TEXT NOT NULL, PRIMARY KEY (photo, client))');
    // for the daily limits, as `sent` there. Refused ones count too: every one of them is looked at, and that costs
    sql('CREATE TABLE IF NOT EXISTS snapped (google TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS snapped_at ON snapped (at)');
  }
  private count = (q: string, ...v: (string | number)[]) => Number(this.sql(q, ...v)[0].n);
  private full = (city: string) => this.count('SELECT COUNT(*) AS n FROM photo WHERE city = ?', city) >= PHOTO.perCity;
  /** whose it is */
  owner = (id: number) => this.sql('SELECT city.account FROM photo JOIN city ON city.id = photo.city WHERE photo.id = ?', id)[0]?.account as string | undefined;

  /** may this account send one now? Then it counts */
  start(account: string, google: string, city: string, client: string, now: number): PhotoStart {
    if (!this.sql('SELECT 1 FROM city WHERE id = ? AND account = ?', city, account).length) return 'not-found';
    if (this.full(city)) return 'full';
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM snapped WHERE google = ?', google) >= PHOTO.perAccountDay || this.count('SELECT COUNT(*) AS n FROM snapped WHERE client = ?', client) >= PHOTO.perClientDay) return 'today';
    if (this.count('SELECT COUNT(*) AS n FROM snapped') >= PHOTO.perDay) return 'busy';
    this.sql('INSERT INTO snapped (google, client, at) VALUES (?, ?, ?)', google, client, now);
    return null;
  }
  /** it is stored; false when its city went meanwhile, or filled up */
  add(account: string, city: string, rev: string, size: number, w: number, h: number, now: number): number | null {
    if (!this.sql('SELECT 1 FROM city WHERE id = ? AND account = ?', city, account).length || this.full(city)) return null;
    return this.sql("INSERT INTO photo (city, rev, size, w, h, text, at) VALUES (?, ?, ?, ?, ?, '', ?) RETURNING id", city, rev, size, w, h, now)[0].id as number;
  }
  /** the first one that was added comes first. `mayor`: hidden ones too */
  of(city: string, mayor: boolean): Photo[] {
    return this.sql(`SELECT * FROM photo WHERE city = ?${mayor ? '' : ' AND hidden = 0'} ORDER BY id`, city).map((r) => ({
      id: r.id as number, rev: r.rev as string, w: r.w as number, h: r.h as number, text: r.text as string, place: r.place ? JSON.parse(r.place as string) as Photo['place'] : null, cover: !!r.cover, ...(!!r.hidden && { hidden: true }),
    }));
  }
  /** what is said about it, where it was taken, and whether it stands for its city: all of it at once, as the form has it */
  edit(account: string, id: number, b: { text?: unknown; place?: unknown; cover?: unknown }): 'ok' | 'not-found' | 'invalid' {
    if (this.owner(id) !== account) return 'not-found';
    const text = b.text === '' ? '' : oneLine(b.text, PHOTO.text), p = b.place as { name?: unknown; x?: unknown; z?: unknown } | null, name = p && (p.name === '' ? '' : oneLine(p.name, PHOTO.place));
    if (text === null || typeof b.cover !== 'boolean' || p === undefined || (p && (name === null || !metres(p.x) || !metres(p.z)))) return 'invalid';
    // another text or place is something new to look at
    const place = p && JSON.stringify({ name, x: p.x, z: p.z });
    this.sql('UPDATE photo SET fine = fine AND text = ? AND place IS ?, text = ?, place = ? WHERE id = ?', text, place, text, place, id);
    if (b.cover) this.sql('UPDATE photo SET cover = 0 WHERE city = (SELECT city FROM photo WHERE id = ?)', id);
    this.sql('UPDATE photo SET cover = ? WHERE id = ?', +b.cover, id);
    return 'ok';
  }
  /** by its mayor or (`account` null) whoever runs the site; the file that goes with it */
  remove(account: string | null, id: number): string | null {
    const rev = this.sql('SELECT rev FROM photo WHERE id = ?', id)[0]?.rev as string | undefined;
    if (!rev || (account !== null && this.owner(id) !== account)) return null;
    this.settle(id);
    this.sql('DELETE FROM photo WHERE id = ?', id);
    return rev;
  }
  dropCity(city: string): string[] { return this.sql('SELECT id FROM photo WHERE city = ?', city).map((r) => this.remove(null, r.id as number)!); }

  /** as for cities: the first half and the newest half stay. From enough addresses it is hidden, but not when it was looked at as it is now */
  report(id: number, reason: string, client: string, now: number) {
    const p = this.sql('SELECT fine FROM photo WHERE id = ?', id)[0];
    if (!p) return;
    if (this.count('SELECT COUNT(*) AS n FROM photo_report WHERE photo = ?', id) >= PHOTO.reports) this.sql('DELETE FROM photo_report WHERE rowid = (SELECT rowid FROM photo_report WHERE photo = ? ORDER BY rowid LIMIT 1 OFFSET ?)', id, PHOTO.reports / 2);
    this.sql('INSERT INTO photo_report (photo, reason, at) VALUES (?, ?, ?)', id, reason, now);
    if (p.fine) return;
    this.sql('INSERT OR IGNORE INTO photo_doubt (photo, client) VALUES (?, ?)', id, client);
    if (this.count('SELECT COUNT(*) AS n FROM photo_doubt WHERE photo = ?', id) >= PHOTO.hideAt) this.sql('UPDATE photo SET hidden = 1 WHERE id = ?', id);
  }
  reported = (): number => this.count('SELECT COUNT(DISTINCT photo) AS n FROM photo_report');
  reports(): PhotoReport[] {
    return this.sql('SELECT photo.id AS photo, photo.rev, photo.text, photo.hidden, account.name AS by, city.id AS city, city.name, group_concat(photo_report.reason, char(10)) AS reasons, COUNT(*) AS n, MAX(photo_report.at) AS at FROM photo_report JOIN photo ON photo.id = photo_report.photo JOIN city ON city.id = photo.city JOIN account ON account.id = city.account GROUP BY photo.id ORDER BY at DESC LIMIT 200') as unknown as PhotoReport[];
  }
  /** looked at and found harmless: it is back, and stays */
  settle(id: number) {
    this.sql('UPDATE photo SET hidden = 0, fine = 1 WHERE id = ?', id);
    for (const t of ['photo_report', 'photo_doubt']) this.sql(`DELETE FROM ${t} WHERE photo = ?`, id);
  }
  /** counted for a day */
  forget(now: number) { this.sql('DELETE FROM snapped WHERE at <= ?', now - DAY); }
}
