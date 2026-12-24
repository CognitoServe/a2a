/**
 * The read-only GitHub connection (D-078). Runs in the reporter, for the personal viewer only: nothing it reads goes to
 * the A2A server.
 *
 * - Every request is a GET to `https://api.github.com`; there is no code here that could change anything.
 * - Public repositories need no account. For private ones the person makes a fine-grained token with read access to the
 *   repositories they choose. Classic tokens are refused: they cannot be limited to reading, or to some repositories.
 * - The token is kept encrypted with the personal history, sent only to that address, and never shown again.
 * - Requests happen when the person opens the page or presses Refresh, never in the background.
 */

import { GITHUB_KINDS, type GithubItem, type GithubKind, type GithubLink } from './personal-github.js';
import type { PersonalStore } from './personal-store.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_REPOS = 20;
const PER_PAGE = 50;
const VAULT_NAME = 'github';
export const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]{20,300}$/;
/** `owner/name`; a name of only dots would change the address. */
export const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.+$)[A-Za-z0-9._-]{1,100}$/;

export interface GithubAnswer {
  readonly status: number;
  readonly body: unknown;
  /** When the hourly limit is used up: the time it starts again. */
  readonly limitedUntil?: string;
}
/** One GET; replaced in tests. */
export type GithubGet = (path: string, token: string | undefined) => Promise<GithubAnswer>;

export const githubGet: GithubGet = async (path, token) => {
  const response = await fetch(API + path, {
    method: 'GET',
    // A renamed repository answers with a redirect; the token must not follow one anywhere.
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'A2A', ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += (chunk as Uint8Array).length;
    if (size > MAX_BYTES) throw new Error('too_large');
    chunks.push(chunk as Uint8Array);
  }
  let body: unknown = null;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    // Not JSON: the status says enough.
  }
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  const limited = (response.status === 403 || response.status === 429) && response.headers.get('x-ratelimit-remaining') === '0' && reset > 0;
  return { status: response.status, body, ...(limited ? { limitedUntil: new Date(reset * 1000).toISOString() } : {}) };
};

// ------------------------------------------------------------------------------------------------ what GitHub sends, checked

type Row = Record<string, unknown>;
const row = (v: unknown): Row => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Row) : {});
const text = (v: unknown, max = 300): string | null => (typeof v === 'string' && v !== '' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').slice(0, max) : null);
const iso = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const link = (v: unknown): string | null => (typeof v === 'string' && v.startsWith('https://github.com/') && v.length < 500 ? v : null);

/** One item of a list, or undefined when it is not what the documentation says. */
function toItem(repo: string, kind: GithubKind, value: unknown): GithubItem | undefined {
  const v = row(value);
  const login = text(row(v['user'] ?? v['author'] ?? v['actor'])['login'], 60);
  const url = link(v['html_url']);
  if (url === null) return undefined;
  const make = (item: { ref: string | null; title: string | null; created: string | null; updated: string | null; state?: string | null; author?: string | null; branch?: string | null; sha?: string | null }): GithubItem | undefined =>
    item.ref === null || item.created === null
      ? undefined
      : { repo, kind, ref: item.ref, title: item.title ?? '(no title)', state: item.state ?? null, author: item.author ?? login, branch: item.branch ?? null, sha: item.sha ?? null, url, created_at: item.created, updated_at: item.updated ?? item.created };
  const number = Number.isInteger(v['number']) ? String(v['number']) : null;
  if (kind === 'issue') return v['pull_request'] !== undefined ? undefined : make({ ref: number, title: text(v['title']), state: text(v['state'], 20), created: iso(v['created_at']), updated: iso(v['updated_at']) });
  if (kind === 'pull') {
    const head = row(v['head']);
    const state = v['merged_at'] ? 'merged' : v['draft'] === true && v['state'] === 'open' ? 'draft' : text(v['state'], 20);
    return make({ ref: number, title: text(v['title']), state, branch: text(head['ref'], 255), sha: text(head['sha'], 64), created: iso(v['created_at']), updated: iso(v['updated_at']) });
  }
  if (kind === 'commit') {
    const commit = row(v['commit']);
    const at = iso(row(commit['committer'])['date']);
    // The first line only; the author's email address is never kept.
    return make({ ref: text(v['sha'], 64), title: text(String(commit['message'] ?? '').split('\n')[0]), author: login ?? text(row(commit['author'])['name'], 60), sha: text(v['sha'], 64), created: at, updated: at });
  }
  return make({ ref: Number.isInteger(v['id']) ? String(v['id']) : null, title: text(v['name']), state: text(v['conclusion'], 30) ?? text(v['status'], 30), branch: text(v['head_branch'], 255), sha: text(v['head_sha'], 64), created: iso(v['created_at']), updated: iso(v['updated_at']) });
}

const PATHS: Readonly<Record<GithubKind, string>> = {
  issue: `issues?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}`,
  pull: `pulls?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}`,
  commit: `commits?per_page=${PER_PAGE}`,
  run: `actions/runs?per_page=${PER_PAGE}`,
};

// ------------------------------------------------------------------------------------------------ the connection

export interface GithubRepo {
  readonly repo: string;
  /** The A2A project whose sessions may belong to this repository. */
  readonly project: string | null;
}
type Outcome = 'ok' | 'not_permitted' | 'not_found' | 'limited' | 'unreachable' | 'token_refused';
interface Settings {
  readonly token?: string;
  readonly login?: string;
  readonly repos: readonly GithubRepo[];
  readonly read: Readonly<Record<string, { readonly at: string; readonly outcome: Partial<Record<GithubKind, Outcome>> }>>;
  readonly limited_until?: string;
}
export interface GithubStatus extends Omit<Settings, 'token'> {
  /** A token is stored; its value is never returned. */
  readonly token: boolean;
}

const EMPTY: Settings = { repos: [], read: {} };
const settingsOf = (history: PersonalStore): Settings => {
  try {
    return { ...EMPTY, ...(JSON.parse(history.vault.get(VAULT_NAME) ?? '{}') as Partial<Settings>) };
  } catch {
    return EMPTY;
  }
};
const write = (history: PersonalStore, settings: Settings) => history.vault.set(VAULT_NAME, JSON.stringify(settings));
export const githubStatus = (history: PersonalStore): GithubStatus => {
  const { token, ...rest } = settingsOf(history);
  return { ...rest, token: token !== undefined };
};

const outcomeOf = ({ status, limitedUntil }: GithubAnswer): Outcome =>
  status === 200 ? 'ok' : limitedUntil !== undefined || status === 429 ? 'limited' : status === 401 ? 'token_refused' : status === 403 ? 'not_permitted' : status === 404 || status === 301 || status === 409 ? 'not_found' : 'unreachable';

/** Checks a token with GitHub and keeps it. A text says why not. */
export async function connectGithub(history: PersonalStore, get: GithubGet, token: unknown): Promise<string | undefined> {
  const given = typeof token === 'string' ? token.trim() : '';
  if (/^gh[a-z]_/.test(given)) return 'This is not a fine-grained token. Classic tokens cannot be limited to reading, so A2A does not accept them.';
  if (!FINE_GRAINED.test(given)) return 'A fine-grained token starts with github_pat_.';
  const answer = await get('/user', given).catch(() => undefined);
  if (answer === undefined) return 'GitHub could not be reached.';
  const login = text(row(answer.body)['login'], 60);
  if (answer.status !== 200 || login === null) return answer.status === 401 ? 'GitHub refused this token. It may have expired or been deleted.' : 'GitHub did not accept this token.';
  write(history, { ...settingsOf(history), token: given, login });
  return undefined;
}

/** Forgets the token, the chosen repositories and everything read; the person's own answers about sessions stay. */
export function disconnectGithub(history: PersonalStore): void {
  history.vault.set(VAULT_NAME, null);
  history.github.forget();
}

/** The repositories the token may read, most recently pushed first. */
export async function availableRepos(history: PersonalStore, get: GithubGet): Promise<string[] | undefined> {
  const { token } = settingsOf(history);
  if (token === undefined) return [];
  const answer = await get('/user/repos?sort=pushed&per_page=100', token).catch(() => undefined);
  if (answer?.status !== 200 || !Array.isArray(answer.body)) return undefined;
  return answer.body.flatMap((r) => {
    const name = text(row(r)['full_name'], 150);
    return name !== null && REPO_NAME.test(name) ? [name] : [];
  });
}

export function chooseRepos(history: PersonalStore, value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length > MAX_REPOS) return `Choose at most ${MAX_REPOS} repositories.`;
  const repos: GithubRepo[] = [];
  for (const one of value) {
    const { repo, project } = row(one);
    if (typeof repo !== 'string' || !REPO_NAME.test(repo)) return 'A repository is written as owner/name.';
    if (project !== null && project !== undefined && (typeof project !== 'string' || project.length > 60)) return 'Unknown project.';
    if (!repos.some((r) => r.repo.toLowerCase() === repo.toLowerCase())) repos.push({ repo, project: typeof project === 'string' && project !== '' ? project : null });
  }
  const settings = settingsOf(history);
  write(history, { ...settings, repos, read: Object.fromEntries(Object.entries(settings.read).filter(([name]) => repos.some((r) => r.repo === name))) });
  history.github.forget(repos.map((r) => r.repo));
  return undefined;
}

let reading: Promise<void> | undefined;
/** Reads the chosen repositories again; a second call while one runs waits for the first. */
export function readGithub(history: PersonalStore, get: GithubGet): Promise<void> {
  reading ??= (async () => {
    const { token, repos } = settingsOf(history);
    let limitedUntil: string | undefined;
    for (const { repo } of repos) {
      const outcome: Partial<Record<GithubKind, Outcome>> = {};
      await Promise.all(
        GITHUB_KINDS.map(async (kind) => {
          const answer = await get(`/repos/${repo}/${PATHS[kind]}`, token).catch(() => undefined);
          outcome[kind] = answer === undefined ? 'unreachable' : outcomeOf(answer);
          limitedUntil = answer?.limitedUntil ?? limitedUntil;
          const list = kind === 'run' ? row(answer?.body)['workflow_runs'] : answer?.body;
          // Only a full answer replaces what is known; after a failure the page says how old it is.
          if (outcome[kind] === 'ok' && Array.isArray(list)) history.github.replace(repo, kind, list.flatMap((v) => toItem(repo, kind, v) ?? []));
        }),
      );
      const now = settingsOf(history); // The person may have changed the choice meanwhile.
      if (!now.repos.some((r) => r.repo === repo)) history.github.forget(now.repos.map((r) => r.repo));
      else {
        const { limited_until: _old, ...rest } = now;
        write(history, { ...rest, read: { ...now.read, [repo]: { at: new Date().toISOString(), outcome } }, ...(limitedUntil === undefined ? {} : { limited_until: limitedUntil }) });
      }
      if (limitedUntil !== undefined) break;
    }
  })().finally(() => {
    reading = undefined;
  });
  return reading;
}

// ------------------------------------------------------------------------------------------------ sessions and artifacts

export type Basis = 'person' | 'branch' | 'mention' | 'time';
export interface Association {
  readonly session_ref: string;
  readonly repo: string;
  readonly kind: GithubKind;
  readonly ref: string;
  /** Confirmed only by the person. Everything else is A2A's inference, and `basis` says from what. */
  readonly confirmed: boolean;
  readonly basis: Basis;
}
export interface SessionFacts {
  readonly session_ref: string;
  readonly title: string | null;
  readonly project: string | null;
  readonly first_at: string;
  readonly last_at: string;
  readonly branches: readonly string[];
}

/** Branches everyone works on say nothing about which pull request a session belongs to. */
const SHARED_BRANCH = /^(main|master|develop|dev|trunk|head)$/i;
/** A commit usually follows the last observed event of the session that wrote it. */
const COMMIT_AFTER_MS = 15 * 60_000;

/**
 * Which sessions may belong to which artifacts. The person's answers come first: what they dismissed is never inferred
 * again. Inference needs the session's project to be tied to the repository, and then the same branch, the number in the
 * session's name, or a commit made while the session was active.
 */
export function associate(sessions: readonly SessionFacts[], items: readonly GithubItem[], repos: readonly GithubRepo[], links: readonly GithubLink[]): Association[] {
  const key = (s: string, i: { repo: string; kind: string; ref: string }) => `${s}|${i.repo}|${i.kind}|${i.ref}`;
  const answered = new Map(links.map((l) => [key(l.session_ref, l), l.verdict]));
  const found: Association[] = links.filter((l) => l.verdict === 'confirmed').map((l) => ({ session_ref: l.session_ref, repo: l.repo, kind: l.kind, ref: l.ref, confirmed: true, basis: 'person' }));
  for (const { repo, project } of repos) {
    if (project === null) continue;
    const mine = items.filter((i) => i.repo === repo);
    for (const s of sessions) {
      if (s.project !== project) continue;
      const own = new Set(s.branches.filter((b) => !SHARED_BRANCH.test(b)));
      const numbers = new Set([...(s.title ?? '').matchAll(/(?:^|[\s(])#(\d{1,7})\b/g)].map((m) => m[1]));
      const until = Date.parse(s.last_at) + COMMIT_AFTER_MS;
      for (const item of mine) {
        if (answered.has(key(s.session_ref, item))) continue;
        const basis: Basis | undefined =
          (item.kind === 'pull' || item.kind === 'run') && item.branch !== null && own.has(item.branch)
            ? 'branch'
            : (item.kind === 'issue' || item.kind === 'pull') && numbers.has(item.ref)
              ? 'mention'
              : item.kind === 'commit' && item.created_at >= s.first_at && Date.parse(item.created_at) <= until
                ? 'time'
                : undefined;
        if (basis !== undefined) found.push({ session_ref: s.session_ref, repo, kind: item.kind, ref: item.ref, confirmed: false, basis });
      }
    }
  }
  return found;
}

/** The repository page: items, sessions that may belong to them, and what could not be read. */
export function githubOverview(history: PersonalStore, only?: { readonly repo?: string; readonly session?: string }) {
  const status = githubStatus(history);
  const repos = status.repos.filter((r) => only?.repo === undefined || r.repo === only.repo);
  const items = history.github.items(repos.map((r) => r.repo));
  const conversations = only?.session === undefined ? history.conversations(500) : [history.conversationInfo(only.session)].filter((c) => c !== undefined);
  const branches = new Map<string, string[]>();
  for (const b of history.branches(conversations.map((c) => c.session_ref))) branches.set(b.session_ref, [...(branches.get(b.session_ref) ?? []), b.branch]);
  const sessions = conversations.map((c) => ({ session_ref: c.session_ref, title: c.title, provider: c.provider, project: c.project, first_at: c.first_at, last_at: c.last_at, branches: branches.get(c.session_ref) ?? [] }));
  const known = new Set(items.map((i) => `${i.repo}|${i.kind}|${i.ref}`));
  const associations = associate(sessions, items, repos, history.github.links()).filter((a) => known.has(`${a.repo}|${a.kind}|${a.ref}`) && sessions.some((s) => s.session_ref === a.session_ref));
  const used = new Set(associations.map((a) => a.session_ref));
  return { status, items: only?.session === undefined ? items : items.filter((i) => associations.some((a) => a.repo === i.repo && a.kind === i.kind && a.ref === i.ref)), associations, sessions: sessions.filter((s) => used.has(s.session_ref)).map(({ session_ref, title, provider }) => ({ session_ref, title, provider })) };
}
