/**
 * What the read-only GitHub connection last read (D-078), encrypted in the personal history's database, and which
 * sessions the person tied to it. The network part is `github.ts`.
 */

import type { StoreAccess } from './personal-store.js';

export const GITHUB_KINDS = ['issue', 'pull', 'commit', 'run'] as const;
export type GithubKind = (typeof GITHUB_KINDS)[number];

export interface GithubItem {
  /** `owner/name`. */
  readonly repo: string;
  readonly kind: GithubKind;
  /** Issue or pull request number, commit SHA, workflow run ID. */
  readonly ref: string;
  readonly title: string;
  /** As GitHub reports it: open, closed, merged, draft; success, failure, in_progress…; null for commits. */
  readonly state: string | null;
  readonly author: string | null;
  /** The head branch of a pull request or run. */
  readonly branch: string | null;
  /** The head commit of a pull request or run. */
  readonly sha: string | null;
  readonly url: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** `confirmed` or `dismissed` by the person; anything A2A concludes itself stays "inferred" and is never stored. */
export type Verdict = 'confirmed' | 'dismissed';
export interface GithubLink {
  readonly session_ref: string;
  readonly repo: string;
  readonly kind: GithubKind;
  readonly ref: string;
  readonly verdict: Verdict;
  readonly at: string;
}

export interface GithubCache {
  items(repos: readonly string[]): GithubItem[];
  /** Replaces what is known of one repository and kind. */
  replace(repo: string, kind: GithubKind, items: readonly GithubItem[]): void;
  /** Everything of repositories that are no longer chosen; all of it without an argument. */
  forget(keep?: readonly string[]): void;
  links(): GithubLink[];
  /** Null removes the person's answer. False for an unknown session. */
  setLink(link: Omit<GithubLink, 'at' | 'verdict'>, verdict: Verdict | null): boolean;
}

type Row = Record<string, unknown>;

export function createGithubCache({ q, transaction, seal, open }: StoreAccess): GithubCache {
  const name = (repo: string, kind: string, ref: string) => `github|${repo}|${kind}|${ref}`;
  return {
    items: (repos) =>
      repos.flatMap((repo) =>
        (q('SELECT * FROM github_items WHERE repo = ? ORDER BY updated_at DESC').all(repo) as Row[]).flatMap((row) => {
          const text = open(row['item'], name(repo, row['kind'] as string, row['ref'] as string));
          return text === undefined ? [] : [JSON.parse(text) as GithubItem];
        }),
      ),
    replace: (repo, kind, items) =>
      transaction(() => {
        q('DELETE FROM github_items WHERE repo = ? AND kind = ?').run(repo, kind);
        for (const item of items) q('INSERT OR REPLACE INTO github_items (repo, kind, ref, item, updated_at) VALUES (?, ?, ?, ?, ?)').run(repo, kind, item.ref, seal(JSON.stringify(item), name(repo, kind, item.ref)), item.updated_at);
      }),
    forget: (keep = []) => {
      for (const { repo } of q('SELECT DISTINCT repo FROM github_items').all() as { repo: string }[]) if (!keep.includes(repo)) q('DELETE FROM github_items WHERE repo = ?').run(repo);
    },
    links: () => q('SELECT session_ref, repo, kind, ref, verdict, at FROM github_links ORDER BY at DESC').all() as unknown as GithubLink[],
    setLink({ session_ref: session, repo, kind, ref }, verdict) {
      if (q('SELECT 1 FROM conversations WHERE session_ref = ?').get(session) === undefined) return false;
      if (verdict === null) q('DELETE FROM github_links WHERE session_ref = ? AND repo = ? AND kind = ? AND ref = ?').run(session, repo, kind, ref);
      else q('INSERT INTO github_links (session_ref, repo, kind, ref, verdict, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET verdict = excluded.verdict, at = excluded.at').run(session, repo, kind, ref, verdict, new Date().toISOString());
      return true;
    },
  };
}
