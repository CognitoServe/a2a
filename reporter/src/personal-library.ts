/**
 * The personal knowledge library (D-077): prompts, snippets, solutions and findings a person chooses to keep. Nothing is
 * added by itself. Items are encrypted in the personal history's database, but they are not history: retention and
 * "delete all history" leave them. Search decrypts and compares whole words here; no index, model or service is involved.
 */

import { randomUUID } from 'node:crypto';

import { cleanLabel, PROJECT_CHARS, wordsOf, type StoreAccess } from './personal-store.js';

export const LIBRARY_KINDS = ['prompt', 'snippet', 'solution', 'finding', 'discovery'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export const MAX_LIBRARY_ITEMS = 5000;
export const MAX_ITEM_CHARS = 64 * 1024;
const MAX_TITLE = 120;
const MAX_TAGS = 10;
const MAX_TAG = 30;

export interface LibraryItem {
  readonly id: string;
  readonly kind: LibraryKind;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly project: string | null;
  readonly bookmarked: boolean;
  /** The conversation it was saved from; that conversation may have been deleted since. */
  readonly source: { readonly session_ref: string; readonly seq: number } | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface LibraryFilter {
  readonly q?: string;
  readonly kind?: string;
  readonly tag?: string;
  readonly project?: string;
  readonly bookmarked?: boolean;
}

export interface Library {
  /** Newest change first; bodies are cut to a preview unless `full`. */
  list(filter?: LibraryFilter, full?: boolean): { readonly total: number; readonly items: readonly LibraryItem[]; readonly tags: readonly string[]; readonly projects: readonly string[] };
  get(id: string): LibraryItem | undefined;
  /** Adds an item, or changes the one with `id`. A text says what is wrong with the input. */
  save(input: unknown, id?: string): LibraryItem | string;
  bookmark(id: string, on: boolean): boolean;
  remove(id: string): boolean;
  /** Adds the items of an export; ones with the same kind, title and text are skipped. A text when it is not an export. */
  import(value: unknown): { readonly added: number; readonly skipped: number; readonly invalid: number } | string;
}

type Row = Record<string, unknown>;
const SESSION_REF = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type Draft = Omit<LibraryItem, 'id' | 'created_at' | 'updated_at'>;

/** Every field checked; a text says what is wrong. */
function parseItem(value: unknown): Draft | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'Not a library item.';
  const v = value as Row;
  const kind = LIBRARY_KINDS.find((k) => k === v['kind']);
  if (kind === undefined) return 'Choose a category.';
  const title = typeof v['title'] === 'string' ? cleanLabel(v['title'], MAX_TITLE) : undefined;
  if (title === undefined) return `Give it a title of at most ${MAX_TITLE} characters.`;
  const body = typeof v['body'] === 'string' ? v['body'].replace(/\r\n/g, '\n') : '';
  if (body.trim() === '') return 'The text is empty.';
  if (body.length > MAX_ITEM_CHARS) return `The text is longer than ${MAX_ITEM_CHARS} characters.`;
  const given = v['tags'] ?? [];
  if (!Array.isArray(given) || given.length > MAX_TAGS) return `Use at most ${MAX_TAGS} tags.`;
  const tags = given.map((tag) => (typeof tag === 'string' ? cleanLabel(tag.toLowerCase(), MAX_TAG) : undefined));
  if (tags.includes(undefined)) return `A tag has 1 to ${MAX_TAG} characters.`;
  const project = v['project'] === null || v['project'] === undefined || v['project'] === '' ? null : typeof v['project'] === 'string' ? cleanLabel(v['project'], PROJECT_CHARS) : undefined;
  if (project === undefined) return `A project has at most ${PROJECT_CHARS} characters.`;
  const from = v['source'] as { session_ref?: unknown; seq?: unknown } | null | undefined;
  const source = typeof from?.session_ref === 'string' && SESSION_REF.test(from.session_ref) && Number.isInteger(from.seq) && (from.seq as number) > 0 ? { session_ref: from.session_ref, seq: from.seq as number } : null;
  return { kind, title, body, tags: [...new Set(tags as string[])], project, bookmarked: v['bookmarked'] === true, source };
}

export function createLibrary({ q, transaction, seal, open }: StoreAccess): Library {
  const toItem = (row: Row): LibraryItem | undefined => {
    const text = open(row['item'], `library|${row['id'] as string}`);
    if (text === undefined) return undefined;
    const { title, body, tags } = JSON.parse(text) as { title: string; body: string; tags: string[] };
    return {
      id: row['id'] as string,
      kind: row['kind'] as LibraryKind,
      title,
      body,
      tags,
      project: (row['project'] as string | null) ?? null,
      bookmarked: Number(row['bookmarked']) === 1,
      source: typeof row['source_ref'] === 'string' ? { session_ref: row['source_ref'], seq: Number(row['source_seq']) } : null,
      created_at: row['created_at'] as string,
      updated_at: row['updated_at'] as string,
    };
  };
  const all = () => (q('SELECT * FROM library ORDER BY updated_at DESC, id').all() as Row[]).flatMap((row) => toItem(row) ?? []);
  const count = () => (q('SELECT count(*) AS n FROM library').get() as { n: number }).n;
  const write = (id: string, d: Draft, created: string, updated: string) =>
    q(
      'INSERT INTO library (id, kind, project, item, bookmarked, source_ref, source_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, project = excluded.project, item = excluded.item, bookmarked = excluded.bookmarked, updated_at = excluded.updated_at',
    ).run(id, d.kind, d.project, seal(JSON.stringify({ title: d.title, body: d.body, tags: d.tags }), `library|${id}`), d.bookmarked ? 1 : 0, d.source?.session_ref ?? null, d.source?.seq ?? null, created, updated);

  const library: Library = {
    list(filter = {}, full = false) {
      const items = all();
      const terms = wordsOf(filter.q ?? '').slice(0, 8);
      const found = items.filter((item) => {
        if (filter.kind !== undefined && item.kind !== filter.kind) return false;
        if (filter.tag !== undefined && !item.tags.includes(filter.tag)) return false;
        if (filter.project !== undefined && (item.project ?? '') !== filter.project) return false;
        if (filter.bookmarked === true && !item.bookmarked) return false;
        if (terms.length === 0) return true;
        const words = wordsOf(`${item.title} ${item.tags.join(' ')} ${item.project ?? ''} ${item.body}`);
        return terms.every((term) => words.some((word) => word.startsWith(term)));
      });
      return {
        total: items.length,
        items: full ? found : found.map((item) => ({ ...item, body: item.body.length > 400 ? `${item.body.slice(0, 400)}…` : item.body })),
        tags: [...new Set(items.flatMap((item) => item.tags))].sort(),
        projects: [...new Set(items.flatMap((item) => item.project ?? []))].sort(),
      };
    },
    get(id) {
      const row = q('SELECT * FROM library WHERE id = ?').get(id) as Row | undefined;
      return row === undefined ? undefined : toItem(row);
    },
    save(input, id) {
      const draft = parseItem(input);
      if (typeof draft === 'string') return draft;
      const now = new Date().toISOString();
      const existing = id === undefined ? undefined : library.get(id);
      if (id !== undefined && existing === undefined) return 'This item no longer exists.';
      if (existing === undefined && count() >= MAX_LIBRARY_ITEMS) return `The library holds at most ${MAX_LIBRARY_ITEMS} items.`;
      const key = existing?.id ?? randomUUID();
      write(key, draft, existing?.created_at ?? now, now);
      return library.get(key) as LibraryItem;
    },
    bookmark: (id, on) => Number(q('UPDATE library SET bookmarked = ? WHERE id = ?').run(on ? 1 : 0, id).changes) === 1,
    remove: (id) => Number(q('DELETE FROM library WHERE id = ?').run(id).changes) === 1,
    import(value) {
      const given = value as { library_version?: unknown; items?: unknown } | null;
      if (typeof given !== 'object' || given === null || given.library_version !== 1 || !Array.isArray(given.items)) return 'This file is not an A2A library export.';
      const identity = (d: { kind: string; title: string; body: string }) => JSON.stringify([d.kind, d.title, d.body]);
      const known = new Set(all().map(identity));
      let [added, skipped, invalid] = [0, 0, 0];
      const now = new Date().toISOString();
      transaction(() => {
        let room = MAX_LIBRARY_ITEMS - count();
        for (const one of given.items as unknown[]) {
          const draft = parseItem(one);
          if (typeof draft === 'string' || room <= 0) invalid += 1;
          else if (known.has(identity(draft))) skipped += 1;
          else {
            const { created_at: created } = one as Row;
            write(randomUUID(), draft, typeof created === 'string' && ISO.test(created) ? created : now, now);
            known.add(identity(draft));
            added += 1;
            room -= 1;
          }
        }
      });
      return { added, skipped, invalid };
    },
  };
  return library;
}
