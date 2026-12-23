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

export type ResponseStatus = 'final' | 'none' | 'missing';

export interface Turn {
  readonly seq: number;
  readonly turn_key: string | null;
  readonly prompt_at: string | null;
  readonly prompt: string | null;
  readonly prompt_truncated: boolean;
  readonly response_at: string | null;
  readonly response: string | null;
  readonly response_truncated: boolean;
  /** `final`: the agent's final message; `none`: the provider reported no message; `missing`: none observed (yet). */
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
  readonly title: string | null;
  readonly turns: number;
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
  addActivity(sessionRef: string, category: string): void;
  conversations(limit?: number): Conversation[];
  conversation(sessionRef: string): { readonly conversation: Conversation; readonly turns: Turn[] } | undefined;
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

const SCHEMA_VERSION = '1';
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
      if (version === undefined || Buffer.from(version.v).toString() !== SCHEMA_VERSION || check === undefined || open(key, Buffer.from(check.v), 'check') !== CHECK_TEXT) {
        db.close();
        return undefined;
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
      db.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?), ('check', ?)").run(Buffer.from(SCHEMA_VERSION), seal(key, CHECK_TEXT, 'check'));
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
    const title = text.split(/\r?\n/).find((line) => line.trim() !== '')?.trim().slice(0, TITLE_CHARS);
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
  const toConversation = (row: Row): Conversation => ({
    session_ref: row['session_ref'] as string,
    provider: row['provider'] as Provider,
    first_at: row['first_at'] as string,
    last_at: row['last_at'] as string,
    title: titleOf(row),
    turns: Number(row['turns'] ?? 0),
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

    addActivity(sessionRef, category) {
      transaction(() => {
        const last = latest(sessionRef);
        if (last === undefined || last['response_status'] !== 'missing') return;
        const counts = JSON.parse(last['activity'] as string) as Record<string, number>;
        counts[category] = (counts[category] ?? 0) + 1;
        q('UPDATE turns SET activity = ? WHERE id = ?').run(JSON.stringify(counts), last['id'] as number);
      });
    },

    conversations(limit = 200) {
      const rows = q(
        'SELECT c.*, (SELECT count(*) FROM turns t WHERE t.session_ref = c.session_ref) AS turns FROM conversations c ORDER BY last_at DESC LIMIT ?',
      ).all(Math.min(Math.max(1, limit), 1000)) as Row[];
      return rows.map(toConversation);
    },

    conversation(sessionRef) {
      const row = q('SELECT c.*, (SELECT count(*) FROM turns t WHERE t.session_ref = c.session_ref) AS turns FROM conversations c WHERE session_ref = ?').get(sessionRef) as Row | undefined;
      if (row === undefined) return undefined;
      const turns = (q('SELECT * FROM turns WHERE session_ref = ? ORDER BY seq').all(sessionRef) as Row[]).map(
        (turn): Turn => ({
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
        }),
      );
      return { conversation: toConversation(row), turns };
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
