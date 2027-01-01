/**
 * Level 2 personal history store (docs/LEVEL_2.md, D-053): exact prompts and agents' final messages, on this computer
 * only. Never imported by the Level 1 path: the reporter loads it only when personal history is on.
 *
 * - SQLite (`node:sqlite`, built into Node.js) in the owner-only personal folder. Rollback journal and
 *   `secure_delete`, so deleted text is overwritten rather than left in free pages.
 * - Every text (prompt, response, title) is encrypted with AES-256-GCM: a random 96-bit nonce per value, and the
 *   session, turn and kind as associated data, so a value cannot be moved to another row unnoticed.
 * - A contentless full-text index (FTS5) makes the history searchable by whole words. It holds a keyed hash of each
 *   word (HMAC-SHA-256 with a key derived from the store key), never the words themselves; it is deleted with the turns
 *   it indexes and rebuilt so that no deleted entry remains.
 * - Bounded: text is cut at `MAX_TEXT_BYTES` before it arrives; conversations older than the retention period, and the
 *   oldest ones beyond the size cap, are deleted.
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { isToolRun, type Provider } from './event.js';
import { createGithubCache, type GithubCache } from './personal-github.js';
import { createLibrary, type Library } from './personal-library.js';
import type { UsageSurface } from './personal-usage.js';
import { noteRecording, pauses, reportTime, type Span, type TimeReport } from './time-report.js';
import { reportUsage, usageDays, usageSince, type UsageFilter, type UsageReport, type UsageTotals } from './usage-report.js';

export type ResponseStatus = 'final' | 'none' | 'missing' | 'failed' | 'unavailable';

export interface Turn {
  readonly seq: number;
  readonly turn_key: string | null;
  readonly prompt_at: string | null;
  readonly prompt: string | null;
  readonly prompt_truncated: boolean;
  readonly response_at: string | null;
  readonly response: string | null;
  readonly response_truncated: boolean;
  /**
   * `final`: the agent's final message; `none`: the provider reported no message; `failed`: the provider reported that
   * the turn failed (Level 1 `agent_turn_failure`); `unavailable`: the turn ended, and this provider never gives A2A
   * its final message (Antigravity, D-073); `missing`: none observed (yet).
   */
  /** Texts that are stored but cannot be read any more. */
  readonly damaged?: readonly ('prompt' | 'response')[];
  readonly response_status: ResponseStatus;
  /** Level 1 activity categories counted during the turn (derived, not content). */
  readonly activity: Readonly<Record<string, number>>;
  /** The model the agent named for the turn (Antigravity's hooks only); null when it named none. */
  readonly model: string | null;
}

export interface Conversation {
  readonly session_ref: string;
  readonly provider: Provider;
  readonly first_at: string;
  readonly last_at: string;
  /** Derived locally from the first prompt's first line. */
  /** The name shown: the person's own name if set, otherwise the automatic title (D-060). */
  readonly title: string | null;
  /** Derived from the first prompt the person typed; null when none gives one. */
  readonly auto_title: string | null;
  /** The person's own name for the session, kept until they reset it; never overwritten by new prompts. */
  readonly custom_title: string | null;
  /** Where `project` comes from: the person's label for this conversation, or the repository label (D-040). */
  readonly project_source: 'custom' | 'repository' | null;
  readonly bookmarked: boolean;
  readonly turns: number;
  /** The repository label the person chose for the folder (D-040), if any; not content. */
  readonly project: string | null;
  /** The branch last seen, where the person also shares branches of the folder (D-040, D-075). */
  readonly branch: string | null;
  /** For the list's state (D-059): the last turn's response status, the last observed event, an observed end. */
  readonly last_turn_status: string | null;
  readonly last_event: { readonly type: string; readonly at: string } | null;
  readonly ended: boolean;
}

/** One Level 1 event of the conversation (metadata the reporter already receives; never content). */
export interface TimelineEvent {
  readonly at: string;
  readonly type: string;
  readonly activity: string | null;
}

/** One API request's token usage (D-061). `null` means the provider did not report it, never zero. */
export interface UsageRow {
  readonly at: string;
  readonly model: string | null;
  readonly input: number | null;
  /** True when `input` was calculated (Codex: input − cached), not reported. */
  readonly input_calculated: boolean;
  readonly cache_read: number | null;
  readonly cache_write: number | null;
  readonly output: number | null;
  readonly reasoning: number | null;
  readonly cost_usd: number | null;
  /** Which of Antigravity's programs sent it; null for the other agents and where A2A does not know. */
  readonly surface: UsageSurface | null;
}

/** Token sums over a set of requests; `missing_*` count requests where the provider did not report that number. */
export interface UsageSums {
  readonly requests: number;
  readonly input: number;
  readonly cache_read: number;
  readonly cache_write: number;
  readonly output: number;
  readonly reasoning: number;
  /** input + cache read + cache write + output. */
  readonly total: number;
  readonly cost_usd: number | null;
  readonly cost_requests: number;
  readonly missing_input: number;
  readonly missing_output: number;
  readonly missing_cache: number;
}

export interface ConversationPage {
  readonly conversation: Conversation;
  /** Turns in order; with paging, the latest `limit` turns before `before`. */
  readonly turns: Turn[];
  /** Level 1 events from the first returned turn on (all of them for the first page). */
  readonly timeline: TimelineEvent[];
  /** Earlier turns exist (load them with `before` = the first returned `seq`). */
  readonly has_earlier: boolean;
  /** The provider reported the end of the session (`session_end`). */
  readonly ended: boolean;
  /** The timeline reached its per-conversation cap; later events were not kept. */
  readonly timeline_capped: boolean;
  /** Token usage the agent exported for the same span (D-061), oldest first. */
  readonly usage: UsageRow[];
}

export interface FindOptions {
  readonly q?: string;
  readonly provider?: Provider;
  readonly project?: string;
  /** ISO dates: conversations active in [from, to). */
  readonly from?: string;
  readonly to?: string;
  readonly bookmarked?: boolean;
  /** Keep only conversations whose state passes (applied by the caller's state function). */
  readonly state?: (c: Conversation) => boolean;
  readonly sort?: 'relevance' | 'date';
  readonly offset?: number;
  readonly limit?: number;
}

export interface FindResult {
  readonly total: number;
  /** The normalized words searched for (for highlighting as text). */
  readonly terms: readonly string[];
  readonly results: readonly { readonly conversation: Conversation; readonly matched: readonly string[]; readonly hits: readonly SearchHit[] }[];
}

export interface SearchHit {
  readonly session_ref: string;
  readonly seq: number;
  readonly kind: 'prompt' | 'response';
  readonly at: string | null;
  readonly snippet: string;
}

export interface StoreStats {
  /** Goes up with everything written since the history was opened: a page that saw this number has nothing new to ask for. */
  readonly changes: number;
  readonly conversations: number;
  readonly turns: number;
  readonly bytes: number;
}

export interface PersonalStore {
  addPrompt(input: { provider: Provider; sessionRef: string; sessionId?: string; turnKey?: string; at: string; text: string; truncated: boolean }): 'stored' | 'duplicate';
  /** Sets, or adds to, the prompt of the turn that this turn end closed (`at`: when its hook started). Changes no other turn. */
  confirmPrompt(input: { sessionRef: string; at: string; text: string; truncated: boolean }): 'stored' | 'duplicate';
  addResponse(input: { provider: Provider; sessionRef: string; turnKey?: string; at: string; text: string | null; truncated: boolean }): 'stored' | 'duplicate';
  /** A Level 1 event of a session (D-057): kept in the conversation's timeline; a failure marks its turn. */
  addEvent(input: { provider: Provider; sessionRef: string; at: string; type: string; activity?: string; project?: string; branch?: string; model?: string }): void;
  /**
   * One request's token usage; a repeated `requestKey` is ignored. Usage is only added to a conversation the hooks already
   * recorded, never dated in the future and at most USAGE_PER_SESSION rows a conversation: the receiver is unauthenticated,
   * so a local process must not be able to create conversations or push real history out (acceptance test SEC-USAGE).
   */
  /** One or more requests, in one transaction. Usage never creates, moves or pushes out a conversation. */
  addUsage(...input: { provider: Provider; sessionRef: string; at: string; requestKey: string; model: string | null; promptId: string | null; input: number | null; inputCalculated: boolean; cacheRead: number | null; cacheWrite: number | null; output: number | null; reasoning: number | null; costUsd: number | null; surface?: UsageSurface }[]): ('stored' | 'duplicate' | 'refused')[];
  /** Changes whenever usage is added or deleted: for caching reports. */
  usageStamp(): string;
  /** Usage totals over time and by provider, model, project and session; local dates. */
  usageReport(filter?: UsageFilter): Promise<UsageReport>;
  usageSince(from: string): Promise<UsageTotals>;
  /** Usage per local day since a time; a day without any is absent, which means unknown. */
  usageDays(from: string): ReturnType<typeof usageDays>;
  /** Where time went (D-091). `notRecording`: when the reporter was not running; pauses are known here. */
  timeReport(filter?: UsageFilter, notRecording?: readonly Span[]): Promise<TimeReport>;
  /** Says that recording is on or off from now on. */
  noteRecording(on: boolean): void;
  /** Usage sums per local day, session and model in [since, until): the base of project and comparison views. */
  usageRows(since: string, until?: string): readonly (UsageSums & { readonly day: string; readonly session_ref: string; readonly provider: Provider; readonly model: string | null; readonly project: string | null })[];
  /** Models named for turns by the agent's hooks (Antigravity) since `since`, for agents that export no usage. */
  turnModels(since: string): readonly { readonly session_ref: string; readonly provider: Provider; readonly model: string }[];
  /** The person's own name for a conversation; null resets it to the automatic title. False if unknown or invalid. */
  rename(sessionRef: string, title: string | null): boolean;
  setBookmark(sessionRef: string, on: boolean): boolean;
  /** Conversations with events since `since`, with those events (bounded), for activity analytics (D-064). */
  activityInputs(since: string): import('./personal-activity.js').ActivityInput[];
  /** Changes whenever the timeline changes: for caching. */
  timelineStamp(): string;
  /** Search and filter conversations (D-063). */
  find(options: FindOptions): FindResult;
  /** The person's project label for a conversation; null returns to the repository label. Local only. */
  setProject(sessionRef: string, project: string | null): boolean;
  conversations(limit?: number, offset?: number): Conversation[];
  /** The whole conversation, or a page of it: the latest `limit` turns with `seq` below `before`. */
  /** One conversation's list entry. */
  conversationInfo(sessionRef: string): Conversation | undefined;
  conversation(sessionRef: string, page?: { readonly before?: number; readonly limit?: number }): ConversationPage | undefined;
  search(query: string, limit?: number): SearchHit[];
  /** The agent's own session ID, for its resume command (D-075); undefined for sessions recorded before it was kept. */
  sessionId(sessionRef: string): string | undefined;
  /** Branches observed for each session (D-075), newest first. */
  branches(sessionRefs: readonly string[]): readonly { readonly session_ref: string; readonly branch: string; readonly first_at: string; readonly last_at: string }[];
  /** Local days with observed events since `since`: for the calendar. */
  calendar(since: string): readonly { readonly day: string; readonly sessions: number; readonly prompts: number; readonly events: number; readonly agents: readonly Provider[] }[];
  /** Small encrypted values: the person's preferences and connection secrets (D-075). Null removes. */
  vault: { get(name: string): string | undefined; set(name: string, value: string | null): void };
  /** The person's own library (D-077); deleting history leaves it. */
  library: Library;
  /** What the GitHub connection last read (D-078). */
  github: GithubCache;
  deleteConversation(sessionRef: string): boolean;
  /** Every conversation; with `everything` also the library, budgets, destinations, saved settings and GitHub items. */
  deleteAll(everything?: boolean): void;
  /** Applies retention and the size cap; returns the number of conversations deleted. */
  purge(now?: Date): number;
  stats(): StoreStats;
  close(): void;
}

/** What the parts of the store share: prepared statements, one transaction, and texts sealed for one place only. */
export interface StoreAccess {
  q(sql: string): StatementSync;
  transaction<T>(work: () => T): T;
  seal(text: string, name: string): Buffer;
  open(value: unknown, name: string): string | undefined;
}

export interface StoreLimits {
  readonly retentionDays: number;
  readonly maxBytes: number;
}

const SCHEMA_VERSION = '8';
/** Per-conversation columns for lists: turn count, last turn status, last observed event, observed end. */
const LIST_COLUMNS = `(SELECT count(*) FROM turns t WHERE t.session_ref = c.session_ref) AS turns,
  (SELECT response_status FROM turns t WHERE t.session_ref = c.session_ref ORDER BY seq DESC LIMIT 1) AS last_turn_status,
  (SELECT type FROM timeline x WHERE x.session_ref = c.session_ref ORDER BY at DESC, id DESC LIMIT 1) AS last_event_type,
  (SELECT at FROM timeline x WHERE x.session_ref = c.session_ref ORDER BY at DESC, id DESC LIMIT 1) AS last_event_at,
  (SELECT branch FROM session_branches b WHERE b.session_ref = c.session_ref ORDER BY last_at DESC LIMIT 1) AS branch,
  EXISTS (SELECT 1 FROM timeline x WHERE x.session_ref = c.session_ref AND type = 'session_end') AS ended`;
/**
 * Timeline events kept per conversation. A full list keeps its older events, then a `not_kept` mark and the newest event: the
 * session's state stays true, and no report takes the time between for work (the page says so).
 */
export const TIMELINE_CAP = 20_000;
/** The limit before 0.2.12. It dropped every later event, so such a list has a hole where new events now follow. */
const OLD_TIMELINE_CAP = 5_000;
const CHECK_TEXT = 'a2a personal history';
const TITLE_CHARS = 80;
const LEAP_MS = 7 * 86_400_000;
const CONFIRM_LEAP_MS = 86_400_000;
const SNIPPET_CHARS = 160;
/** Different words of one text that search finds. Books have fewer; a 256 KB list of codes would keep the hooks waiting for a second (FA-02). */
const INDEXED_WORDS = 10_000;

/**
 * Opens (or creates) the store. `undefined` if the file cannot be opened, its schema is unknown, or it was written with
 * another key: nothing is changed then. Never throws.
 */
export async function openPersonalStore(file: string, givenKey: Buffer, limits: StoreLimits): Promise<PersonalStore | undefined> {
  if (givenKey.length !== 32) return undefined;
  // The store's own copy: the caller clears the buffer it passed (D-074).
  const key = Buffer.from(givenKey);
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await loadSqlite();
    db = new DatabaseSync(file);
    db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;');
    // An existing store is checked before anything is written to it.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !== undefined) {
      const version = db.prepare("SELECT v FROM meta WHERE k = 'schema'").get() as { v: Uint8Array } | undefined;
      const check = db.prepare("SELECT v FROM meta WHERE k = 'check'").get() as { v: Uint8Array } | undefined;
      const found = version === undefined ? undefined : Buffer.from(version.v).toString();
      const step = MIGRATIONS.findIndex(([version]) => version === found);
      if ((step === -1 && found !== SCHEMA_VERSION) || check === undefined || open(key, Buffer.from(check.v), 'check') !== CHECK_TEXT) {
        db.close();
        return undefined;
      }
      // Each version's step in turn; conversations are kept as they are.
      if (step !== -1) {
        for (const [, migrate] of MIGRATIONS.slice(step)) migrate(db, key);
        // Rebuilds the file, so nothing of the old encryption stays in unused pages.
        db.exec('VACUUM');
      }
    } else {
      db.exec('PRAGMA journal_mode = DELETE; PRAGMA auto_vacuum = INCREMENTAL;');
      db.exec(`
        CREATE TABLE meta (k TEXT PRIMARY KEY, v BLOB NOT NULL);
        CREATE TABLE conversations (
          session_ref TEXT PRIMARY KEY, provider TEXT NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL, title BLOB);
        CREATE TABLE turns (
          id INTEGER PRIMARY KEY, session_ref TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE, seq INTEGER NOT NULL,
          turn_key TEXT, prompt_at TEXT, prompt BLOB, prompt_truncated INTEGER NOT NULL DEFAULT 0,
          response_at TEXT, response BLOB, response_truncated INTEGER NOT NULL DEFAULT 0,
          response_status TEXT NOT NULL DEFAULT 'missing', activity TEXT NOT NULL DEFAULT '{}',
          UNIQUE (session_ref, turn_key), UNIQUE (session_ref, seq));
        CREATE VIRTUAL TABLE search USING fts5(body, content='', contentless_delete=1);
      `);
      db.prepare("INSERT INTO meta (k, v) VALUES ('schema', '1'), ('check', ?)").run(seal(key, CHECK_TEXT, 'check'));
      for (const [, migrate] of MIGRATIONS) migrate(db, key);
    }
    const store = createStore(db, key, limits);
    store.purge();
    return store;
  } catch {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
    return undefined;
  }
}

/**
 * Schema 5 → 6: the model a turn ran on, where the agent's hooks name it (D-073), and a repair (D-074). Until schema 5 the
 * caller cleared the key while the store still used it, so texts were encrypted with 32 zero bytes instead of the person's
 * key. Every text that opens with the zero key is encrypted again with the real one, all in one transaction.
 */
function migrateToV6(db: DatabaseSync, key: Buffer): void {
  const zero = Buffer.alloc(32);
  const again = (value: unknown, aad: string): Buffer | undefined => {
    if (!(value instanceof Uint8Array)) return undefined;
    const text = open(zero, Buffer.from(value), aad);
    return text === undefined ? undefined : seal(key, text, aad);
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE turns ADD COLUMN model TEXT;');
    for (const [column, name] of [['title', 'title'], ['custom_title', 'custom_title']] as const) {
      const update = db.prepare(`UPDATE conversations SET ${column} = ? WHERE session_ref = ?`);
      for (const { ref, value } of db.prepare(`SELECT session_ref AS ref, ${column} AS value FROM conversations WHERE ${column} IS NOT NULL`).all() as { ref: string; value: unknown }[]) {
        const sealed = again(value, `${ref}|${name}`);
        if (sealed !== undefined) update.run(sealed, ref);
      }
    }
    for (const column of ['prompt', 'response'] as const) {
      const update = db.prepare(`UPDATE turns SET ${column} = ? WHERE id = ?`);
      const next = db.prepare(`SELECT id, session_ref AS ref, ${column} AS value FROM turns WHERE id > ? AND ${column} IS NOT NULL ORDER BY id LIMIT 1`);
      for (let row = next.get(-1); row !== undefined; row = next.get(row['id'] as number)) {
        const sealed = again(row['value'], `${row['ref'] as string}|${row['id'] as number}|${column}`);
        if (sealed !== undefined) update.run(sealed, row['id'] as number);
      }
    }
    db.prepare("UPDATE meta SET v = ? WHERE k = 'schema'").run(Buffer.from('6'));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** From each schema version to the next. */
const MIGRATIONS: readonly (readonly [string, (db: DatabaseSync, key: Buffer) => void])[] = [
  ['1', migrateToV2],
  ['2', migrateToV3],
  ['3', migrateToV4],
  ['4', migrateToV5],
  ['5', migrateToV6],
  ['6', migrateToV7],
  ['7', migrateToV8],
];

/**
 * Schema 6 → 7 (D-075): the agent's session ID (encrypted) for its resume command, branches seen, a vault for preferences
 * and connection secrets, the library, and what the GitHub connection read. Everything a person wrote or that could name
 * private work is encrypted; the rest is times, states and labels.
 */
function migrateToV7(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE conversations ADD COLUMN session_id BLOB;
      CREATE TABLE session_branches (
        session_ref TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE, branch TEXT NOT NULL,
        first_at TEXT NOT NULL, last_at TEXT NOT NULL, PRIMARY KEY (session_ref, branch));
      CREATE INDEX timeline_at ON timeline (at);
      CREATE TABLE vault (name TEXT PRIMARY KEY, value BLOB NOT NULL);
      CREATE TABLE library (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, item BLOB NOT NULL, bookmarked INTEGER NOT NULL DEFAULT 0,
        source_ref TEXT, source_seq INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE github_items (
        repo TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, item BLOB NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (repo, kind, ref));
      CREATE TABLE github_links (
        session_ref TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE, repo TEXT NOT NULL, kind TEXT NOT NULL,
        ref TEXT NOT NULL, verdict TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_ref, repo, kind, ref));
    `);
    db.prepare("UPDATE meta SET v = CAST('7' AS BLOB) WHERE k = 'schema'").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Schema 7 → 8 (D-089): which of Antigravity's programs sent a request's usage. */
function migrateToV8(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE usage ADD COLUMN surface TEXT;');
    db.prepare("UPDATE meta SET v = CAST('8' AS BLOB) WHERE k = 'schema'").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Schema 4 → 5 (D-063): bookmarks. */
function migrateToV5(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN bookmarked INTEGER NOT NULL DEFAULT 0;');
    db.prepare("UPDATE meta SET v = CAST('5' AS BLOB) WHERE k = 'schema'").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Schema 3 → 4 (D-061): token usage per API request, deleted with its conversation. */
function migrateToV4(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE usage (
        id INTEGER PRIMARY KEY, session_ref TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
        provider TEXT NOT NULL, at TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE, model TEXT, prompt_id TEXT,
        input INTEGER, input_calculated INTEGER NOT NULL DEFAULT 0, cache_read INTEGER, cache_write INTEGER,
        output INTEGER, reasoning INTEGER, cost_usd REAL);
      CREATE INDEX usage_session ON usage (session_ref, at);
      CREATE INDEX usage_at ON usage (at);
    `);
    db.prepare("UPDATE meta SET v = CAST('4' AS BLOB) WHERE k = 'schema'").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Schema 2 → 3 (D-060): the person's own name (encrypted, like titles) and project label for a conversation. */
function migrateToV3(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN custom_title BLOB; ALTER TABLE conversations ADD COLUMN custom_project TEXT;');
    db.prepare("UPDATE meta SET v = CAST('3' AS BLOB) WHERE k = 'schema'").run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Schema 1 → 2 in one transaction: the timeline table and the conversation's project label. */
function migrateToV2(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE conversations ADD COLUMN project TEXT;
      CREATE TABLE timeline (
        id INTEGER PRIMARY KEY, session_ref TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
        at TEXT NOT NULL, type TEXT NOT NULL, activity TEXT);
      CREATE INDEX timeline_session ON timeline (session_ref, at);
    `);
    db.prepare("UPDATE meta SET v = ? WHERE k = 'schema'").run(Buffer.from('2'));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Loads `node:sqlite` without printing Node's experimental-feature warning to the reporter's status output. */
async function loadSqlite(): Promise<typeof import('node:sqlite')> {
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  try {
    return await import('node:sqlite');
  } finally {
    // The warning is emitted on the next tick; restore the listeners after it.
    setImmediate(() => {
      for (const listener of listeners) process.on('warning', listener);
    });
  }
}

function seal(key: Buffer, text: string, aad: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, aad: string): string | undefined {
  try {
    if (sealed.length < 28) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

type Row = Record<string, unknown>;

function createStore(db: DatabaseSync, key: Buffer, limits: StoreLimits): PersonalStore {
  const statements = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };
  const aad = (sessionRef: string, id: number, kind: string) => `${sessionRef}|${id}|${kind}`;
  const wordKey = createHmac('sha256', key).update('a2a personal search v1').digest();
  const hashWords = (words: readonly string[]) => words.map((word) => `w${createHmac('sha256', wordKey).update(word).digest('hex').slice(0, 20)}`).join(' ');
  const decrypt = (row: Row, column: 'prompt' | 'response'): string | null => {
    const value = row[column];
    return value instanceof Uint8Array ? (open(key, Buffer.from(value), aad(row['session_ref'] as string, row['id'] as number, column)) ?? null) : null;
  };
  const titleOf = (row: Row): string | null =>
    row['title'] instanceof Uint8Array ? (open(key, Buffer.from(row['title']), `${row['session_ref'] as string}|title`) ?? null) : null;
  const transaction = <T>(work: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK'); // SQLite ends it itself when the disk is full
      throw error;
    }
  };
  /** What the store's parts (library, GitHub cache) need: statements, transactions and this store's encryption. */
  const access: StoreAccess = { q, transaction, seal: (text, name) => seal(key, text, name), open: (value, name) => (value instanceof Uint8Array ? open(key, Buffer.from(value), name) : undefined) };
  let writes = 0;
  /** Gives freed pages back, which needs some free disk itself: a full disk must not make deleting fail, so it is tried again later. */
  let untidy = '';
  const tidy = (sql: string) => {
    try {
      db.exec(sql);
      untidy = '';
    } catch {
      untidy = sql;
    }
  };

  const touch = (provider: Provider, sessionRef: string, at: string) => {
    q('INSERT INTO conversations (session_ref, provider, first_at, last_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_ref) DO UPDATE SET first_at = min(first_at, excluded.first_at), last_at = max(last_at, excluded.last_at)').run(sessionRef, provider, at, at);
  };
  /** Events in each list, so that a long one is not counted again for every event. */
  const listed = new Map<string, number>();
  /** Adds an event to the conversation's list. `heard`: when the conversation was last heard of before this event. */
  const keep = (sessionRef: string, heard: string | undefined, at: string, type: string, activity: string | undefined) => {
    let n = listed.get(sessionRef) ?? (q('SELECT count(*) AS n FROM timeline WHERE session_ref = ?').get(sessionRef) as { n: number }).n;
    const insert = (when: string, what: string, how: string | null) => {
      q('INSERT INTO timeline (session_ref, at, type, activity) VALUES (?, ?, ?, ?)').run(sessionRef, when, what, how);
      n += 1;
    };
    if (n >= OLD_TIMELINE_CAP) {
      const newest = q('SELECT id, at FROM timeline WHERE session_ref = ? ORDER BY at DESC, id DESC LIMIT 1').get(sessionRef) as { id: number; at: string };
      const hole = n === OLD_TIMELINE_CAP && heard !== undefined && Date.parse(heard) - Date.parse(newest.at) > 60_000;
      if (hole || n === TIMELINE_CAP - 1) insert(newest.at, 'not_kept', null);
      else if (n > TIMELINE_CAP) n -= Number(q('DELETE FROM timeline WHERE id = ?').run(newest.id).changes);
    }
    insert(at, type, activity ?? null);
    listed.set(sessionRef, n);
  };
  const nextSeq = (sessionRef: string) => (q('SELECT coalesce(max(seq), 0) + 1 AS n FROM turns WHERE session_ref = ?').get(sessionRef) as { n: number }).n;
  const index = (id: number, kind: 0 | 1, text: string) => q('INSERT INTO search (rowid, body) VALUES (?, ?)').run(id * 2 + kind, hashWords([...new Set(wordsOf(text))].slice(0, INDEXED_WORDS)));
  const setPrompt = (sessionRef: string, id: number, at: string, text: string, truncated: boolean) => {
    q('UPDATE turns SET prompt_at = ?, prompt = ?, prompt_truncated = ? WHERE id = ?').run(at, seal(key, text, aad(sessionRef, id, 'prompt')), truncated ? 1 : 0, id);
    index(id, 0, text);
    const conversation = q('SELECT title FROM conversations WHERE session_ref = ?').get(sessionRef) as Row | undefined;
    const title = deriveTitle(text);
    if (conversation !== undefined && conversation['title'] === null && title !== undefined) {
      q('UPDATE conversations SET title = ? WHERE session_ref = ?').run(seal(key, title, `${sessionRef}|title`), sessionRef);
    }
  };
  const setResponse = (sessionRef: string, id: number, at: string, text: string | null, truncated: boolean) => {
    q('UPDATE turns SET response_at = ?, response = ?, response_truncated = ?, response_status = ? WHERE id = ?').run(
      at,
      text === null ? null : seal(key, text, aad(sessionRef, id, 'response')),
      truncated ? 1 : 0,
      text === null ? 'none' : 'final',
      id,
    );
    if (text !== null) index(id, 1, text);
  };
  const insertTurn = (sessionRef: string, turnKey: string | undefined) =>
    Number(q('INSERT INTO turns (session_ref, seq, turn_key) VALUES (?, ?, ?)').run(sessionRef, nextSeq(sessionRef), turnKey ?? null).lastInsertRowid);
  const byKey = (sessionRef: string, turnKey: string) => q('SELECT * FROM turns WHERE session_ref = ? AND turn_key = ?').get(sessionRef, turnKey) as Row | undefined;
  const latest = (sessionRef: string) => q('SELECT * FROM turns WHERE session_ref = ? ORDER BY seq DESC LIMIT 1').get(sessionRef) as Row | undefined;
  const afterWrite = () => {
    writes += 1;
    if (writes % 50 !== 0) return;
    try {
      store.purge();
    } catch {
      // Tried again later. The text before it is stored: it must not count as failed, or it would be stored twice.
    }
  };
  const timeIn = (name: string): number | undefined => {
    const row = q('SELECT v FROM meta WHERE k = ?').get(name) as { v: Uint8Array } | undefined;
    return row === undefined ? undefined : Number(Buffer.from(row.v).toString());
  };
  const setTime = (name: string, time: number) => q('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(name, Buffer.from(String(time)));
  /**
   * Whether old conversations may be deleted by this clock. A computer's clock can be years ahead for a moment, and one look
   * at it would delete everything (FA-06). After a leap of more than a week, which can also be a holiday, nothing is deleted
   * by age until the clock still says so a day later.
   */
  const clockIsPlausible = (now: number): boolean => {
    const newest = (q('SELECT max(last_at) AS at FROM conversations').get() as { at: string | null }).at;
    const seen = timeIn('clock') ?? (newest === null ? now : Date.parse(newest));
    if (now - seen > LEAP_MS) {
      const since = timeIn('clock_leapt');
      if (since === undefined || now < since) setTime('clock_leapt', now);
      if (since === undefined || now - since < CONFIRM_LEAP_MS) return false;
    }
    if (now - seen > 3_600_000 || timeIn('clock') === undefined) setTime('clock', now);
    if (timeIn('clock_leapt') !== undefined) q("DELETE FROM meta WHERE k = 'clock_leapt'").run();
    return true;
  };
  const usageRows = () => (q('SELECT count(*) AS n FROM usage').get() as { n: number }).n;
  const deleteIndexed = (where: string, ...params: (string | number)[]) => {
    for (const row of q(`SELECT id FROM turns ${where}`).all(...params) as { id: number }[]) {
      q('DELETE FROM search WHERE rowid IN (?, ?)').run(row.id * 2, row.id * 2 + 1);
    }
  };
  /** The stored title, or (EXP-4.37) a better one when it was only a wrapper tag such as `<system-reminder>`. */
  const titleFor = (row: Row): string | null => {
    const stored = titleOf(row);
    if (stored !== null && !WRAPPER_ONLY.test(stored)) return stored;
    const sessionRef = row['session_ref'] as string;
    for (const turn of q('SELECT * FROM turns WHERE session_ref = ? AND prompt IS NOT NULL ORDER BY seq LIMIT 20').all(sessionRef) as Row[]) {
      const text = decrypt(turn, 'prompt');
      const title = text === null ? undefined : deriveTitle(text);
      if (title !== undefined) {
        q('UPDATE conversations SET title = ? WHERE session_ref = ?').run(seal(key, title, `${sessionRef}|title`), sessionRef);
        return title;
      }
    }
    return stored;
  };
  const customOf = (row: Row): string | null =>
    row['custom_title'] instanceof Uint8Array ? (open(key, Buffer.from(row['custom_title']), `${row['session_ref'] as string}|custom_title`) ?? null) : null;
  const toConversation = (row: Row): Conversation => {
    const stored = titleFor(row);
    const auto = stored === null ? null : (tidyTitle(stored) ?? null);
    const custom = customOf(row);
    const customProject = (row['custom_project'] as string | null) ?? null;
    const repository = (row['project'] as string | null) ?? null;
    return {
    session_ref: row['session_ref'] as string,
    provider: row['provider'] as Provider,
    first_at: row['first_at'] as string,
    last_at: row['last_at'] as string,
    title: custom ?? auto,
    auto_title: auto,
    custom_title: custom,
    turns: Number(row['turns'] ?? 0),
    project: customProject ?? repository,
    branch: (row['branch'] as string | null) ?? null,
    project_source: customProject !== null ? 'custom' : repository !== null ? 'repository' : null,
    bookmarked: Number(row['bookmarked'] ?? 0) === 1,
    last_turn_status: (row['last_turn_status'] as string | null) ?? null,
    last_event: typeof row['last_event_type'] === 'string' ? { type: row['last_event_type'], at: row['last_event_at'] as string } : null,
    ended: Number(row['ended'] ?? 0) === 1,
    };
  };
  /** Which stored texts do not open any more: said as such, never shown as if there had been none (FA-16). */
  const damaged = (turn: Row): Pick<Turn, 'damaged'> => {
    const which = (['prompt', 'response'] as const).filter((column) => turn[column] instanceof Uint8Array && decrypt(turn, column) === null);
    return which.length === 0 ? {} : { damaged: which };
  };
  const toTurn = (turn: Row): Turn => ({
    seq: turn['seq'] as number,
    turn_key: (turn['turn_key'] as string | null) ?? null,
    prompt_at: (turn['prompt_at'] as string | null) ?? null,
    prompt: decrypt(turn, 'prompt'),
    prompt_truncated: turn['prompt_truncated'] === 1,
    response_at: (turn['response_at'] as string | null) ?? null,
    response: decrypt(turn, 'response'),
    response_truncated: turn['response_truncated'] === 1,
    response_status: turn['response_status'] as ResponseStatus,
    ...damaged(turn),
    activity: JSON.parse(turn['activity'] as string) as Record<string, number>,
    model: (turn['model'] as string | null) ?? null,
  });

  /** Whether `text` is known to differ from the last message of the turn before; false when that is not known. */
  const isNewMessage = (before: Row | undefined, text: string): boolean => {
    const known = before === undefined ? null : decrypt(before, 'prompt');
    return known !== null && known !== text && !known.endsWith(`\n\n${text}`);
  };

  /** The calendar's usage, until more is recorded or deleted. */
  let daysKnown: { readonly key: string; readonly days: Awaited<ReturnType<typeof usageDays>> } | undefined;
  const store: PersonalStore = {
    addPrompt({ provider, sessionRef, sessionId, turnKey, at, text, truncated }) {
      const result = transaction(() => {
        touch(provider, sessionRef, at);
        if (sessionId !== undefined && SESSION_ID.test(sessionId)) q('UPDATE conversations SET session_id = ? WHERE session_ref = ? AND session_id IS NULL').run(seal(key, sessionId, `${sessionRef}|session_id`), sessionRef);
        if (turnKey !== undefined) {
          const existing = byKey(sessionRef, turnKey);
          if (existing !== undefined && (existing['prompt'] !== null || existing['prompt_at'] !== null)) return 'duplicate' as const;
          if (provider === 'antigravity' && existing === undefined && turnKey !== 'step-1' && !isNewMessage(latest(sessionRef), text)) {
            // The same message again, or a waiting one that Antigravity does not name yet: the turn's end says which (`confirmPrompt`).
            q('UPDATE turns SET prompt_at = ? WHERE id = ?').run(at, insertTurn(sessionRef, turnKey));
            return 'stored' as const;
          }
          setPrompt(sessionRef, existing === undefined ? insertTurn(sessionRef, turnKey) : (existing['id'] as number), at, text, truncated);
          return 'stored' as const;
        }
        // A response that arrived before its prompt (hooks run in parallel) waits in a turn without a prompt.
        const last = latest(sessionRef);
        if (last !== undefined && last['prompt'] === null && last['turn_key'] === null && typeof last['response_at'] === 'string' && last['response_at'] >= at) {
          setPrompt(sessionRef, last['id'] as number, at, text, truncated);
        } else {
          setPrompt(sessionRef, insertTurn(sessionRef, undefined), at, text, truncated);
        }
        return 'stored' as const;
      });
      afterWrite();
      return result;
    },

    confirmPrompt({ sessionRef, at, text, truncated }) {
      return transaction(() => {
        const last = latest(sessionRef);
        // Closed by this very turn end, not by an earlier one: otherwise this turn's start was never recorded.
        if (last === undefined || typeof last['prompt_at'] !== 'string' || typeof last['response_at'] !== 'string' || last['response_at'] < at) return 'duplicate' as const;
        const first = decrypt(last, 'prompt');
        if (first === text) return 'duplicate' as const;
        // Antigravity can take a waiting message into the running turn: that turn then has both.
        q('DELETE FROM search WHERE rowid = ?').run((last['id'] as number) * 2);
        setPrompt(sessionRef, last['id'] as number, last['prompt_at'], first === null ? text : `${first}\n\n${text}`, truncated || last['prompt_truncated'] === 1);
        return 'stored' as const;
      });
    },

    addResponse({ provider, sessionRef, turnKey, at, text, truncated }) {
      const result = transaction(() => {
        touch(provider, sessionRef, at);
        if (turnKey !== undefined) {
          const existing = byKey(sessionRef, turnKey);
          if (existing !== undefined && existing['response_status'] !== 'missing') return 'duplicate' as const;
          setResponse(sessionRef, existing === undefined ? insertTurn(sessionRef, turnKey) : (existing['id'] as number), at, text, truncated);
          return 'stored' as const;
        }
        const last = latest(sessionRef);
        if (last !== undefined && last['response_status'] === 'missing' && last['prompt'] !== null) {
          setResponse(sessionRef, last['id'] as number, at, text, truncated);
          return 'stored' as const;
        }
        if (last !== undefined && last['response_status'] !== 'missing' && text !== null && decrypt(last, 'response') === text) return 'duplicate' as const;
        setResponse(sessionRef, insertTurn(sessionRef, undefined), at, text, truncated);
        return 'stored' as const;
      });
      afterWrite();
      return result;
    },

    rename(sessionRef, title) {
      const clean = title === null ? null : cleanLabel(title, TITLE_CHARS);
      if (clean === undefined) return false;
      const value = clean === null ? null : seal(key, clean, `${sessionRef}|custom_title`);
      return Number(q('UPDATE conversations SET custom_title = ? WHERE session_ref = ?').run(value, sessionRef).changes) === 1;
    },
    activityInputs(since) {
      const refs = q('SELECT session_ref FROM conversations WHERE last_at >= ? ORDER BY last_at DESC LIMIT 300').all(since) as Row[];
      let budget = 300_000;
      const out: import('./personal-activity.js').ActivityInput[] = [];
      for (const r of refs) {
        if (budget <= 0) break;
        const c = store.conversationInfo(r['session_ref'] as string);
        if (c === undefined) continue;
        const events = (q('SELECT at, type, activity FROM timeline WHERE session_ref = ? AND at >= ? ORDER BY at, id LIMIT ?').all(c.session_ref, since, budget) as Row[]).map(
          (e): TimelineEvent => ({ at: e['at'] as string, type: e['type'] as string, activity: (e['activity'] as string | null) ?? null }),
        );
        budget -= events.length;
        out.push({ session_ref: c.session_ref, provider: c.provider, title: c.title, project: c.project, events });
      }
      return out;
    },
    timelineStamp() {
      const r = q('SELECT count(*) AS n, max(id) AS m FROM timeline').get() as Row;
      return `${Number(r['n'])}:${Number(r['m'] ?? 0)}`;
    },
    setBookmark(sessionRef, on) {
      return Number(q('UPDATE conversations SET bookmarked = ? WHERE session_ref = ?').run(on ? 1 : 0, sessionRef).changes) === 1;
    },
    find(options) {
      const terms = wordsOf(options.q ?? '').slice(0, 8);
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (options.provider !== undefined) (where.push('c.provider = ?'), params.push(options.provider));
      if (options.project !== undefined) (where.push("COALESCE(c.custom_project, c.project, '') = ?"), params.push(options.project));
      if (options.bookmarked === true) where.push('c.bookmarked = 1');
      if (options.from !== undefined) (where.push('c.last_at >= ?'), params.push(options.from));
      if (options.to !== undefined) (where.push('c.first_at < ?'), params.push(options.to));
      const rows = q(`SELECT c.*, ${LIST_COLUMNS} FROM conversations c ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY last_at DESC LIMIT 20000`).all(...params) as Row[];
      let candidates = rows.map(toConversation);
      if (options.state !== undefined) candidates = candidates.filter(options.state);
      const score = new Map<string, number>();
      const matched = new Map<string, Set<string>>();
      const hits = new Map<string, SearchHit[]>();
      if (terms.length > 0) {
        const allowed = new Set(candidates.map((c) => c.session_ref));
        const add = (ref: string, points: number, what: string) => {
          score.set(ref, (score.get(ref) ?? 0) + points);
          (matched.get(ref) ?? matched.set(ref, new Set()).get(ref))?.add(what);
        };
        // Prompts and replies: every term must appear (FTS AND); better-ranked rows score more.
        const found = q('SELECT rowid AS r FROM search WHERE search MATCH ? ORDER BY rank LIMIT 2000').all(hashWords(terms)) as { r: number }[];
        // In one query: Windows locks the file for each, and 2,000 of them take a second.
        const owner = new Map((q('SELECT id, session_ref FROM turns WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(found.map(({ r }) => Math.floor(r / 2)))) as { id: number; session_ref: string }[]).map((t) => [t.id, t.session_ref]));
        found.forEach(({ r }, index) => {
          const id = Math.floor(r / 2);
          const ref = owner.get(id);
          if (ref === undefined || !allowed.has(ref)) return;
          const kind = r % 2 === 0 ? 'prompt' : 'response';
          add(ref, 10 / (1 + index / 50), kind === 'prompt' ? 'your prompt' : 'agent message');
          const list = hits.get(ref) ?? [];
          if (list.length < 3) {
            // Only the texts that are shown are read: up to 2,000 matches of up to 256 KB each would hold up the hooks (FA-02).
            const whole = q('SELECT * FROM turns WHERE id = ?').get(id) as Row;
            const text = decrypt(whole, kind);
            if (text !== null) list.push({ session_ref: ref, seq: whole['seq'] as number, kind, at: (whole[`${kind}_at`] as string | null) ?? null, snippet: snippet(text, terms) });
            hits.set(ref, list);
          }
        });
        // Names, projects, agents and activity categories: every term must appear in one of them.
        const PROVIDER_WORDS: Record<Provider, string> = { 'claude-code': 'claude code claude-code', codex: 'codex', antigravity: 'google antigravity' };
        for (const c of candidates) {
          const fields: [string, string, number][] = [
            ['name', `${c.title ?? ''} ${c.auto_title ?? ''}`, 20],
            ['project', c.project ?? '', 12],
            ['agent', PROVIDER_WORDS[c.provider], 4],
          ];
          for (const [what, text, points] of fields) {
            const words = new Set(wordsOf(text));
            if (terms.every((t) => words.has(t))) add(c.session_ref, points, what);
          }
        }
        const activities = terms.filter((t) => ['read', 'search', 'edit', 'create', 'command', 'web', 'delegate'].includes(t));
        if (activities.length === terms.length) {
          for (const r of q(`SELECT DISTINCT session_ref FROM timeline WHERE activity IN (${activities.map(() => '?').join(',')})`).all(...activities) as Row[]) {
            if (allowed.has(r['session_ref'] as string)) add(r['session_ref'] as string, 2, 'activity');
          }
        }
        candidates = candidates.filter((c) => score.has(c.session_ref));
        if (options.sort !== 'date') candidates.sort((a, b) => (score.get(b.session_ref) ?? 0) - (score.get(a.session_ref) ?? 0) || b.last_at.localeCompare(a.last_at));
      }
      const offset = Math.max(0, Math.floor(options.offset ?? 0));
      const limit = Math.min(Math.max(1, Math.floor(options.limit ?? 30)), 200);
      return {
        total: candidates.length,
        terms,
        results: candidates.slice(offset, offset + limit).map((c) => ({ conversation: c, matched: [...(matched.get(c.session_ref) ?? [])], hits: hits.get(c.session_ref) ?? [] })),
      };
    },
    setProject(sessionRef, project) {
      const clean = project === null ? null : cleanLabel(project, PROJECT_CHARS);
      if (clean === undefined) return false;
      return Number(q('UPDATE conversations SET custom_project = ? WHERE session_ref = ?').run(clean, sessionRef).changes) === 1;
    },
    addEvent({ provider, sessionRef, at, type, activity, project, branch, model }) {
      transaction(() => {
        const heard = (q('SELECT last_at FROM conversations WHERE session_ref = ?').get(sessionRef) as { last_at: string } | undefined)?.last_at;
        touch(provider, sessionRef, at);
        keep(sessionRef, heard, at, type, activity);
        if (project !== undefined) q('UPDATE conversations SET project = ? WHERE session_ref = ?').run(project, sessionRef);
        if (branch !== undefined) q('INSERT INTO session_branches (session_ref, branch, first_at, last_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_ref, branch) DO UPDATE SET last_at = max(last_at, excluded.last_at)').run(sessionRef, branch, at, at);
        const last = latest(sessionRef);
        if (last === undefined || last['response_status'] !== 'missing') return;
        if (model !== undefined && last['model'] !== model && type !== 'prompt_submit') q('UPDATE turns SET model = ? WHERE id = ?').run(model, last['id'] as number);
        // Antigravity never hands over its final message, so its turn end closes the turn (D-073).
        if (provider === 'antigravity' && type === 'agent_stop') q("UPDATE turns SET response_status = 'unavailable', response_at = ? WHERE id = ?").run(at, last['id'] as number);
        if (isToolRun(provider, type) && activity !== undefined) {
          const counts = JSON.parse(last['activity'] as string) as Record<string, number>;
          counts[activity] = (counts[activity] ?? 0) + 1;
          q('UPDATE turns SET activity = ? WHERE id = ?').run(JSON.stringify(counts), last['id'] as number);
        }
        // The provider reported that the turn failed: that is its outcome; no message is invented.
        if (type === 'agent_turn_failure') q("UPDATE turns SET response_status = 'failed', response_at = ? WHERE id = ?").run(at, last['id'] as number);
      });
      afterWrite();
    },

    addUsage(...input) {
      const latestAllowed = Date.now() + USAGE_FUTURE_MS;
      const sessions = new Map<string, { firstAt: number; count: number } | undefined>();
      const results = transaction(() =>
        input.map((u) => {
          const id = `${u.provider}|${u.sessionRef}`;
          if (!sessions.has(id)) {
            const known = q('SELECT first_at FROM conversations WHERE session_ref = ? AND provider = ?').get(u.sessionRef, u.provider) as { first_at: string } | undefined;
            sessions.set(id, known && { firstAt: Date.parse(known.first_at), count: (q('SELECT count(*) AS n FROM usage WHERE session_ref = ?').get(u.sessionRef) as { n: number }).n });
          }
          const session = sessions.get(id);
          const at = Date.parse(u.at);
          if (session === undefined || at > latestAllowed || at < session.firstAt - USAGE_EARLY_MS) return 'refused' as const;
          if (q('SELECT 1 FROM usage WHERE request_key = ?').get(u.requestKey) !== undefined) return 'duplicate' as const;
          if (session.count >= USAGE_PER_SESSION) return 'refused' as const;
          session.count += 1;
          q(
            'INSERT INTO usage (session_ref, provider, at, request_key, model, prompt_id, input, input_calculated, cache_read, cache_write, output, reasoning, cost_usd, surface) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ).run(u.sessionRef, u.provider, u.at, u.requestKey, u.model, u.promptId, u.input, u.inputCalculated ? 1 : 0, u.cacheRead, u.cacheWrite, u.output, u.reasoning, u.costUsd, u.surface ?? null);
          return 'stored' as const;
        }),
      );
      if (results.includes('stored')) {
        const extra = usageRows() - USAGE_ROWS;
        if (extra > 0) q('DELETE FROM usage WHERE id IN (SELECT id FROM usage ORDER BY at LIMIT ?)').run(extra);
        afterWrite();
      }
      return results;
    },

    usageStamp() {
      const r = q('SELECT count(*) AS n, max(id) AS m FROM usage').get() as Row;
      return `${Number(r['n'])}:${Number(r['m'] ?? 0)}`;
    },

    usageReport: (filter = {}) => reportUsage(q, (ref) => store.conversationInfo(ref), filter),
    usageSince: (from) => usageSince(q, from),
    async usageDays(from) {
      const key = `${from}|${store.usageStamp()}`;
      if (daysKnown?.key !== key) daysKnown = { key, days: await usageDays(q, from) };
      return daysKnown.days;
    },
    timeReport: (filter = {}, notRecording = []) => reportTime(q, store, filter, [...notRecording, ...pauses(store.vault)]),
    noteRecording: (on) => noteRecording(store.vault, on),

    usageRows(since, until = '\uffff') {
      return (
        q(
          `SELECT date(u.at, 'localtime') AS day, u.session_ref, u.provider, u.model, COALESCE(c.custom_project, c.project) AS label, ${SUM_COLUMNS} FROM usage u JOIN conversations c USING (session_ref) WHERE u.at >= ? AND u.at < ? GROUP BY day, u.session_ref, u.model ORDER BY day LIMIT 50000`,
        ).all(since, until) as Row[]
      ).map((r) => ({ day: r['day'] as string, session_ref: r['session_ref'] as string, provider: r['provider'] as Provider, model: (r['model'] as string | null) ?? null, project: (r['label'] as string | null) ?? null, ...toSums(r) }));
    },

    turnModels(since) {
      return (q('SELECT DISTINCT t.session_ref, c.provider, t.model FROM turns t JOIN conversations c USING (session_ref) WHERE t.model IS NOT NULL AND c.last_at >= ?').all(since) as Row[]).map((r) => ({ session_ref: r['session_ref'] as string, provider: r['provider'] as Provider, model: r['model'] as string }));
    },

    conversations(limit = 200, offset = 0) {
      const rows = q(
        `SELECT c.*, ${LIST_COLUMNS} FROM conversations c ORDER BY last_at DESC LIMIT ? OFFSET ?`,
      ).all(Math.min(Math.max(1, limit), 1000), Math.max(0, Math.floor(offset))) as Row[];
      return rows.map(toConversation);
    },

    conversationInfo(sessionRef) {
      const row = q(`SELECT c.*, ${LIST_COLUMNS} FROM conversations c WHERE session_ref = ?`).get(sessionRef) as Row | undefined;
      return row === undefined ? undefined : toConversation(row);
    },
    conversation(sessionRef, page = {}) {
      const row = q(`SELECT c.*, ${LIST_COLUMNS} FROM conversations c WHERE session_ref = ?`).get(sessionRef) as Row | undefined;
      if (row === undefined) return undefined;
      const before = page.before ?? Number.MAX_SAFE_INTEGER;
      const limit = Math.min(Math.max(1, page.limit ?? 1_000_000), 1_000_000);
      const rows = (q('SELECT * FROM turns WHERE session_ref = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(sessionRef, before, limit) as Row[]).reverse();
      const turns = rows.map(toTurn);
      const first = turns[0];
      const has_earlier = first !== undefined && q('SELECT 1 FROM turns WHERE session_ref = ? AND seq < ? LIMIT 1').get(sessionRef, first.seq) !== undefined;
      // Events from the first returned turn on; on the first page also those before it (session start).
      const from = has_earlier ? (first?.prompt_at ?? first?.response_at ?? '') : '';
      const last = turns.at(-1);
      const next = last === undefined ? undefined : (q('SELECT prompt_at, response_at FROM turns WHERE session_ref = ? AND seq > ? ORDER BY seq LIMIT 1').get(sessionRef, last.seq) as Row | undefined);
      const until = next === undefined ? '\uffff' : ((next['prompt_at'] as string | null) ?? (next['response_at'] as string | null) ?? '\uffff');
      const timeline = (q('SELECT at, type, activity FROM timeline WHERE session_ref = ? AND at >= ? AND at < ? ORDER BY at, id').all(sessionRef, from, until) as Row[]).map(
        (event): TimelineEvent => ({ at: event['at'] as string, type: event['type'] as string, activity: (event['activity'] as string | null) ?? null }),
      );
      const count = (q('SELECT count(*) AS n FROM timeline WHERE session_ref = ?').get(sessionRef) as { n: number }).n;
      const ended = q("SELECT 1 FROM timeline WHERE session_ref = ? AND type = 'session_end' LIMIT 1").get(sessionRef) !== undefined;
      const usage = (q('SELECT * FROM usage WHERE session_ref = ? AND at >= ? AND at < ? ORDER BY at, id LIMIT 20000').all(sessionRef, from, until) as Row[]).map(toUsageRow);
      return { conversation: toConversation(row), turns, timeline, has_earlier, ended, timeline_capped: count >= TIMELINE_CAP, usage };
    },

    search(query, limit = 50) {
      const terms = wordsOf(query).slice(0, 8);
      if (terms.length === 0) return [];
      const match = hashWords(terms);
      const rows = q('SELECT rowid AS r FROM search WHERE search MATCH ? ORDER BY rank LIMIT ?').all(match, Math.min(Math.max(1, limit), 200)) as { r: number }[];
      const hits: SearchHit[] = [];
      for (const { r } of rows) {
        const turn = q('SELECT * FROM turns WHERE id = ?').get(Math.floor(r / 2)) as Row | undefined;
        if (turn === undefined) continue;
        const kind = r % 2 === 0 ? 'prompt' : 'response';
        const text = decrypt(turn, kind);
        if (text === null) continue;
        hits.push({ session_ref: turn['session_ref'] as string, seq: turn['seq'] as number, kind, at: (turn[`${kind}_at`] as string | null) ?? null, snippet: snippet(text, terms) });
      }
      return hits;
    },

    sessionId(sessionRef) {
      const row = q('SELECT session_id FROM conversations WHERE session_ref = ?').get(sessionRef) as Row | undefined;
      return row?.['session_id'] instanceof Uint8Array ? open(key, Buffer.from(row['session_id']), `${sessionRef}|session_id`) : undefined;
    },
    branches(sessionRefs) {
      return sessionRefs.flatMap((ref) => (q('SELECT branch, first_at, last_at FROM session_branches WHERE session_ref = ? ORDER BY last_at DESC').all(ref) as { branch: string; first_at: string; last_at: string }[]).map((b) => ({ session_ref: ref, ...b })));
    },
    calendar(since) {
      return (
        q(
          `SELECT day, count(*) AS sessions, sum(prompts) AS prompts, sum(events) AS events, group_concat(DISTINCT provider) AS agents
           FROM (SELECT date(at, 'localtime') AS day, session_ref, sum(type = 'prompt_submit') AS prompts, count(*) AS events FROM timeline WHERE at >= ? GROUP BY day, session_ref)
           JOIN conversations USING (session_ref) GROUP BY day ORDER BY day`,
        ).all(since) as Row[]
      ).map((r) => ({ day: r['day'] as string, sessions: Number(r['sessions']), prompts: Number(r['prompts']), events: Number(r['events']), agents: (r['agents'] as string).split(',').sort() as Provider[] }));
    },
    vault: {
      get(name) {
        const row = q('SELECT value FROM vault WHERE name = ?').get(name) as Row | undefined;
        return row?.['value'] instanceof Uint8Array ? open(key, Buffer.from(row['value']), `vault|${name}`) : undefined;
      },
      set(name, value) {
        if (value === null) q('DELETE FROM vault WHERE name = ?').run(name);
        else q('INSERT INTO vault (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, seal(key, value, `vault|${name}`));
      },
    },
    library: createLibrary(access),
    github: createGithubCache(access),
    deleteConversation(sessionRef) {
      listed.delete(sessionRef);
      const deleted = transaction(() => {
        deleteIndexed('WHERE session_ref = ?', sessionRef);
        return Number(q('DELETE FROM conversations WHERE session_ref = ?').run(sessionRef).changes) > 0;
      });
      // Merge the index so deleted entries leave its segments, then return the freed (zeroed) pages.
      tidy("INSERT INTO search (search) VALUES ('optimize'); PRAGMA incremental_vacuum;");
      return deleted;
    },

    deleteAll(everything = false) {
      listed.clear();
      transaction(() => {
        q('DELETE FROM search').run();
        q('DELETE FROM turns').run();
        q('DELETE FROM timeline').run();
        q('DELETE FROM usage').run();
        q('DELETE FROM conversations').run();
        q('DELETE FROM session_branches').run();
        q('DELETE FROM github_links').run();
        if (everything) for (const table of ['library', 'vault', 'github_items']) q(`DELETE FROM ${table}`).run();
      });
      tidy('VACUUM');
    },

    purge(now = new Date()) {
      let deleted = 0;
      if (untidy !== '') tidy(untidy);
      const cutoff = clockIsPlausible(now.getTime()) ? new Date(now.getTime() - limits.retentionDays * 86_400_000).toISOString() : '';
      for (const row of q('SELECT session_ref FROM conversations WHERE last_at < ?').all(cutoff) as { session_ref: string }[]) {
        if (store.deleteConversation(row.session_ref)) deleted += 1;
      }
      // The size cap: oldest conversations first, keeping the newest one whatever its size.
      while (store.stats().bytes > limits.maxBytes) {
        const oldest = q('SELECT session_ref FROM conversations ORDER BY last_at ASC LIMIT 1 OFFSET 0').get() as { session_ref: string } | undefined;
        const count = (q('SELECT count(*) AS n FROM conversations').get() as { n: number }).n;
        if (oldest === undefined || count <= 1) break;
        if (store.deleteConversation(oldest.session_ref)) deleted += 1;
      }
      return deleted;
    },

    stats() {
      const counts = q('SELECT (SELECT count(*) FROM conversations) AS c, (SELECT count(*) FROM turns) AS t, total_changes() AS n').get() as { c: number; t: number; n: number };
      const pages = q('SELECT (SELECT page_count FROM pragma_page_count()) - (SELECT freelist_count FROM pragma_freelist_count()) AS p, (SELECT page_size FROM pragma_page_size()) AS s').get() as { p: number; s: number };
      // The library, GitHub's cache and usage do not count towards the history's size cap: they never push conversations out.
      const other = q('SELECT (SELECT coalesce(sum(length(item)), 0) FROM library) + (SELECT coalesce(sum(length(item)), 0) FROM github_items) AS n').get() as { n: number };
      return { changes: counts.n, conversations: counts.c, turns: counts.t, bytes: Math.max(0, pages.p * pages.s - Math.ceil((other.n + usageRows() * USAGE_ROW_BYTES) / pages.s) * pages.s) };
    },

    close() {
      db.close();
    },
  };
  return store;
}

/** The agents' session IDs are UUIDs; anything else is not kept, since it becomes part of a command (D-075). */
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const PROJECT_CHARS = 60;
/** Usage rows kept per conversation; the conversation view reads at most 20,000 (SEC-USAGE). */
const USAGE_PER_SESSION = 20_000;
/** Usage rows kept in all; the oldest go first. */
const USAGE_ROWS = 100_000;
/** The most room one usage row takes with its indexes (measured with the longest fields, EXP-4.59). */
const USAGE_ROW_BYTES = 1_000;
/** Allowed clock difference for a usage timestamp: later ones are refused, so they cannot outlive retention. */
const USAGE_FUTURE_MS = 10 * 60_000;
/** Usage may be this much older than what A2A first saw of its session. */
const USAGE_EARLY_MS = 60 * 60_000;

/** Sums that keep missing numbers visible: SUM skips NULL, and each `missing_*` counts the requests without it. */
const SUM_COLUMNS = `count(*) AS requests,
  COALESCE(sum(u.input), 0) AS input, COALESCE(sum(u.cache_read), 0) AS cache_read, COALESCE(sum(u.cache_write), 0) AS cache_write,
  COALESCE(sum(u.output), 0) AS output, COALESCE(sum(u.reasoning), 0) AS reasoning,
  COALESCE(sum(u.input), 0) + COALESCE(sum(u.cache_read), 0) + COALESCE(sum(u.cache_write), 0) + COALESCE(sum(u.output), 0) AS total,
  sum(u.cost_usd) AS cost_usd, count(u.cost_usd) AS cost_requests,
  sum(u.input IS NULL) AS missing_input, sum(u.output IS NULL) AS missing_output,
  sum(u.cache_read IS NULL OR u.cache_write IS NULL) AS missing_cache`;

function toSums(r: Record<string, unknown>): UsageSums {
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    requests: n('requests'),
    input: n('input'),
    cache_read: n('cache_read'),
    cache_write: n('cache_write'),
    output: n('output'),
    reasoning: n('reasoning'),
    total: n('total'),
    cost_usd: r['cost_usd'] === null || r['cost_usd'] === undefined ? null : Math.round(Number(r['cost_usd']) * 1e6) / 1e6,
    cost_requests: n('cost_requests'),
    missing_input: n('missing_input'),
    missing_output: n('missing_output'),
    missing_cache: n('missing_cache'),
  };
}

function toUsageRow(r: Record<string, unknown>): UsageRow {
  const v = (k: string) => (r[k] === null || r[k] === undefined ? null : Number(r[k]));
  return {
    at: r['at'] as string,
    model: (r['model'] as string | null) ?? null,
    input: v('input'),
    input_calculated: Number(r['input_calculated']) === 1,
    cache_read: v('cache_read'),
    cache_write: v('cache_write'),
    output: v('output'),
    reasoning: v('reasoning'),
    cost_usd: v('cost_usd'),
    surface: (r['surface'] as UsageSurface | null) ?? null,
  };
}

/** A name the person typed: one line, no control characters, trimmed; undefined when empty or too long. */
export function cleanLabel(text: string, max: number): string | undefined {
  const clean = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean === '' || clean.length > max ? undefined : clean;
}

/** Polite or conversational openings that say nothing about the task. */
const LEAD_IN = /^(?:(?:hey|hi|hello|ok(?:ay)?|so|now|alright|great|thanks|thank you)\b[\s,!.:-]*)*(?:(?:can|could|would|will) you(?: please)?|please|pls|i (?:want|need|would like) you to|i(?:'d| would) like you to|i want to|i need to|help me(?: to)?|let'?s|go ahead and)\s+/i;

/**
 * A short, readable title from the first typed line (D-060): Markdown, code and link marks removed, a polite opening
 * dropped, the first sentence kept, at most `TITLE_CHARS`, first letter capitalized. Only the person's own words: no
 * word is added or rephrased; undefined when nothing meaningful is left (the viewer then says so).
 */
export function tidyTitle(line: string): string | undefined {
  let text = line
    .slice(0, TITLE_SCAN_CHARS)
    .replace(/`{3,}.*$/, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^[\]]*)\]\([^)]{0,2000}\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d{1,3}[.)])\s+/, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(LEAD_IN, '').trim();
  const sentence = /^(.{12,}?[.!?])(?:\s|$)/u.exec(text)?.[1] ?? text;
  text = sentence.replace(/[\s.!:;,]+$/u, '').trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return undefined;
  if (text.length > TITLE_CHARS) {
    const cut = text.slice(0, TITLE_CHARS - 1);
    const space = cut.lastIndexOf(' ');
    text = `${(space > TITLE_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:-]+$/u, '')}…`;
  }
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** A title that is only a wrapper tag, from before titles skipped wrapper blocks. */
const WRAPPER_ONLY = /^<[\w-]+>$/;
const TITLE_SCAN_CHARS = 4096;

/**
 * Text without the blocks that agents wrap around what they inject: `<name …>` at the start of a line up to the first
 * `</name>` that ends one. One pass, whatever the text: a single pattern for it takes time by the square of the length (FA-02).
 */
export function withoutWrappers(text: string): string {
  const ends = new Map<string, { readonly from: number; readonly to: number }[]>();
  for (const m of text.matchAll(/<\/([a-z][\w-]*)>[ \t]*(?=\r?\n|$)/gi)) {
    const name = (m[1] as string).toLowerCase();
    const found = { from: m.index, to: m.index + m[0].length };
    ends.get(name)?.push(found) ?? ends.set(name, [found]);
  }
  if (ends.size === 0) return text;
  let out = '';
  let at = 0;
  for (const m of text.matchAll(/(?:^|\n)[ \t]*<([a-z][\w-]*)(?:\s[^>]{0,500})?>/gi)) {
    if (m.index < at) continue;
    const waiting = ends.get((m[1] as string).toLowerCase());
    while (waiting?.[0] !== undefined && waiting[0].from < m.index + m[0].length) waiting.shift();
    const end = waiting?.[0];
    if (end === undefined) continue;
    out += `${text.slice(at, m.index)}\n`;
    at = end.to;
  }
  return out + text.slice(at);
}

/**
 * A conversation title: the first line the person typed. Blocks that agents wrap around injected text
 * (`<system-reminder>…</system-reminder>`, `<task-notification>…`) are skipped; `undefined` when nothing else is left.
 */
export function deriveTitle(text: string): string | undefined {
  const typed = withoutWrappers(text.slice(0, TITLE_SCAN_CHARS));
  const line = typed.split(/\r?\n/).find((candidate) => candidate.trim() !== '' && !/^<\/?[\w-]+[^>]*>$/.test(candidate.trim()));
  return line?.trim().slice(0, TITLE_CHARS);
}

/** Lower-case words (letters, digits, underscore) in normalized form; the unit of search. */
export function wordsOf(text: string): string[] {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((word) => word.length <= 64);
}

/** A short excerpt around the first matching term. */
function snippet(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase();
  const positions = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0);
  const at = positions.length === 0 ? 0 : Math.min(...positions);
  const start = Math.max(0, at - SNIPPET_CHARS / 2);
  const flat = text.slice(start, start + SNIPPET_CHARS).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${flat}${start + SNIPPET_CHARS < text.length ? '…' : ''}`;
}
