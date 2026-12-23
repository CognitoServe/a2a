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

import type { Provider } from './event.js';

export type ResponseStatus = 'final' | 'none' | 'missing' | 'failed';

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
   * the turn failed (Level 1 `agent_turn_failure`); `missing`: none observed (yet).
   */
  readonly response_status: ResponseStatus;
  /** Level 1 activity categories counted during the turn (derived, not content). */
  readonly activity: Readonly<Record<string, number>>;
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
  readonly turns: number;
  /** The repository label the person chose for the folder (D-040), if any; not content. */
  readonly project: string | null;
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
}

export interface SearchHit {
  readonly session_ref: string;
  readonly seq: number;
  readonly kind: 'prompt' | 'response';
  readonly at: string | null;
  readonly snippet: string;
}

export interface StoreStats {
  readonly conversations: number;
  readonly turns: number;
  readonly bytes: number;
}

export interface PersonalStore {
  addPrompt(input: { provider: Provider; sessionRef: string; turnKey?: string; at: string; text: string; truncated: boolean }): 'stored' | 'duplicate';
  addResponse(input: { provider: Provider; sessionRef: string; turnKey?: string; at: string; text: string | null; truncated: boolean }): 'stored' | 'duplicate';
  /** A Level 1 event of a session (D-057): kept in the conversation's timeline; a failure marks its turn. */
  addEvent(input: { provider: Provider; sessionRef: string; at: string; type: string; activity?: string; project?: string }): void;
  /** The person's own name for a conversation; null resets it to the automatic title. False if unknown or invalid. */
  rename(sessionRef: string, title: string | null): boolean;
  /** The person's project label for a conversation; null returns to the repository label. Local only. */
  setProject(sessionRef: string, project: string | null): boolean;
  conversations(limit?: number, offset?: number): Conversation[];
  /** The whole conversation, or a page of it: the latest `limit` turns with `seq` below `before`. */
  /** One conversation's list entry. */
  conversationInfo(sessionRef: string): Conversation | undefined;
  conversation(sessionRef: string, page?: { readonly before?: number; readonly limit?: number }): ConversationPage | undefined;
  search(query: string, limit?: number): SearchHit[];
  deleteConversation(sessionRef: string): boolean;
  deleteAll(): void;
  /** Applies retention and the size cap; returns the number of conversations deleted. */
  purge(now?: Date): number;
  stats(): StoreStats;
  close(): void;
}

export interface StoreLimits {
  readonly retentionDays: number;
  readonly maxBytes: number;
}

const SCHEMA_VERSION = '3';
/** Per-conversation columns for lists: turn count, last turn status, last observed event, observed end. */
const LIST_COLUMNS = `(SELECT count(*) FROM turns t WHERE t.session_ref = c.session_ref) AS turns,
  (SELECT response_status FROM turns t WHERE t.session_ref = c.session_ref ORDER BY seq DESC LIMIT 1) AS last_turn_status,
  (SELECT type FROM timeline x WHERE x.session_ref = c.session_ref ORDER BY at DESC, id DESC LIMIT 1) AS last_event_type,
  (SELECT at FROM timeline x WHERE x.session_ref = c.session_ref ORDER BY at DESC, id DESC LIMIT 1) AS last_event_at,
  EXISTS (SELECT 1 FROM timeline x WHERE x.session_ref = c.session_ref AND type = 'session_end') AS ended`;
/** Timeline events kept per conversation; later ones are dropped (the page says so). */
export const TIMELINE_CAP = 5000;
const CHECK_TEXT = 'a2a personal history';
const TITLE_CHARS = 80;
const SNIPPET_CHARS = 160;

/**
 * Opens (or creates) the store. `undefined` if the file cannot be opened, its schema is unknown, or it was written with
 * another key: nothing is changed then. Never throws.
 */
export async function openPersonalStore(file: string, key: Buffer, limits: StoreLimits): Promise<PersonalStore | undefined> {
  if (key.length !== 32) return undefined;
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
      if ((found !== '1' && found !== '2' && found !== SCHEMA_VERSION) || check === undefined || open(key, Buffer.from(check.v), 'check') !== CHECK_TEXT) {
        db.close();
        return undefined;
      }
      // Version 1 (D-053) gains the timeline and the project label; its conversations are kept as they are.
      if (found === '1') migrateToV2(db);
      if (found === '1' || found === '2') migrateToV3(db);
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
      migrateToV2(db);
      migrateToV3(db);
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

/** Schema 2 → 3 (D-060): the person's own name (encrypted, like titles) and project label for a conversation. */
function migrateToV3(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN custom_title BLOB; ALTER TABLE conversations ADD COLUMN custom_project TEXT;');
    db.prepare("UPDATE meta SET v = '3' WHERE k = 'schema'").run();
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
      db.exec('ROLLBACK');
      throw error;
    }
  };
  let writes = 0;

  const touch = (provider: Provider, sessionRef: string, at: string) => {
    q('INSERT INTO conversations (session_ref, provider, first_at, last_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_ref) DO UPDATE SET first_at = min(first_at, excluded.first_at), last_at = max(last_at, excluded.last_at)').run(sessionRef, provider, at, at);
  };
  const nextSeq = (sessionRef: string) => (q('SELECT coalesce(max(seq), 0) + 1 AS n FROM turns WHERE session_ref = ?').get(sessionRef) as { n: number }).n;
  const index = (id: number, kind: 0 | 1, text: string) => q('INSERT INTO search (rowid, body) VALUES (?, ?)').run(id * 2 + kind, hashWords([...new Set(wordsOf(text))]));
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
    if (writes % 50 === 0) store.purge();
  };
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
    project_source: customProject !== null ? 'custom' : repository !== null ? 'repository' : null,
    last_turn_status: (row['last_turn_status'] as string | null) ?? null,
    last_event: typeof row['last_event_type'] === 'string' ? { type: row['last_event_type'], at: row['last_event_at'] as string } : null,
    ended: Number(row['ended'] ?? 0) === 1,
    };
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
    activity: JSON.parse(turn['activity'] as string) as Record<string, number>,
  });

  const store: PersonalStore = {
    addPrompt({ provider, sessionRef, turnKey, at, text, truncated }) {
      const result = transaction(() => {
        touch(provider, sessionRef, at);
        if (turnKey !== undefined) {
          const existing = byKey(sessionRef, turnKey);
          if (existing !== undefined && existing['prompt'] !== null) return 'duplicate' as const;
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
    setProject(sessionRef, project) {
      const clean = project === null ? null : cleanLabel(project, PROJECT_CHARS);
      if (clean === undefined) return false;
      return Number(q('UPDATE conversations SET custom_project = ? WHERE session_ref = ?').run(clean, sessionRef).changes) === 1;
    },
    addEvent({ provider, sessionRef, at, type, activity, project }) {
      transaction(() => {
        touch(provider, sessionRef, at);
        if (project !== undefined) q('UPDATE conversations SET project = ? WHERE session_ref = ?').run(project, sessionRef);
        if ((q('SELECT count(*) AS n FROM timeline WHERE session_ref = ?').get(sessionRef) as { n: number }).n < TIMELINE_CAP) {
          q('INSERT INTO timeline (session_ref, at, type, activity) VALUES (?, ?, ?, ?)').run(sessionRef, at, type, activity ?? null);
        }
        const last = latest(sessionRef);
        if (last === undefined || last['response_status'] !== 'missing') return;
        if (type === 'tool_use_start' && activity !== undefined) {
          const counts = JSON.parse(last['activity'] as string) as Record<string, number>;
          counts[activity] = (counts[activity] ?? 0) + 1;
          q('UPDATE turns SET activity = ? WHERE id = ?').run(JSON.stringify(counts), last['id'] as number);
        }
        // The provider reported that the turn failed: that is its outcome; no message is invented.
        if (type === 'agent_turn_failure') q("UPDATE turns SET response_status = 'failed', response_at = ? WHERE id = ?").run(at, last['id'] as number);
      });
      afterWrite();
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
      return { conversation: toConversation(row), turns, timeline, has_earlier, ended, timeline_capped: count >= TIMELINE_CAP };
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

    deleteConversation(sessionRef) {
      const deleted = transaction(() => {
        deleteIndexed('WHERE session_ref = ?', sessionRef);
        return Number(q('DELETE FROM conversations WHERE session_ref = ?').run(sessionRef).changes) > 0;
      });
      // Merge the index so deleted entries leave its segments, then return the freed (zeroed) pages.
      db.exec("INSERT INTO search (search) VALUES ('optimize'); PRAGMA incremental_vacuum;");
      return deleted;
    },

    deleteAll() {
      transaction(() => {
        q('DELETE FROM search').run();
        q('DELETE FROM turns').run();
        q('DELETE FROM timeline').run();
        q('DELETE FROM conversations').run();
      });
      db.exec('VACUUM');
    },

    purge(now = new Date()) {
      let deleted = 0;
      const cutoff = new Date(now.getTime() - limits.retentionDays * 86_400_000).toISOString();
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
      const counts = q('SELECT (SELECT count(*) FROM conversations) AS c, (SELECT count(*) FROM turns) AS t').get() as { c: number; t: number };
      const pages = q('SELECT (SELECT page_count FROM pragma_page_count()) - (SELECT freelist_count FROM pragma_freelist_count()) AS p, (SELECT page_size FROM pragma_page_size()) AS s').get() as { p: number; s: number };
      return { conversations: counts.c, turns: counts.t, bytes: pages.p * pages.s };
    },

    close() {
      db.close();
    },
  };
  return store;
}

const PROJECT_CHARS = 60;

/** A name the person typed: one line, no control characters, trimmed; undefined when empty or too long. */
function cleanLabel(text: string, max: number): string | undefined {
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
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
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
 * A conversation title: the first line the person typed. Blocks that agents wrap around injected text
 * (`<system-reminder>…</system-reminder>`, `<task-notification>…`) are skipped; `undefined` when nothing else is left.
 */
export function deriveTitle(text: string): string | undefined {
  // A bounded prefix: the pattern backtracks on many unclosed tags (2.9 s for 180 KB, review F-1); 4 KB is instant.
  const typed = text.slice(0, TITLE_SCAN_CHARS).replace(/(^|\n)[ \t]*<([a-z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\2>[ \t]*(?=\r?\n|$)/gi, '\n');
  const line = typed.split(/\r?\n/).find((candidate) => candidate.trim() !== '' && !/^<\/?[\w-]+[^>]*>$/.test(candidate.trim()));
  return line?.trim().slice(0, TITLE_CHARS);
}

/** Lower-case words (letters, digits, underscore) in normalized form; the unit of search. */
function wordsOf(text: string): string[] {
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
