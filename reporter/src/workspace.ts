/**
 * The viewer's workspace routes (D-075): today, picking a session up, projects, reports, the library. `personal-viewer.ts`
 * has checked host, token and origin before any of this runs. Everything answered here stays on this computer.
 */

import { availableRepos, chooseRepos, connectGithub, disconnectGithub, githubGet, githubOverview, githubStatus, readGithub, type GithubGet } from './github.js';
import { budgetStates, compare, compareSessions, failurePatterns, saveBudgets } from './personal-insights.js';
import type { FolderLabel } from './labels.js';
import type { NotificationAccess } from './personal-viewer.js';
import { GITHUB_KINDS } from './personal-github.js';
import type { PersonalStore } from './personal-store.js';
import { summarizeConversation, type SessionSummary } from './personal-summary.js';
import type { Webhooks } from './webhooks.js';
import { calendarStart, dayStart, live, project, projects, recovery, report, reportMarkdown, today } from './personal-report.js';

/** For whoever needs an agent's last words only: the last turns, not a history of thousands of events every time. */
export const latestOf = (history: PersonalStore) => (ref: string) => {
  const found = history.conversation(ref, { limit: 5 });
  return found === undefined ? undefined : summarizeConversation(found);
};

export interface Answer {
  readonly status: number;
  readonly body: unknown;
  /** Sent as a file with this name; `body` is then text. */
  readonly file?: string;
}

export interface WorkspaceRequest {
  readonly method: string;
  readonly path: string;
  readonly params: URLSearchParams;
  readonly body: unknown;
}

/** Folder labels (D-040), read and changed by the person in the viewer. `change` throws an `Error` that says what is wrong. */
export interface LabelAccess {
  /** `undefined` when the file cannot be understood; it is then left alone. */
  list(): readonly FolderLabel[] | undefined;
  change(folder: string, to: { readonly repository: string; readonly branch: boolean } | null): void;
  /** Whether events, and so these names, also go to a server. */
  shared(): boolean;
}

/** What the reporter lends the viewer beyond the history. */
export interface ViewerAccess {
  readonly labels?: LabelAccess;
  /** Replaces the requests to GitHub in tests. */
  readonly github?: GithubGet;
  /** The person's destinations for notifications and reports (D-081). */
  readonly webhooks?: Webhooks;
  /** When the reporter was not running or the computer slept (D-085). */
  readonly gaps?: () => readonly { readonly from: string; readonly to: string }[];
}

export interface WorkspaceContext extends ViewerAccess {
  readonly history: PersonalStore;
  readonly summaryOf: (ref: string) => Promise<SessionSummary | undefined>;
  readonly notifications: NotificationAccess | undefined;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
/** `message` is shown to the person. */
const bad = (error: string, message?: string): Answer => ({ status: 400, body: { error, ...(message === undefined ? {} : { message }) } });
const NOT_FOUND: Answer = { status: 404, body: { error: 'not_found' } };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const REF = /^[0-9a-f]{64}$/;

const daysOf = (params: URLSearchParams, fallback: number) => {
  const n = Number(params.get('days') ?? fallback);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : fallback;
};

export const SEEN = 'notifications_seen';
const unread = ({ history, notifications }: WorkspaceContext) => {
  const seen = history.vault.get(SEEN) ?? '';
  return (notifications?.history() as { at: string }[] | undefined ?? []).filter((entry) => entry.at > seen).length;
};

/** Answers a workspace route; undefined when the path is not one. */
export function answerWorkspace(context: WorkspaceContext, { method, path, params, body }: WorkspaceRequest): Answer | Promise<Answer> | undefined {
  const { history, summaryOf, labels, github: get = githubGet, webhooks } = context;
  const parts = path.split('/').slice(2);
  switch (`${method} ${parts[0]}`) {
    case 'GET today':
      return Promise.all([history.usageSince(dayStart(Date.now()).toISOString()), history.usageDays(calendarStart(Date.now()))]).then(([usage, days]) => {
        const t = today(history, latestOf(history));
        // Each day of the calendar with its usage; `without_usage`: agents that were active but reported none, so the sum lacks theirs.
        const calendar = t.calendar.map((d) => ({ ...d, usage: days.get(d.day)?.usage ?? null, without_usage: d.agents.filter((a) => !days.get(d.day)?.agents.includes(a)) }));
        return ok({ ...t, calendar, usage, unread: unread(context), budgets: budgetStates(history).filter((b) => b.state === 'near' || b.state === 'over') });
      });
    case 'GET live':
      return ok(live(history));
    case 'GET recovery': {
      if (!REF.test(parts[1] ?? '')) return NOT_FOUND;
      return summaryOf(parts[1] as string).then((summary) => (summary === undefined ? NOT_FOUND : ok(recovery(history, summary, parts[1] as string))));
    }
    case 'GET everything': {
      // One search over all of the person's own data, for the command palette. Nothing leaves this process.
      const q = (params.get('q') ?? '').slice(0, 200);
      const words = q.toLowerCase().split(/\s+/).filter((w) => w !== '');
      const found = history.find({ q, sort: 'relevance', offset: 0, limit: 8 });
      const names = projects(history, 90).projects.map((p) => p.project as string);
      return ok({
        conversations: found.results.map((r) => ({ session_ref: r.conversation.session_ref, title: r.conversation.title, provider: r.conversation.provider, project: r.conversation.project, turns: r.conversation.turns, last_at: r.conversation.last_at, seq: r.hits[0]?.seq ?? null })),
        library: words.length === 0 ? [] : history.library.list({ q }).items.slice(0, 5).map(({ id, kind, title, project: of }) => ({ id, kind, title, project: of })),
        github: words.length === 0 ? [] : history.github.items(githubStatus(history).repos.map((r) => r.repo)).filter((i) => words.every((w) => `${i.title} #${i.ref} ${i.branch ?? ''}`.toLowerCase().includes(w))).slice(0, 5).map(({ repo, kind, ref, title }) => ({ repo, kind, ref, title })),
        projects: names.filter((name) => words.every((w) => name.toLowerCase().includes(w))).slice(0, 5),
      });
    }
    case 'GET unread':
      return ok({ unread: unread(context) });
    case 'POST seen':
      history.vault.set(SEEN, new Date().toISOString());
      return ok({ unread: 0 });
    case 'GET projects':
      return ok(projects(history, daysOf(params, 30)));
    case 'GET project': {
      const found = project(history, params.get('name') ?? '', daysOf(params, 30));
      return found === undefined ? NOT_FOUND : ok(found);
    }
    case 'GET report': {
      const [period, date] = [params.get('period'), params.get('date') ?? ''];
      if ((period !== 'day' && period !== 'week') || !DAY.test(date) || Number.isNaN(Date.parse(date))) return bad('invalid_period');
      const name = params.get('project');
      const made = report(history, latestOf(history), { period, date, words: params.get('words') === '1', ...(name === null || name === '' ? {} : { project: name }) });
      return params.get('format') === 'markdown' ? { status: 200, body: reportMarkdown(made), file: `a2a-${period === 'day' ? 'daily' : 'weekly'}-report-${made.from}.md` } : ok(made);
    }
    case 'GET compare': {
      const refs = (params.get('sessions') ?? '').split(',').filter((r) => REF.test(r));
      if (refs.length === 0) return ok(compare(history, daysOf(params, 30)));
      const found = compareSessions(history, refs);
      return found === undefined ? NOT_FOUND : ok({ sessions: found });
    }
    case 'GET patterns':
      return ok(failurePatterns(history, daysOf(params, 30)));
    case 'GET budgets':
      return ok({ budgets: budgetStates(history) });
    case 'PUT budgets': {
      const problem = saveBudgets(history, (body as { budgets?: unknown } | null)?.budgets);
      return problem === undefined ? ok({ budgets: budgetStates(history) }) : bad('invalid_budgets', problem);
    }
    case 'GET library': {
      if (parts[1] === 'export') {
        const { items } = history.library.list({}, true);
        return { status: 200, body: JSON.stringify({ library_version: 1, exported_at: new Date().toISOString(), items }, null, 2), file: 'a2a-library.json' };
      }
      if (parts[1] !== undefined) {
        const item = history.library.get(parts[1]);
        return item === undefined ? NOT_FOUND : ok(item);
      }
      const text = (name: string) => params.get(name)?.slice(0, 200) || undefined;
      const [q, kind, tag, inProject] = [text('q'), text('kind'), text('tag'), text('project')];
      return ok(history.library.list({ ...(q === undefined ? {} : { q }), ...(kind === undefined ? {} : { kind }), ...(tag === undefined ? {} : { tag }), ...(inProject === undefined ? {} : { project: inProject }), bookmarked: params.get('bookmarked') === '1' }));
    }
    case 'POST library': {
      if (parts[1] === 'import') {
        const done = history.library.import(body);
        return typeof done === 'string' ? bad('invalid_file', done) : ok(done);
      }
      const saved = history.library.save(body);
      return typeof saved === 'string' ? bad('invalid_item', saved) : ok(saved);
    }
    case 'PUT library': {
      const saved = history.library.save(body, parts[1] ?? '');
      return typeof saved === 'string' ? bad('invalid_item', saved) : ok(saved);
    }
    case 'PATCH library': {
      const { bookmarked } = (body ?? {}) as { bookmarked?: unknown };
      if (typeof bookmarked !== 'boolean') return bad('invalid_body');
      return history.library.bookmark(parts[1] ?? '', bookmarked) ? ok({}) : NOT_FOUND;
    }
    case 'DELETE library':
      return history.library.remove(parts[1] ?? '') ? ok({}) : NOT_FOUND;
    case 'GET folders':
      return labels === undefined ? NOT_FOUND : ok({ folders: labels.list() ?? null, shared: labels.shared() });
    case 'PUT folders': {
      const v = body as { folder?: unknown; project?: unknown; branch?: unknown; agreed?: unknown } | null;
      if (labels === undefined) return NOT_FOUND;
      if (typeof v?.folder !== 'string' || (v.project !== null && typeof v.project !== 'string')) return bad('invalid_body');
      // A name leaves this computer when a server is configured, so it needs the person's explicit yes.
      if (v.project !== null && v.agreed !== true) return bad('not_agreed', 'Confirm what is recorded and shared first.');
      try {
        labels.change(v.folder, v.project === null ? null : { repository: v.project, branch: v.branch === true });
      } catch (error) {
        return bad('invalid_folder', `Not saved: ${error instanceof Error ? error.message : 'the labels could not be stored'}.`);
      }
      return ok({ folders: labels.list() ?? null, shared: labels.shared() });
    }
    case 'GET github':
      return ok(githubOverview(history, REF.test(params.get('session') ?? '') ? { session: params.get('session') as string } : params.get('repo') !== null ? { repo: params.get('repo') as string } : {}));
    case 'GET github-repos':
      return availableRepos(history, get).then((repos) => ok({ repos: repos ?? null }));
    case 'PUT github-token': {
      const { token } = (body ?? {}) as { token?: unknown };
      if (token === null) {
        disconnectGithub(history);
        return ok(githubStatus(history));
      }
      return connectGithub(history, get, token).then((problem) => (problem === undefined ? ok(githubStatus(history)) : bad('invalid_token', problem)));
    }
    case 'PUT github-repos': {
      const problem = chooseRepos(history, (body as { repos?: unknown } | null)?.repos);
      return problem === undefined ? ok(githubStatus(history)) : bad('invalid_repos', problem);
    }
    case 'POST github-read':
      return readGithub(history, get).then(() => ok(githubStatus(history)));
    case 'PUT github-link': {
      const v = (body ?? {}) as Record<string, unknown>;
      const kind = GITHUB_KINDS.find((k) => k === v['kind']);
      const verdict = v['verdict'] === 'confirmed' || v['verdict'] === 'dismissed' ? v['verdict'] : null;
      if (kind === undefined || !REF.test(String(v['session_ref'])) || typeof v['repo'] !== 'string' || typeof v['ref'] !== 'string' || v['ref'].length > 64 || v['repo'].length > 150) return bad('invalid_body');
      return history.github.setLink({ session_ref: String(v['session_ref']), repo: v['repo'], kind, ref: v['ref'] }, verdict) ? ok({}) : NOT_FOUND;
    }
    case 'GET webhooks':
      return webhooks === undefined ? NOT_FOUND : ok({ channels: webhooks.list() });
    case 'POST webhooks': {
      if (webhooks === undefined) return NOT_FOUND;
      if (parts[1] === undefined) {
        const added = webhooks.add(body);
        return typeof added === 'string' ? bad('invalid_destination', added) : ok(added);
      }
      const answer = (outcome: string | undefined): Answer => (outcome === undefined ? NOT_FOUND : ok({ outcome }));
      if (parts[2] === 'test') return webhooks.test(parts[1]).then(answer);
      const v = (body ?? {}) as { period?: unknown; date?: unknown; project?: unknown; agreed?: unknown };
      if (parts[2] !== 'report') return NOT_FOUND;
      if (v.agreed !== true) return bad('not_agreed', 'Read the report and confirm first.');
      if ((v.period !== 'day' && v.period !== 'week') || typeof v.date !== 'string' || !DAY.test(v.date) || Number.isNaN(Date.parse(v.date))) return bad('invalid_period');
      // Made here and always without session names and the agents' words, whatever the page asks for.
      const text = reportMarkdown(report(history, latestOf(history), { period: v.period, date: v.date, words: false, ...(typeof v.project === 'string' && v.project !== '' ? { project: v.project } : {}) }));
      return webhooks.report(parts[1], text.split('\n', 1)[0]?.replace(/^# /, '') ?? 'Report', text).then(answer);
    }
    case 'PATCH webhooks': {
      if (webhooks === undefined) return NOT_FOUND;
      const problem = webhooks.change(parts[1] ?? '', body);
      return problem === undefined ? ok({ channels: webhooks.list() }) : bad('invalid_destination', problem);
    }
    case 'DELETE webhooks':
      return webhooks?.remove(parts[1] ?? '') === true ? ok({}) : NOT_FOUND;
    default:
      return undefined;
  }
}
