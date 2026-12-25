// Likes and comments on shared cities: what is kept, and who may do what with it. A part of CityStore (city-core.ts), in the
// same database, so that a city or an account and what belongs to it go in one step. No Cloudflare types here either.
import type { Sql } from './account-core';
import { placesIn } from '../src/places';

export const TALK = { text: 500, places: 10, placeName: 80, notes: 30, page: 20, perAccountDay: 50, perClientDay: 100, perDay: 2000, reports: 20, lines: 30 };
const DAY = 86_400_000;

/** text of people without what shows nothing, turns the text around it or piles up marks. A joiner stays between two visible
 *  characters (emoji families, Persian). '' when nothing visible is left; line breaks stay as they are */
export function visible(raw: string): string {
  const s = raw.normalize('NFC').replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[^\P{Cc}\n]|\p{Cs}/gu, ' ')
    .replace(/[^\P{Cf}\u200c\u200d]|[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0]|[\u{e0100}-\u{e01ef}]/gu, '')
    .replace(/(?<![\p{L}\p{M}\p{S}])[\u200c\u200d]+|[\u200c\u200d]+(?![\p{L}\p{S}])/gu, '').replace(/(\p{M}{4})\p{M}+/gu, '$1').trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(s) ? s : '';
}
/** what people may write: 500 characters at most; what comes after 30 lines goes on in the last one */
export function commentText(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4 * TALK.text) return null;
  const lines = visible(raw).replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').split('\n');
  const s = [...lines.slice(0, TALK.lines - 1), lines.slice(TALK.lines - 1).join(' ')].join('\n').trim();
  return s && [...s].length <= TALK.text ? s : null;
}

/** a place a comment names: 📍 and its name stand in the text; where it is, in the game's metres from the middle of the map */
export interface Place { name: string; x: number; z: number }
/** those that the text really names; null: something that isn't a list of places */
export function commentPlaces(raw: unknown, text: string): Place[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > TALK.places) return null;
  const at = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) <= 10_000, out: Place[] = [];
  for (const p of raw as (Partial<Place> | null)[]) {
    const name = commentText(p?.name);
    if (!name || name.includes('\n') || [...name].length > TALK.placeName || !at(p!.x) || !at(p!.z)) return null;
    if (!out.some((q) => q.name === name)) out.push({ name, x: p!.x, z: p!.z });
  }
  return placesIn(text, out);
}

/** `mine`: the reader wrote it; `host`: whoever shared the city did; `staff`: whoever runs the site did */
export interface Comment { id: number; by: string; text: string; places: Place[]; at: number; mine: boolean; host: boolean; staff: boolean }
/** `notes`: what whoever shared the city put on its map, all of them on the first page, also with the comments off; `n` counts the comments */
export interface Talk { on: boolean; likes: number; liked: boolean; n: number; notes: Comment[]; comments: Comment[]; more: number | null }
export interface CommentReport { comment: number; text: string; by: string; city: string; name: string; reasons: string; n: number; at: number }
export type SayResult = 'ok' | 'invalid' | 'not-found' | 'off' | 'no-name' | 'blocked' | 'today' | 'busy';

export class TalkStore {
  constructor(private sql: Sql) {
    sql('CREATE TABLE IF NOT EXISTS liked (city TEXT NOT NULL, account TEXT NOT NULL, PRIMARY KEY (city, account)) WITHOUT ROWID');
    sql('CREATE INDEX IF NOT EXISTS liked_account ON liked (account)');
    // a number is never used again, so a report can't end up on another comment
    sql('CREATE TABLE IF NOT EXISTS comment (id INTEGER PRIMARY KEY AUTOINCREMENT, city TEXT NOT NULL, account TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)');
    // added later: the places as JSON, NULL for none; and whether it is a note of whoever shared the city
    const has = new Set(sql('PRAGMA table_info(comment)').map((c) => c.name));
    for (const [name, type] of [['places', 'TEXT'], ['note', 'INTEGER NOT NULL DEFAULT 0']]) if (!has.has(name)) sql(`ALTER TABLE comment ADD COLUMN ${name} ${type}`);
    sql('DROP INDEX IF EXISTS comment_city'); // without the notes, before 2026-12-26
    sql('CREATE INDEX IF NOT EXISTS comment_page ON comment (city, note, id)');
    sql('CREATE INDEX IF NOT EXISTS comment_account ON comment (account)');
    sql('CREATE TABLE IF NOT EXISTS comment_report (comment INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS comment_report_comment ON comment_report (comment)');
    // for the daily limits, as `sent` in city-core.ts
    sql('CREATE TABLE IF NOT EXISTS said (google TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS said_at ON said (at)');
  }
  private count = (q: string, ...v: (string | number)[]) => Number(this.sql(q, ...v)[0].n);

  /** what a reader sees under a city, the newest first; `reader` null: nobody is signed in. Switched off, nobody sees the comments. */
  // ponytail: likes and comments are counted each time; keep the numbers in `city` if one ever has tens of thousands
  read(city: string, reader: string | null, before: number | null, staff?: string): Talk | null {
    const c = this.sql('SELECT account, talk FROM city WHERE id = ?', city)[0];
    if (!c) return null;
    const some = (note: number, limit: number) => this.sql('SELECT comment.id, comment.text, comment.places, comment.at, comment.account, account.name AS by FROM comment JOIN account ON account.id = comment.account WHERE comment.city = ? AND comment.note = ? AND comment.id < ? ORDER BY comment.id DESC LIMIT ?', city, note, before ?? Number.MAX_SAFE_INTEGER, limit);
    const r = c.talk ? some(0, TALK.page + 1) : [], out = (x: Record<string, unknown>): Comment => ({ id: x.id as number, by: x.by as string, text: x.text as string, places: x.places ? JSON.parse(x.places as string) as Place[] : [], at: x.at as number, mine: x.account === reader, host: x.account === c.account, staff: x.account === staff });
    return {
      on: !!c.talk, likes: this.count('SELECT COUNT(*) AS n FROM liked WHERE city = ?', city), liked: !!reader && !!this.sql('SELECT 1 FROM liked WHERE city = ? AND account = ?', city, reader).length,
      n: c.talk ? this.count('SELECT COUNT(*) AS n FROM comment WHERE city = ? AND note = 0', city) : 0,
      notes: before === null ? some(1, TALK.notes).map(out) : [],
      comments: r.slice(0, TALK.page).map(out),
      more: r.length > TALK.page ? (r[TALK.page - 1].id as number) : null,
    };
  }
  like(account: string, city: string, on: boolean): 'ok' | 'not-found' {
    if (!this.sql('SELECT 1 FROM city WHERE id = ?', city).length) return 'not-found';
    this.sql(on ? 'INSERT OR IGNORE INTO liked (city, account) VALUES (?, ?)' : 'DELETE FROM liked WHERE city = ? AND account = ?', city, account);
    return 'ok';
  }
  /** `google`: as for uploads, a new account gives no new comments for the day. `note`: only whoever shared the city, with a place, so many for a city */
  say(account: string, google: string, city: string, raw: unknown, named: unknown, note: boolean, client: string, now: number): SayResult {
    const c = this.sql('SELECT account, talk FROM city WHERE id = ?', city)[0], text = commentText(raw), places = text ? commentPlaces(named, text) : null;
    if (!c) return 'not-found';
    if (!c.talk && !note) return 'off';
    if (!text || !places || (note && (c.account !== account || !places.length || this.count('SELECT COUNT(*) AS n FROM comment WHERE city = ? AND note = 1', city) >= TALK.notes))) return 'invalid';
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM said WHERE google = ?', google) >= TALK.perAccountDay || this.count('SELECT COUNT(*) AS n FROM said WHERE client = ?', client) >= TALK.perClientDay) return 'today';
    if (this.count('SELECT COUNT(*) AS n FROM said') >= TALK.perDay) return 'busy';
    this.sql('INSERT INTO said (google, client, at) VALUES (?, ?, ?)', google, client, now);
    this.sql('INSERT INTO comment (city, account, text, places, note, at) VALUES (?, ?, ?, ?, ?, ?)', city, account, text, places.length ? JSON.stringify(places) : null, +note, now);
    return 'ok';
  }
  writer = (id: number) => this.sql('SELECT account FROM comment WHERE id = ?', id)[0]?.account as string | undefined;
  /** by whoever wrote it, whoever shared the city, or (`account` null) whoever runs the site */
  unsay(account: string | null, id: number): boolean {
    const c = this.sql('SELECT comment.account, city.account AS host FROM comment JOIN city ON city.id = comment.city WHERE comment.id = ?', id)[0];
    if (!c || (account !== null && c.account !== account && c.host !== account)) return false;
    this.sql('DELETE FROM comment_report WHERE comment = ?', id);
    this.sql('DELETE FROM comment WHERE id = ?', id);
    return true;
  }
  /** as for cities: the first half and the newest half stay */
  report(id: number, reason: string, now: number): boolean {
    if (!this.writer(id)) return false;
    if (this.count('SELECT COUNT(*) AS n FROM comment_report WHERE comment = ?', id) >= TALK.reports) this.sql('DELETE FROM comment_report WHERE rowid = (SELECT rowid FROM comment_report WHERE comment = ? ORDER BY rowid LIMIT 1 OFFSET ?)', id, TALK.reports / 2);
    this.sql('INSERT INTO comment_report (comment, reason, at) VALUES (?, ?, ?)', id, reason, now);
    return true;
  }
  reported = (): number => this.count('SELECT COUNT(DISTINCT comment) AS n FROM comment_report');
  reports(): CommentReport[] {
    return this.sql('SELECT comment.id AS comment, comment.text, account.name AS by, city.id AS city, city.name, group_concat(comment_report.reason, char(10)) AS reasons, COUNT(*) AS n, MAX(comment_report.at) AS at FROM comment_report JOIN comment ON comment.id = comment_report.comment JOIN account ON account.id = comment.account JOIN city ON city.id = comment.city GROUP BY comment.id ORDER BY at DESC LIMIT 200') as unknown as CommentReport[];
  }
  settle(id: number) { this.sql('DELETE FROM comment_report WHERE comment = ?', id); }

  dropCity(city: string) {
    this.sql('DELETE FROM comment_report WHERE comment IN (SELECT id FROM comment WHERE city = ?)', city);
    this.sql('DELETE FROM comment WHERE city = ?', city);
    this.sql('DELETE FROM liked WHERE city = ?', city);
  }
  dropAccount(account: string) {
    this.sql('DELETE FROM comment_report WHERE comment IN (SELECT id FROM comment WHERE account = ?)', account);
    this.sql('DELETE FROM comment WHERE account = ?', account);
    this.sql('DELETE FROM liked WHERE account = ?', account);
  }
  /** what was written counts for a day */
  forget(now: number) { this.sql('DELETE FROM said WHERE at <= ?', now - DAY); }
}
