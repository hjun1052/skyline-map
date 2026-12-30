// Likes, comments and polls on shared cities: what is kept, and who may do what with it. A part of CityStore (city-core.ts), in the
// same database, so that a city or an account and what belongs to it go in one step. No Cloudflare types here either.
import type { Sql } from './account-core';
import { placesIn } from '../src/places';

export const TALK = { text: 500, places: 10, placeName: 80, /** of a line drawn on the map */ corners: 30, notes: 30, page: 20, replies: 50, perAccountDay: 50, perClientDay: 100, perDay: 2000, /** likes and votes */ pressesPerAccountDay: 100, pressesPerClientDay: 300, reports: 20, lines: 30, news: 30, homes: 300, question: 120, option: 60, options: 4 };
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

/** one line of so many characters at most, with something to read in it */
export function oneLine(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string' || raw.length > 4 * max + 160) return null;
  const s = visible(raw).replace(/\s+/g, ' ');
  return s && /[\p{L}\p{N}\p{S}]/u.test(s) && [...s].length <= max ? s : null;
}

/** an answer to choose, and where on the map it is, if it is anywhere */
export interface PollOption { text: string; x?: number; z?: number }
/** `id`: when it was put there, so that a vote can't end up in the one after it. `mine`: the reader's own vote. `votes`: for each option, null until the reader has voted; whoever shared the city sees them at once */
export interface Poll { id: number; question: string; options: PollOption[]; n: number; mine: number | null; votes: number[] | null }
export function pollOptions(raw: unknown): PollOption[] | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > TALK.options) return null;
  const out: PollOption[] = [];
  for (const o of raw as (Partial<PollOption> | null)[]) {
    const text = oneLine(o?.text, TALK.option), placed = o?.x !== undefined || o?.z !== undefined;
    if (!text || out.some((p) => p.text === text) || (placed && !(metres(o!.x) && metres(o!.z)))) return null;
    out.push(placed ? { text, x: o!.x, z: o!.z } : { text });
  }
  return out;
}
const metres = (v: unknown): v is number => Number.isInteger(v) && Math.abs(v as number) <= 131_072;

/** a place a comment names: 📍 and its name stand in the text; where it is, in the game's metres from the middle of the map */
export interface Place { name: string; x: number; z: number; /** a line that was drawn there: its corners */ line?: [number, number][]; /** the building where whoever wrote it would like to live */ home?: true }
/** where somebody would like to live, by their newest comment that says so; `id`: that comment */
export interface Home { id: number; by: string; name: string; x: number; z: number }
const drawn = (v: unknown): v is [number, number][] => Array.isArray(v) && v.length > 1 && v.length <= TALK.corners && v.every((p) => Array.isArray(p) && p.length === 2 && p.every(metres));
/** those that the text really names; null: something that isn't a list of places */
export function commentPlaces(raw: unknown, text: string): Place[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > TALK.places) return null;
  const out: Place[] = [];
  for (const p of raw as (Partial<Place> | null)[]) {
    const name = commentText(p?.name);
    if (!name || name.includes('\n') || [...name].length > TALK.placeName || !metres(p!.x) || !metres(p!.z) || (p!.line !== undefined && !drawn(p!.line)) || (p!.home !== undefined && (p!.home !== true || p!.line))) return null;
    if (!out.some((q) => q.name === name)) out.push({ name, x: p!.x, z: p!.z, ...(p!.line && { line: p!.line }), ...(p!.home && { home: true }) });
  }
  const named = placesIn(text, out);
  return named.filter((p) => p.home).length > 1 ? null : named;
}

/** `mine`: the reader wrote it; `host`: whoever shared the city did; `staff`: whoever runs the site did; `loved`: whoever shared the city likes it;
 *  `replies`: the oldest first, only at a comment that isn't one itself */
export interface Comment { id: number; by: string; text: string; places: Place[]; at: number; mine: boolean; host: boolean; staff: boolean; likes: number; liked: boolean; loved: boolean; replies?: Comment[] }
/** `notes`: what whoever shared the city put on its map, all of them on the first page, also with the comments off; `n` counts the comments; `poll`: also there with them off */
export interface Talk { poll?: Poll; on: boolean; likes: number; liked: boolean; n: number; notes: Comment[]; /** the newest first, whatever page was asked for */ homes: Home[]; comments: Comment[]; more: number | null }
export interface CommentReport { comment: number; text: string; by: string; city: string; name: string; reasons: string; n: number; at: number }
/** what others did with the reader's cities and comments, and which cities the reader likes got a newer map. Who likes something stays unsaid, but for the mayor of the city: that is shown under the comment too.
 *  `by`, `text`: of a comment or a reply, or a poll's question; `n`: how many like it, or voted; `fresh`: since the notifications were last opened */
export interface News { kind: 'comment' | 'reply' | 'city-liked' | 'liked' | 'loved' | 'voted' | 'updated'; city: string; name: string; at: number; fresh: boolean; comment?: number; by?: string; text?: string; n?: number }
export type SayResult = 'ok' | 'full' | 'invalid' | 'not-found' | 'off' | 'no-name' | 'blocked' | 'today' | 'busy';

export class TalkStore {
  constructor(private sql: Sql) {
    sql('CREATE TABLE IF NOT EXISTS liked (city TEXT NOT NULL, account TEXT NOT NULL, PRIMARY KEY (city, account)) WITHOUT ROWID');
    sql('CREATE INDEX IF NOT EXISTS liked_account ON liked (account)');
    // a number is never used again, so a report can't end up on another comment
    sql('CREATE TABLE IF NOT EXISTS comment (id INTEGER PRIMARY KEY AUTOINCREMENT, city TEXT NOT NULL, account TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)');
    // added later: the places as JSON, NULL for none; and whether it is a note of whoever shared the city; the comment it answers
    const has = new Set(sql('PRAGMA table_info(comment)').map((c) => c.name));
    for (const [name, type] of [['places', 'TEXT'], ['note', 'INTEGER NOT NULL DEFAULT 0'], ['parent', 'INTEGER']]) if (!has.has(name)) sql(`ALTER TABLE comment ADD COLUMN ${name} ${type}`);
    sql('DROP INDEX IF EXISTS comment_city'); // without the notes, before 2026-12-26
    sql('CREATE INDEX IF NOT EXISTS comment_page ON comment (city, note, id)');
    sql('CREATE INDEX IF NOT EXISTS comment_account ON comment (account)');
    sql('CREATE INDEX IF NOT EXISTS comment_parent ON comment (parent) WHERE parent IS NOT NULL');
    sql('CREATE TABLE IF NOT EXISTS comment_liked (comment INTEGER NOT NULL, account TEXT NOT NULL, PRIMARY KEY (comment, account)) WITHOUT ROWID');
    sql('CREATE INDEX IF NOT EXISTS comment_liked_account ON comment_liked (account)');
    // added later: when, for the notifications; 0 is before that
    for (const t of ['liked', 'comment_liked']) if (!sql(`PRAGMA table_info(${t})`).some((c) => c.name === 'at')) sql(`ALTER TABLE ${t} ADD COLUMN at INTEGER NOT NULL DEFAULT 0`);
    // later still: when a like was given again; what its giver hears of the city starts there
    for (const t of ['liked', 'comment_liked']) if (!sql(`PRAGMA table_info(${t})`).some((c) => c.name === 'back')) sql(`ALTER TABLE ${t} ADD COLUMN back INTEGER NOT NULL DEFAULT 0`);
    sql('CREATE TABLE IF NOT EXISTS comment_report (comment INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS comment_report_comment ON comment_report (comment)');
    // one for a city; the options as JSON. A changed vote keeps the time of the first one: it is no news
    sql('CREATE TABLE IF NOT EXISTS poll (city TEXT PRIMARY KEY, question TEXT NOT NULL, options TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID');
    sql('CREATE TABLE IF NOT EXISTS vote (city TEXT NOT NULL, account TEXT NOT NULL, option INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (city, account)) WITHOUT ROWID');
    sql('CREATE INDEX IF NOT EXISTS vote_account ON vote (account)');
    // for the daily limits, as `sent` in city-core.ts
    sql('CREATE TABLE IF NOT EXISTS said (google TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS said_at ON said (at)');
    // the same for likes and votes
    sql('CREATE TABLE IF NOT EXISTS pressed (google TEXT NOT NULL, client TEXT NOT NULL, at INTEGER NOT NULL)');
    sql('CREATE INDEX IF NOT EXISTS pressed_at ON pressed (at)');
    // when a like that was taken back was given (`what`: a city, or # and a comment): given again it keeps that time, so that it is no news twice
    sql('CREATE TABLE IF NOT EXISTS unliked (account TEXT NOT NULL, what TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account, what)) WITHOUT ROWID');
  }
  private count = (q: string, ...v: (string | number)[]) => Number(this.sql(q, ...v)[0].n);

  /** what a reader sees under a city, the newest first; `reader` null: nobody is signed in. Switched off, nobody sees the comments. */
  // ponytail: likes and comments are counted each time; keep the numbers in `city` if one ever has tens of thousands
  read(city: string, reader: string | null, before: number | null, staff?: string): Talk | null {
    const c = this.sql('SELECT account, talk FROM city WHERE id = ?', city)[0];
    if (!c) return null;
    const by = 'EXISTS (SELECT 1 FROM comment_liked AS l WHERE l.comment = comment.id AND l.account = ?)';
    const rows = (where: string, ...v: (string | number)[]) => this.sql(`SELECT comment.id, comment.text, comment.places, comment.at, comment.account, account.name AS by, (SELECT COUNT(*) FROM comment_liked AS l WHERE l.comment = comment.id) AS likes, ${by} AS liked, ${by} AS loved
      FROM comment JOIN account ON account.id = comment.account WHERE ${where}`, reader ?? '', c.account as string, ...v);
    const some = (note: number, limit: number) => rows('comment.city = ? AND comment.note = ? AND comment.parent IS NULL AND comment.id < ? ORDER BY comment.id DESC LIMIT ?', city, note, before ?? Number.MAX_SAFE_INTEGER, limit);
    const out = (x: Record<string, unknown>): Comment => ({ id: x.id as number, by: x.by as string, text: x.text as string, places: x.places ? JSON.parse(x.places as string) as Place[] : [], at: x.at as number, mine: x.account === reader, host: x.account === c.account, staff: x.account === staff, likes: x.likes as number, liked: !!x.liked, loved: !!x.loved && x.account !== c.account });
    const r = c.talk ? some(0, TALK.page + 1) : [], poll = this.poll(city, reader);
    return {
      ...(poll && { poll }),
      on: !!c.talk, likes: this.count('SELECT COUNT(*) AS n FROM liked WHERE city = ?', city), liked: !!reader && !!this.sql('SELECT 1 FROM liked WHERE city = ? AND account = ?', city, reader).length,
      n: c.talk ? this.count('SELECT COUNT(*) AS n FROM comment WHERE city = ? AND note = 0', city) : 0,
      notes: before === null ? some(1, TALK.notes).map(out) : [],
      homes: c.talk ? this.homes(city) : [],
      comments: r.slice(0, TALK.page).map((x) => ({ ...out(x), replies: rows('comment.parent = ? ORDER BY comment.id', x.id as number).map(out) })),
      more: r.length > TALK.page ? (r[TALK.page - 1].id as number) : null,
    };
  }
  /** one for each person: another one is a move, and the one before counts again when that comment is deleted. A quote in a name is escaped in the JSON, so nobody's text looks like the mark */
  private homes(city: string): Home[] {
    return this.sql(`SELECT MAX(comment.id) AS id, account.name AS by, comment.places FROM comment JOIN account ON account.id = comment.account
      WHERE comment.city = ? AND comment.note = 0 AND comment.places LIKE '%"home":true%' GROUP BY comment.account ORDER BY id DESC LIMIT ?`, city, TALK.homes)
      .map((r) => { const { name, x, z } = (JSON.parse(r.places as string) as Place[]).find((p) => p.home)!; return { id: r.id as number, by: r.by as string, name, x, z }; });
  }
  poll(city: string, reader: string | null): Poll | null {
    const p = this.sql('SELECT poll.*, city.account FROM poll JOIN city ON city.id = poll.city WHERE city = ?', city)[0];
    if (!p) return null;
    const options = JSON.parse(p.options as string) as PollOption[], votes = options.map(() => 0);
    for (const r of this.sql('SELECT option, COUNT(*) AS n FROM vote WHERE city = ? GROUP BY option', city)) votes[r.option as number] = r.n as number;
    const mine = (reader && (this.sql('SELECT option FROM vote WHERE city = ? AND account = ?', city, reader)[0]?.option as number | undefined)) ?? null;
    return { id: p.at as number, question: p.question as string, options, n: votes.reduce((a, b) => a + b, 0), mine: mine as number | null, votes: mine !== null || reader === p.account ? votes : null };
  }
  /** only whoever shared the city, one at a time. It counts as something written: a poll could be put up and taken down all day */
  ask(account: string, google: string, city: string, question: unknown, raw: unknown, client: string, now: number): SayResult {
    if (this.sql('SELECT account FROM city WHERE id = ?', city)[0]?.account !== account) return 'not-found';
    const q = oneLine(question, TALK.question), options = pollOptions(raw);
    if (!q || !options) return 'invalid';
    if (this.sql('SELECT 1 FROM poll WHERE city = ?', city).length) return 'full';
    const no = this.tired(google, client, now);
    if (no) return no;
    this.sql('INSERT INTO poll (city, question, options, at) VALUES (?, ?, ?, ?)', city, q, JSON.stringify(options), now);
    return 'ok';
  }
  /** one for each person, to be changed at will, but not by whoever asks */
  vote(account: string, google: string, city: string, poll: number, option: number, client: string, now: number): 'ok' | 'not-found' | 'invalid' | 'today' {
    const p = this.sql('SELECT poll.options, city.account FROM poll JOIN city ON city.id = poll.city WHERE city = ? AND at = ?', city, poll)[0];
    if (!p) return 'not-found';
    if (p.account === account || !Number.isInteger(option) || option < 0 || option >= JSON.parse(p.options as string).length) return 'invalid';
    if (!this.sql('SELECT 1 FROM vote WHERE city = ? AND account = ?', city, account).length && this.worn(google, client, now)) return 'today';
    this.sql('INSERT INTO vote (city, account, option, at) VALUES (?, ?, ?, ?) ON CONFLICT (city, account) DO UPDATE SET option = excluded.option', city, account, option, now);
    return 'ok';
  }
  /** the poll goes, with its votes; `account` null: whoever runs the site */
  unask(account: string | null, city: string): boolean {
    if (account !== null && this.sql('SELECT account FROM city WHERE id = ?', city)[0]?.account !== account) return false;
    this.sql('DELETE FROM vote WHERE city = ?', city);
    return !!this.sql('DELETE FROM poll WHERE city = ? RETURNING city', city).length;
  }
  like(account: string, google: string, city: string, on: boolean, client: string, now: number): 'ok' | 'not-found' | 'today' {
    if (!this.sql('SELECT 1 FROM city WHERE id = ?', city).length) return 'not-found';
    return this.press('liked', 'city', city, city, account, google, on, client, now);
  }
  /** one that is to be seen: with the comments off, only the notes are */
  likeComment(account: string, google: string, id: number, on: boolean, client: string, now: number): 'ok' | 'not-found' | 'today' {
    if (!this.sql('SELECT 1 FROM comment JOIN city ON city.id = comment.city WHERE comment.id = ? AND (city.talk = 1 OR comment.note = 1)', id).length) return 'not-found';
    return this.press('comment_liked', 'comment', id, `#${id}`, account, google, on, client, now);
  }
  private press(table: 'liked' | 'comment_liked', key: 'city' | 'comment', id: string | number, what: string, account: string, google: string, on: boolean, client: string, now: number): 'ok' | 'today' {
    const at = this.sql(`SELECT at FROM ${table} WHERE ${key} = ? AND account = ?`, id, account)[0]?.at as number | undefined;
    if (on === (at !== undefined)) return 'ok';
    if (!on) {
      this.sql(`DELETE FROM ${table} WHERE ${key} = ? AND account = ?`, id, account);
      this.sql('INSERT OR REPLACE INTO unliked (account, what, at) VALUES (?, ?, ?)', account, what, at!);
      return 'ok';
    }
    if (this.worn(google, client, now)) return 'today';
    const first = this.sql('DELETE FROM unliked WHERE account = ? AND what = ? RETURNING at', account, what)[0]?.at as number | undefined;
    this.sql(`INSERT INTO ${table} (${key}, account, at, back) VALUES (?, ?, ?, ?)`, id, account, first ?? now, first === undefined ? 0 : now);
    return 'ok';
  }
  /** as `tired`, for likes and votes. No limit for all together: a few could use up everybody's */
  private worn(google: string, client: string, now: number): boolean {
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM pressed WHERE google = ?', google) >= TALK.pressesPerAccountDay || this.count('SELECT COUNT(*) AS n FROM pressed WHERE client = ?', client) >= TALK.pressesPerClientDay) return true;
    this.sql('INSERT INTO pressed (google, client, at) VALUES (?, ?, ?)', google, client, now);
    return false;
  }
  /** who hears of a comment under a city: whoever shared it, and who is in the conversation that it answers in */
  hears(by: string, city: string, to: number | null): string[] {
    const top = Number(this.sql('SELECT COALESCE(parent, id) AS n FROM comment WHERE id = ?', to ?? 0)[0]?.n ?? 0);
    return this.sql('SELECT account FROM city WHERE id = ? UNION SELECT account FROM comment WHERE id = ? UNION SELECT account FROM comment WHERE parent = ?', city, top, top).map((r) => r.account as string).filter((a) => a !== by);
  }
  /** the newest comments under the reader's cities, and in conversations after the reader said something there */
  private answers(me: string) {
    return this.sql(`SELECT comment.id AS comment, comment.text, comment.at, account.name AS by, city.id AS city, city.name, city.account = ? AS mine,
        (SELECT MIN(own.id) FROM comment AS own WHERE own.account = ? AND (own.id = comment.parent OR own.parent = comment.parent)) < comment.id AS answer
      FROM comment JOIN city ON city.id = comment.city JOIN account ON account.id = comment.account
      WHERE comment.id IN (SELECT id FROM comment WHERE note = 0 AND city IN (SELECT id FROM city WHERE account = ?)
          UNION SELECT id FROM comment WHERE parent IN (SELECT COALESCE(parent, id) FROM comment WHERE account = ?))
        AND comment.account != ? AND city.talk = 1 AND (mine OR answer) ORDER BY comment.id DESC LIMIT ?`, me, me, me, me, me, TALK.news)
      .map((r) => ({ mine: !!r.mine, kind: r.answer ? 'reply' : 'comment', city: r.city, name: r.name, at: r.at, comment: r.comment, by: r.by, text: r.text }));
  }
  /** cities somebody likes that got a newer file after that; one that is hidden is no news. `created`: for likes from before their time was kept */
  private static UPDATED = 'city.id AS city, city.name, city.updated AS at FROM liked JOIN city ON city.id = liked.city WHERE liked.account = ? AND city.account != ? AND city.listed >= 0 AND city.updated > MAX(liked.at, liked.back, city.created)';
  /** the newest first. Nothing is kept for this but when a like was given and when the reader last looked: what is taken back or deleted is gone from here too */
  // ponytail: found anew each time, from the reader's own cities and comments; a table of its own if someone ever has tens of thousands of comments under theirs
  news(me: string): News[] {
    const seen = Number(this.sql('SELECT seen FROM account WHERE id = ?', me)[0]?.seen ?? 0), said = this.answers(me);
    const city = this.sql(`SELECT city.id AS city, city.name, COUNT(*) AS n, MAX(liked.at) AS at FROM city JOIN liked ON liked.city = city.id
      WHERE city.account = ? AND liked.account != ? GROUP BY city.id HAVING MAX(liked.at) > 0`, me, me).map((r) => ({ kind: 'city-liked', ...r }));
    const comment = this.sql(`SELECT comment.id AS comment, comment.text, city.id AS city, city.name, COUNT(*) AS n, MAX(l.at) AS at, l.account = city.account AS mayor
      FROM comment JOIN comment_liked AS l ON l.comment = comment.id JOIN city ON city.id = comment.city
      WHERE comment.account = ? AND l.account != ? AND (city.talk = 1 OR comment.note = 1) GROUP BY comment.id, mayor HAVING MAX(l.at) > 0 ORDER BY at DESC LIMIT ?`, me, me, TALK.news)
      .map(({ mayor, ...r }) => ({ kind: mayor ? 'loved' : 'liked', ...r }));
    const voted = this.sql(`SELECT 'voted' AS kind, city.id AS city, city.name, poll.question AS text, COUNT(*) AS n, MAX(vote.at) AS at
      FROM city JOIN poll ON poll.city = city.id JOIN vote ON vote.city = city.id WHERE city.account = ? GROUP BY city.id`, me);
    const updated = this.sql(`SELECT 'updated' AS kind, ${TalkStore.UPDATED} ORDER BY at DESC LIMIT ?`, me, me, TALK.news);
    return ([...said.map(({ mine: _, ...r }) => r), ...city, ...comment, ...voted, ...updated] as Omit<News, 'fresh'>[]).sort((a, b) => b.at - a.at).slice(0, TALK.news).map((x) => ({ ...x, fresh: x.at > seen }));
  }
  /** how much of that is newer than `at`, for a mail; `city`: the reader's own city, when it is all about that one */
  since(me: string, at: number): { comments: string; likes: number; votes: number; updates: number; city: string | null } | null {
    const said = this.answers(me).filter((x) => (x.at as number) > at), about = new Map<string, string | null>(said.map((x) => [x.city as string, x.mine ? x.name as string : null]));
    let likes = 0;
    for (const r of this.sql(`SELECT city.id, city.name, city.account = ? AS mine, COUNT(*) AS n FROM (
        SELECT liked.city, liked.account, liked.at FROM liked JOIN city ON city.id = liked.city WHERE city.account = ?
        UNION ALL SELECT comment.city, l.account, l.at FROM comment JOIN comment_liked AS l ON l.comment = comment.id JOIN city ON city.id = comment.city WHERE comment.account = ? AND (city.talk = 1 OR comment.note = 1)
      ) AS x JOIN city ON city.id = x.city WHERE x.account != ? AND x.at > ? GROUP BY city.id`, me, me, me, me, at)) { likes += r.n as number; about.set(r.id as string, r.mine ? r.name as string : null); }
    let votes = 0;
    for (const r of this.sql('SELECT city.id, city.name, COUNT(*) AS n FROM city JOIN vote ON vote.city = city.id WHERE city.account = ? AND vote.at > ? GROUP BY city.id', me, at)) { votes += r.n as number; about.set(r.id as string, r.name as string); }
    const updated = this.sql(`SELECT ${TalkStore.UPDATED} AND city.updated > ?`, me, me, at);
    for (const r of updated) about.set(r.city as string, null);
    return about.size ? { comments: said.length < TALK.news ? String(said.length) : `${TALK.news}+`, likes, votes, updates: updated.length, city: about.size === 1 ? [...about.values()][0] : null } : null;
  }
  /** the notifications, which count as seen from now on */
  look(me: string, now: number): News[] { const news = this.news(me); this.sql('UPDATE account SET seen = ? WHERE id = ?', now, me); return news; }
  /** `google`: as for uploads, a new account gives no new comments for the day. `note`: only whoever shared the city, with a place, so many for a city.
   *  `to`: the comment it answers; an answer to an answer stands under the same comment */
  say(account: string, google: string, city: string, raw: unknown, named: unknown, note: boolean, client: string, now: number, to: number | null = null): SayResult {
    const c = this.sql('SELECT account, talk FROM city WHERE id = ?', city)[0], text = commentText(raw), places = text ? commentPlaces(named, text) : null;
    if (!c) return 'not-found';
    if (note) for (const p of places ?? []) delete p.home; // a note is about the place, not about who lives there
    if (!c.talk && !note) return 'off';
    if (!text || !places || (note && (c.account !== account || !places.length || this.count('SELECT COUNT(*) AS n FROM comment WHERE city = ? AND note = 1', city) >= TALK.notes))) return 'invalid';
    const over = to === null ? null : this.sql('SELECT COALESCE(parent, id) AS id FROM comment WHERE id = ? AND city = ? AND note = 0', to, city)[0]?.id as number | undefined;
    if (over === undefined) return 'not-found';
    if (over !== null && note) return 'invalid';
    if (over !== null && this.count('SELECT COUNT(*) AS n FROM comment WHERE parent = ?', over) >= TALK.replies) return 'full';
    const no = this.tired(google, client, now);
    if (no) return no;
    this.sql('INSERT INTO comment (city, account, text, places, note, at, parent) VALUES (?, ?, ?, ?, ?, ?, ?)', city, account, text, places.length ? JSON.stringify(places) : null, +note, now, over);
    return 'ok';
  }
  /** whether the day's limits are reached; if not, this counts as one more */
  private tired(google: string, client: string, now: number): 'today' | 'busy' | null {
    this.forget(now);
    if (this.count('SELECT COUNT(*) AS n FROM said WHERE google = ?', google) >= TALK.perAccountDay || this.count('SELECT COUNT(*) AS n FROM said WHERE client = ?', client) >= TALK.perClientDay) return 'today';
    if (this.count('SELECT COUNT(*) AS n FROM said') >= TALK.perDay) return 'busy';
    this.sql('INSERT INTO said (google, client, at) VALUES (?, ?, ?)', google, client, now);
    return null;
  }
  writer = (id: number) => this.sql('SELECT account FROM comment WHERE id = ?', id)[0]?.account as string | undefined;
  /** by whoever wrote it, whoever shared the city, or (`account` null) whoever runs the site */
  unsay(account: string | null, id: number): boolean {
    const c = this.sql('SELECT comment.account, city.account AS host FROM comment JOIN city ON city.id = comment.city WHERE comment.id = ?', id)[0];
    if (!c || (account !== null && c.account !== account && c.host !== account)) return false;
    this.drop('id = ?', id);
    return true;
  }
  /** comments with their answers, and what belongs to them */
  private drop(where: string, value: string | number) {
    const ids = `SELECT id FROM comment WHERE ${where} UNION SELECT id FROM comment WHERE parent IN (SELECT id FROM comment WHERE ${where})`;
    for (const t of ['comment_report', 'comment_liked']) this.sql(`DELETE FROM ${t} WHERE comment IN (${ids})`, value, value);
    this.sql(`DELETE FROM unliked WHERE what IN (SELECT '#' || id FROM (${ids}))`, value, value);
    this.sql(`DELETE FROM comment WHERE id IN (${ids})`, value, value);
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
    this.drop('city = ?', city);
    for (const t of ['liked', 'vote', 'poll']) this.sql(`DELETE FROM ${t} WHERE city = ?`, city);
    this.sql('DELETE FROM unliked WHERE what = ?', city);
  }
  dropAccount(account: string) {
    this.drop('account = ?', account);
    for (const t of ['comment_liked', 'liked', 'vote', 'unliked']) this.sql(`DELETE FROM ${t} WHERE account = ?`, account);
  }
  /** what was written counts for a day */
  forget(now: number) { for (const t of ['said', 'pressed']) this.sql(`DELETE FROM ${t} WHERE at <= ?`, now - DAY); }
}
