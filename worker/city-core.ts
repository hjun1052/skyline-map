// What is kept about shared cities, and who may do what with them. The files themselves are in R2 (city.ts); this is the list
// of them, in the same database as the accounts, so that deleting an account and its cities is one step.
// No Cloudflare types here: tools/city-check.ts runs it on node:sqlite.
import type { Sql } from './account-core';
import { oneLine, TalkStore, visible, type SayResult } from './talk-core';
import { PhotoStore } from './photo-core';

export const CITY = {
  /** a link's id: 60 bits, so links can't be guessed */
  id: /^[A-Za-z0-9_-]{10}$/, rev: /^[A-Za-z0-9_-]{22}$/,
  file: 12 * 1024 * 1024, picture: 400 * 1024,
  perAccount: 20, /** of those, with the link only: what nobody else finds, nobody looks after */ perAccountLinks: 3, perAccountDay: 10, perClientDay: 20, perDay: 200,
  /** all files together, which caps what storage can cost */
  total: 100e9,
  reports: 20, reason: 500, reportsPerClientDay: 10, reportsPerDay: 500,
  /** reported from so many internet addresses, a city leaves the gallery until whoever runs the site has looked */
  hideAt: 3, /** and one more for every so many likes, up to a point: a few people can't take a popular city out */ hidePerLikes: 5, hideAtMost: 15,
  /** cities on a page of the gallery; letters of a search */
  page: 12, find: 60,
  /** so many mayors, the first to share a city, get a number */
  early: 100,
};
const DAY = 86_400_000, HOUR = 3_600_000;
const b64 = (n: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
export const newId = () => b64(8).slice(0, 10);
export const newRev = () => b64(16);

/** one line of text as people may name a city: 60 characters at most */
export function cityName(raw: unknown): string | null {
  return oneLine(raw, 60);
}

/** `early`, `helper`: its mayor's badges (src/badges.ts). `listed`: in the gallery. Not so: those that their owner keeps for people with the link,
 *  and those that whoever runs the site took out. The figures are what the browser said when it was shared; null is unknown.
 *  `talk`: people may comment on it; `poll`: what its mayor asks. For its owner only: `declined`, taken out by whoever runs the site; `doubted`, out because of reports, until someone has looked. */
export interface City { id: string; name: string; by: string; rev: string; size: number; picture: boolean; created: number; updated: number; listed: boolean; buildings: number | null; population: number | null; talk: boolean; likes: number; comments: number; early: number | null; helper: boolean; poll: string | null; /** the photo that stands for it, instead of the map's picture */ cover: string | null; /** the latest comment that isn't its mayor's own */ last: { by: string; text: string } | null; declined?: boolean; doubted?: boolean }
/** what the gallery is narrowed to: words in the names of the city and its mayor, or one mayor's cities */
/** `fresh`: by when they were first shared, instead of by what happened last */
export interface Find { q?: string; by?: string; fresh?: boolean }
/** a mayor as the gallery shows them: only what its cities there say. `population`: null unless every one has told its own */
export interface Mayor { name: string; cities: number; population: number | null; likes: number; early: number | null; helper: boolean }
export type Figures = Pick<City, 'listed' | 'buildings' | 'population'>;
/** what a request is about: a city by its id, a comment by its number, or a photo */
export type About = string | number | { photo: number };
export interface Report { city: string; name: string; by: string; reasons: string; n: number; at: number; /** out of the gallery because of them */ doubted: number }
export type StartResult = { ok: true; id: string; rev: string } | { ok: false; error: 'not-found' | 'no-name' | 'full' | 'links' | 'today' | 'busy' | 'blocked' };

/** `rev` names one uploaded file. Every file in R2 is either a city's `rev` or in `trash`, whatever goes wrong halfway. */
export class CityStore {
  readonly talk: TalkStore;
  readonly photos: PhotoStore;
  constructor(private sql: Sql) {
    this.talk = new TalkStore(sql);
    this.photos = new PhotoStore(sql);
    sql('CREATE TABLE IF NOT EXISTS city (id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, rev TEXT NOT NULL, size INTEGER NOT NULL, picture INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)');
    // added with the gallery and with the comments: the table may be older
    const has = new Set(sql('PRAGMA table_info(city)').map((r) => r.name));
    for (const [name, type] of [['listed', 'INTEGER NOT NULL DEFAULT 0'], ['buildings', 'INTEGER'], ['population', 'INTEGER'], ['talk', 'INTEGER NOT NULL DEFAULT 1'], ['fine', 'INTEGER NOT NULL DEFAULT 0']]) if (!has.has(name)) sql(`ALTER TABLE city ADD COLUMN ${name} ${type}`);
    // when it first came to the gallery
    if (!has.has('shown')) { sql('ALTER TABLE city ADD COLUMN shown INTEGER'); sql('UPDATE city SET shown = created WHERE listed != 0'); }
    sql('CREATE INDEX IF NOT EXISTS city_account ON city (account, updated)');
    sql('CREATE INDEX IF NOT EXISTS city_listed ON city (listed) WHERE listed = 1');
    sql('DROP TABLE IF EXISTS trusted'); // whose cities the gallery showed while each person's first one was looked at, before 2026-12-26
    sql('CREATE TABLE IF NOT EXISTS trash (rev TEXT PRIMARY KEY, due INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS trash_due ON trash (due)');
    // by Google's id, which stays the same when someone deletes the account and signs in again; `client` is a hash of the address
    sql('DROP TABLE IF EXISTS upload'); // the same by account id, before 2026-12-25: a day's counts at most
    sql('CREATE TABLE IF NOT EXISTS sent (google TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS sent_at ON sent (at)');
    // uploads that the site itself refused on 2026-12-30, 11:58 to 15:53 in Korea, don't count towards the day's limits; none got through then. Can go from 2026-12-31 on
    sql('DELETE FROM sent WHERE at BETWEEN 1798599480000 AND 1798613580000');
    sql('CREATE TABLE IF NOT EXISTS blocked (google TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    sql('CREATE TABLE IF NOT EXISTS report (city TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS report_city ON report (city)');
    // from where a city was reported, until there are enough to hide it or someone has looked; not with the text, so that nobody can tell who wrote it
    sql('CREATE TABLE IF NOT EXISTS doubt (city TEXT NOT NULL, client TEXT NOT NULL, PRIMARY KEY (city, client))');
    // who reported something today, for the limits
    sql('CREATE TABLE IF NOT EXISTS told (client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS told_at ON told (at)');
    // the numbers of early mayors that were given, without whose
    sql('CREATE TABLE IF NOT EXISTS early (n INTEGER PRIMARY KEY)');
    this.number();
  }
  /** the first mayors get their numbers, in the order of their first cities still here. A number is kept when the cities go.
   *  When its account is deleted, it is free for the next one, so that nobody uses them up by signing up again and again; once all are given, that's it */
  private number() {
    if (this.count('SELECT COUNT(*) AS n FROM early') >= CITY.early) return;
    this.sql('DELETE FROM early WHERE n NOT IN (SELECT early FROM account WHERE early IS NOT NULL)');
    const given = new Set(this.sql('SELECT n FROM early').map((r) => r.n)), free = Array.from({ length: CITY.early }, (_, i) => i + 1).filter((n) => !given.has(n));
    this.sql('SELECT city.account FROM city JOIN account ON account.id = city.account WHERE account.early IS NULL GROUP BY city.account ORDER BY MIN(city.created), MIN(city.rowid) LIMIT ?', free.length)
      .forEach((r, i) => { this.sql('INSERT INTO early (n) VALUES (?)', free[i]); this.sql('UPDATE account SET early = ? WHERE id = ?', free[i], r.account as string); });
  }
  /** the badge of somebody who helped to build the site */
  helper = (name: string, on: boolean): boolean => !!this.sql('UPDATE account SET helper = ? WHERE name = ? RETURNING 1', +on, name).length;
  private count = (q: string, ...v: (string | number)[]) => Number(this.sql(q, ...v)[0].n);
  private googleOf = (account: string) => this.sql('SELECT google FROM account WHERE id = ?', account)[0]?.google as string | undefined;
  private isBlocked = (google?: string) => !!google && !!this.sql('SELECT 1 FROM blocked WHERE google = ?', google).length;
  private own = (account: string, id: string) => this.sql('SELECT rev FROM city WHERE id = ? AND account = ?', id, account)[0]?.rev as string | undefined;

  /** all files together */
  private stored = () => this.count('SELECT (SELECT COALESCE(SUM(size), 0) FROM city) + (SELECT COALESCE(SUM(size), 0) FROM photo) AS n');
  owns = (account: string, id: string): boolean => this.own(account, id) !== undefined;

  /** as many cities with the link only as an account can have, `but` this one */
  private linksFull = (account: string, but = '') => this.count('SELECT COUNT(*) AS n FROM city WHERE account = ? AND listed = 0 AND id != ?', account, but) >= CITY.perAccountLinks;

  /** may this account upload now? `listed`: a new one goes to the gallery. The new file counts as trash until `finish`, so a broken upload clears itself away. */
  start(account: { id: string; name: string | null }, id: string | null, client: string, now: number, listed = true): StartResult {
    const no = (error: Exclude<StartResult, { ok: true }>['error']) => ({ ok: false as const, error });
    const google = this.googleOf(account.id);
    if (!account.name || !google) return no('no-name');
    if (this.isBlocked(google)) return no('blocked');
    if (id !== null && !this.own(account.id, id)) return no('not-found');
    if (id === null && this.count('SELECT COUNT(*) AS n FROM city WHERE account = ?', account.id) >= CITY.perAccount) return no('full');
    if (id === null && !listed && this.linksFull(account.id)) return no('links');
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM sent WHERE google = ?', google) >= CITY.perAccountDay || this.count('SELECT COUNT(*) AS n FROM sent WHERE client = ?', client) >= CITY.perClientDay) return no('today');
    if (this.count('SELECT COUNT(*) AS n FROM sent') >= CITY.perDay || this.stored() >= CITY.total) return no('busy');
    const rev = newRev();
    this.sql('INSERT INTO sent (google, client, at) VALUES (?, ?, ?)', google, client, now);
    this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', rev, now + HOUR);
    return { ok: true, id: id ?? newId(), rev };
  }
  /** the file is stored: from here on the link shows it */
  finish(account: string, id: string, rev: string, fresh: boolean, name: string, size: number, picture: boolean, now: number, about: Figures = { listed: true, buildings: null, population: null }): boolean {
    if (this.isBlocked(this.googleOf(account))) return false; // meanwhile
    if (!this.sql('SELECT 1 FROM trash WHERE rev = ? AND due > ?', rev, now).length || !this.sql('SELECT 1 FROM account WHERE id = ?', account).length) return false;
    if (fresh) {
      if (this.count('SELECT COUNT(*) AS n FROM city WHERE account = ?', account) >= CITY.perAccount || (!about.listed && this.linksFull(account))) return false;
      this.sql('INSERT INTO city (id, account, name, rev, size, picture, created, updated, listed, shown, buildings, population) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, account, name, rev, size, +picture, now, now, +about.listed, about.listed ? now : null, about.buildings, about.population);
      this.number();
    } else {
      const old = this.own(account, id);
      if (!old) return false; // deleted while the file was on its way
      this.sql('UPDATE city SET name = ?, rev = ?, size = ?, picture = ?, updated = ?, buildings = ?, population = ?, fine = 0 WHERE id = ?', name, rev, size, +picture, now, about.buildings, about.population, id);
      // pages that are open, and other places' copies of the gallery, still name the old file for a while
      this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', old, now + 600_000);
    }
    this.sql('DELETE FROM trash WHERE rev = ?', rev);
    return true;
  }
  /** a city's row with its owner's nickname and the numbers under it */
  /** when something last happened to a city: it came to the gallery, got a newer file, or somebody else than its mayor commented */
  // ponytail: worked out for every listed city each time; a column of its own when there are tens of thousands
  private static MOVED = 'MAX(city.updated, COALESCE(city.shown, 0), COALESCE((SELECT MAX(comment.at) FROM comment WHERE city.talk = 1 AND comment.city = city.id AND comment.note = 0 AND comment.account != city.account), 0))';
  private static ROW = "SELECT city.*, city.rowid AS n, account.name AS by, account.early, account.helper, (SELECT COUNT(*) FROM liked WHERE liked.city = city.id) AS likes, (SELECT COUNT(*) FROM comment WHERE comment.city = city.id AND comment.note = 0 AND city.talk = 1) AS comments, (SELECT question FROM poll WHERE poll.city = city.id) AS poll, (SELECT rev FROM photo WHERE photo.city = city.id AND cover = 1 AND hidden = 0) AS cover, (SELECT json_object('by', a.name, 'text', substr(comment.text, 1, 160)) FROM comment JOIN account AS a ON a.id = comment.account WHERE city.talk = 1 AND comment.city = city.id AND comment.note = 0 AND comment.account != city.account ORDER BY comment.id DESC LIMIT 1) AS last FROM city JOIN account ON account.id = city.account";
  private city = (r: Record<string, unknown>): City => ({ id: r.id as string, name: r.name as string, by: r.by as string, rev: r.rev as string, size: r.size as number, picture: !!r.picture, created: r.created as number, updated: r.updated as number, listed: r.listed === 1, buildings: r.buildings as number | null, population: r.population as number | null, talk: !!r.talk, likes: r.likes as number, comments: r.comments as number, early: r.early as number | null, helper: !!r.helper, poll: r.poll as string | null, cover: r.cover as string | null , last: r.last ? JSON.parse(r.last as string) as City['last'] : null});
  get(id: string): City | null {
    const r = this.sql(`${CityStore.ROW} WHERE city.id = ?`, id)[0];
    return r ? this.city(r) : null;
  }
  of(account: string): City[] {
    return this.sql(`${CityStore.ROW} WHERE city.account = ? ORDER BY updated DESC`, account).map((r) => ({ ...this.city(r), declined: r.listed === -1, doubted: r.listed === -2 }));
  }
  rename(account: string, id: string, name: string): boolean {
    if (!this.own(account, id)) return false;
    this.sql('UPDATE city SET fine = fine AND name = ?, name = ? WHERE id = ?', name, name, id);
    return true;
  }
  /** its owner puts it in the gallery or takes it out. Only the first time it counts as new there, so nobody gets to the top by doing it again */
  list(account: string, id: string, on: boolean, now: number): 'ok' | 'not-found' | 'links' {
    // one that is out because of reports, or for good, isn't theirs to move
    if (!this.sql('SELECT 1 FROM city WHERE id = ? AND account = ? AND listed >= 0', id, account).length) return 'not-found';
    if (!on && this.linksFull(account, id)) return 'links';
    if (on) this.sql('UPDATE city SET listed = 1, shown = COALESCE(shown, ?) WHERE id = ?', now, id); else this.sql('UPDATE city SET listed = 0 WHERE id = ?', id);
    return 'ok';
  }
  /** whoever runs the site takes one out for good (-1). Reports are dealt with by that */
  decline(id: string): boolean {
    const ok = !!this.sql('UPDATE city SET listed = -1 WHERE id = ? RETURNING id', id).length;
    if (ok) this.clear(id);
    return ok;
  }
  /** comments on or off. Switched off they are kept, and come back when it is switched on */
  ask(account: { id: string; name: string | null }, id: string, question: unknown, options: unknown, client: string, now: number): SayResult {
    const google = this.googleOf(account.id);
    const r = !account.name || !google ? 'no-name' : this.isBlocked(google) ? 'blocked' : this.talk.ask(account.id, google, id, question, options, client, now);
    if (r === 'ok') this.sql('UPDATE city SET fine = 0 WHERE id = ?', id); // the gallery shows the question: something new to look at
    return r;
  }
  vote(account: string, id: string, poll: number, option: number, client: string, now: number) { const g = this.googleOf(account); return !g || this.isBlocked(g) ? 'blocked' as const : this.talk.vote(account, g, id, poll, option, client, now); }
  setTalk(account: string, id: string, on: boolean): boolean {
    return !!this.sql('UPDATE city SET talk = ? WHERE id = ? AND account = ? RETURNING id', +on, id, account).length;
  }
  /** a city, or a comment (a number) */
  like(account: string, id: string | number, on: boolean, client: string, now: number): 'ok' | 'not-found' | 'blocked' | 'today' { const g = this.googleOf(account); return !g || this.isBlocked(g) ? 'blocked' : typeof id === 'number' ? this.talk.likeComment(account, g, id, on, client, now) : this.talk.like(account, g, id, on, client, now); }
  say(account: { id: string; name: string | null }, id: string, text: unknown, places: unknown, note: boolean, client: string, now: number, to: number | null = null): SayResult {
    const google = this.googleOf(account.id);
    return !account.name || !google ? 'no-name' : this.isBlocked(google) ? 'blocked' : this.talk.say(account.id, google, id, text, places, note, client, now, to);
  }
  /** may a photo be sent now? As with a city's file, the new one counts as trash until `finishPhoto` */
  startPhoto(account: { id: string; name: string | null }, city: string, client: string, now: number): StartResult {
    const google = this.googleOf(account.id);
    if (!account.name || !google) return { ok: false, error: 'no-name' };
    if (this.isBlocked(google)) return { ok: false, error: 'blocked' };
    if (this.stored() >= CITY.total) return { ok: false, error: 'busy' };
    const no = this.photos.start(account.id, google, city, client, now), rev = newRev();
    if (no) return { ok: false, error: no };
    this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', rev, now + HOUR);
    return { ok: true, id: city, rev };
  }
  /** its number, or null when its city or its mayor went meanwhile */
  finishPhoto(account: string, city: string, rev: string, size: number, w: number, h: number, now: number): number | null {
    if (this.isBlocked(this.googleOf(account)) || !this.sql('SELECT 1 FROM trash WHERE rev = ? AND due > ?', rev, now).length) return null;
    const id = this.photos.add(account, city, rev, size, w, h, now);
    if (id !== null) this.sql('DELETE FROM trash WHERE rev = ?', rev);
    return id;
  }
  /** `account` null: whoever runs the site takes it down */
  removePhoto(account: string | null, id: number, now: number): boolean {
    const rev = this.photos.remove(account, id);
    if (rev) this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', rev, now);
    return !!rev;
  }
  /** what moved last first, or the newest (`fresh`, and a mayor's own page); `from`: how many came before, `more`: the same for the next page; `mayor` when it is asked `by` one, null for nobody with a city there */
  gallery(from: number | null, { q, by, fresh }: Find = {}): { cities: City[]; more: number | null; mayor?: Mayor | null } {
    // ponytail: pages by how many came before, as in `liked`: a city that moves up meanwhile comes twice, and the page drops it
    const start = from ?? 0, order = `ORDER BY ${fresh || by ? 'COALESCE(city.shown, city.created)' : CityStore.MOVED} DESC, city.rowid DESC`;
    let r: Record<string, unknown>[];
    if (q) {
      // SQLite knows upper and lower case only of Latin letters, so the names are compared here
      // ponytail: every listed name is read for a search; a table of words (FTS5) when there are tens of thousands
      const fold = (s: string) => s.normalize('NFKC').toLowerCase(), words = fold(q).split(/\s+/).filter(Boolean);
      const hits = this.sql(`SELECT city.rowid AS n, city.name, account.name AS by FROM city JOIN account ON account.id = city.account WHERE city.listed = 1 ${order}`)
        .filter((c) => { const s = fold(`${c.name} ${c.by}`); return words.every((w) => s.includes(w)); }).slice(start, start + CITY.page + 1).map((c) => c.n as number);
      r = hits.length ? this.sql(`${CityStore.ROW} WHERE city.rowid IN (${hits.map(() => '?').join()}) ${order}`, ...hits) : [];
    } else r = this.sql(`${CityStore.ROW} WHERE city.listed = 1${by ? ' AND city.account = (SELECT id FROM account WHERE name = ?)' : ''} ${order} LIMIT ? OFFSET ?`, ...(by ? [by] : []), CITY.page + 1, start);
    return { ...(by && { mayor: this.mayor(by) }), cities: r.slice(0, CITY.page).map(this.city), more: r.length > CITY.page ? start + CITY.page : null };
  }
  /** the cities somebody likes, the last one first, for nobody but them. One that only people with the link see is there too: they had it */
  // ponytail: pages by how many came before, so one city may be missed when a like is taken back while turning them; by time and city if that ever matters
  liked(account: string, from: number): { cities: City[]; more: number | null } {
    const r = this.sql(`${CityStore.ROW} JOIN liked AS mine ON mine.city = city.id WHERE mine.account = ? ORDER BY MAX(mine.at, mine.back) DESC, city.rowid DESC LIMIT ? OFFSET ?`, account, CITY.page + 1, from);
    return { cities: r.slice(0, CITY.page).map(this.city), more: r.length > CITY.page ? from + CITY.page : null };
  }
  mayor(name: string): Mayor | null {
    const r = this.sql('SELECT account.name, account.early, account.helper, COUNT(*) AS cities, COUNT(city.population) AS told, SUM(city.population) AS population, SUM((SELECT COUNT(*) FROM liked WHERE liked.city = city.id)) AS likes FROM city JOIN account ON account.id = city.account WHERE city.listed = 1 AND account.name = ? GROUP BY account.id', name)[0];
    return r ? { name: r.name as string, cities: r.cities as number, population: r.told === r.cities ? (r.population as number) : null, likes: r.likes as number, early: r.early as number | null, helper: !!r.helper } : null;
  }
  /** `account` null: whoever runs the site takes it down */
  remove(account: string | null, id: string, now: number): boolean {
    const r = this.sql('SELECT account, rev FROM city WHERE id = ?', id)[0];
    if (!r || (account !== null && r.account !== account)) return false;
    this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', r.rev as string, now);
    for (const rev of this.photos.dropCity(id)) this.sql('INSERT INTO trash (rev, due) VALUES (?, ?)', rev, now);
    this.clear(id);
    this.talk.dropCity(id);
    this.sql('DELETE FROM city WHERE id = ?', id);
    return true;
  }
  /** everything of an account that goes away. Its uploads and comments still count for the day, and a block stays. */
  removeAll(account: string, now: number) {
    for (const c of this.sql('SELECT id FROM city WHERE account = ?', account)) this.remove(account, c.id as string, now);
    this.talk.dropAccount(account);
  }
  /** whoever shared this city, wrote this comment (a number) or added this photo, loses all of theirs and can't share or write again, with a new account neither */
  block(id: About, now: number, spare?: string): boolean {
    const account = typeof id === 'object' ? this.photos.owner(id.photo) : typeof id === 'number' ? this.talk.writer(id) : (this.sql('SELECT account FROM city WHERE id = ?', id)[0]?.account as string | undefined), google = account && this.googleOf(account);
    if (!google || account === spare) return false;
    this.sql('INSERT OR IGNORE INTO blocked (google, at) VALUES (?, ?)', google, now);
    this.removeAll(account, now);
    return true;
  }
  /** a report of a city, of a comment (a number) or of a photo, by anyone. Counted first, so that the answer never tells whether it is there */
  tell(about: About, reason: string, client: string, now: number): 'ok' | 'reports' {
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM told WHERE client = ?', client) >= CITY.reportsPerClientDay || this.count('SELECT COUNT(*) AS n FROM told') >= CITY.reportsPerDay) return 'reports';
    this.sql('INSERT INTO told (client, at) VALUES (?, ?)', client, now);
    if (typeof about === 'object') this.photos.report(about.photo, reason, client, now); else if (typeof about === 'number') this.talk.report(about, reason, now); else if (this.report(about, reason, now)) this.doubt(about, client);
    return 'ok';
  }
  /** reported from enough addresses, it leaves the gallery; not when it was looked at as it is now. The link still works */
  private doubt(id: string, client: string) {
    if (!this.sql('SELECT 1 FROM city WHERE id = ? AND listed = 1 AND fine = 0', id).length) return;
    this.sql('INSERT OR IGNORE INTO doubt (city, client) VALUES (?, ?)', id, client);
    const likes = this.count('SELECT COUNT(*) AS n FROM liked WHERE city = ?', id);
    if (this.count('SELECT COUNT(*) AS n FROM doubt WHERE city = ?', id) < Math.min(CITY.hideAtMost, CITY.hideAt + Math.floor(likes / CITY.hidePerLikes))) return;
    this.sql('UPDATE city SET listed = -2 WHERE id = ?', id);
    this.sql('DELETE FROM doubt WHERE city = ?', id);
  }
  private clear(id: string) { for (const t of ['report', 'doubt']) this.sql(`DELETE FROM ${t} WHERE city = ?`, id); }
  report(id: string, reason: string, now: number): boolean {
    if (!this.sql('SELECT 1 FROM city WHERE id = ?', id).length) return false;
    // the first half and the newest half stay: neither early nor late nonsense can push everything else out
    if (this.count('SELECT COUNT(*) AS n FROM report WHERE city = ?', id) >= CITY.reports) this.sql('DELETE FROM report WHERE rowid = (SELECT rowid FROM report WHERE city = ? ORDER BY rowid LIMIT 1 OFFSET ?)', id, CITY.reports / 2);
    this.sql('INSERT INTO report (city, reason, at) VALUES (?, ?, ?)', id, reason, now);
    return true;
  }
  reported = (): number => this.count('SELECT COUNT(DISTINCT city) AS n FROM report');
  reports(): Report[] {
    // a line per city, so that many reports of one can't push another out of sight; the newest first
    return this.sql("SELECT report.city, group_concat(report.reason, char(10)) AS reasons, COUNT(*) AS n, MAX(report.at) AS at, city.listed = -2 AS doubted, city.name, account.name AS by FROM report JOIN city ON city.id = report.city JOIN account ON account.id = city.account GROUP BY report.city ORDER BY at DESC LIMIT 200") as unknown as Report[];
  }
  /** reports looked at and found harmless: it is back, and reports don't hide it again unless its owner changes it */
  settle(id: string) { this.sql('UPDATE city SET fine = 1, listed = CASE listed WHEN -2 THEN 1 ELSE listed END WHERE id = ?', id); this.clear(id); }

  /** 300 at once: a file store deletes 1,000 names in one go, and each may be one of three */
  due = (now: number): string[] => this.sql('SELECT rev FROM trash WHERE due <= ? ORDER BY due LIMIT 300', now).map((r) => r.rev as string);
  gone(revs: string[]) { for (const r of revs) this.sql('DELETE FROM trash WHERE rev = ?', r); }
  /** uploads count for a day, reports, comments and photos too */
  forget(now: number) { for (const t of ['sent', 'told']) this.sql(`DELETE FROM ${t} WHERE at <= ?`, now - DAY); this.talk.forget(now); this.photos.forget(now); }
  /** when there is something to clear away next */
  nextDue(): number | null {
    // one question each: Cloudflare's SQLite takes no more than five SELECTs joined by UNION
    const at = (['trash', 'sent', 'said', 'told', 'snapped', 'pressed'] as const).map((t) => (t === 'trash' ? this.sql('SELECT MIN(due) AS n FROM trash') : this.sql(`SELECT MIN(at) + ? AS n FROM ${t}`, DAY))[0].n as number | null).filter((n) => n !== null);
    return at.length ? Math.min(...at) : null;
  }
}
