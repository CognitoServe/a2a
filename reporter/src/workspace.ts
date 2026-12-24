/**
 * The viewer's workspace routes (D-075): today, picking a session up, projects, reports, the library. `personal-viewer.ts`
 * has checked host, token and origin before any of this runs. Everything answered here stays on this computer.
 */

import type { NotificationAccess } from './personal-viewer.js';
import type { PersonalStore } from './personal-store.js';
import type { SessionSummary } from './personal-summary.js';
import { project, projects, recovery, report, reportMarkdown, today } from './personal-report.js';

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

export interface WorkspaceContext {
  readonly history: PersonalStore;
  readonly summaryOf: (ref: string) => SessionSummary | undefined;
  readonly notifications: NotificationAccess | undefined;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const bad = (error: string): Answer => ({ status: 400, body: { error } });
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
export function answerWorkspace(context: WorkspaceContext, { method, path, params }: WorkspaceRequest): Answer | Promise<Answer> | undefined {
  const { history, summaryOf } = context;
  const parts = path.split('/').slice(2);
  switch (`${method} ${parts[0]}`) {
    case 'GET today':
      return ok({ ...today(history, summaryOf), unread: unread(context) });
    case 'GET recovery': {
      const summary = REF.test(parts[1] ?? '') ? summaryOf(parts[1] as string) : undefined;
      return summary === undefined ? NOT_FOUND : ok(recovery(history, summary, parts[1] as string));
    }
    case 'GET everything': {
      // One search over all of the person's own data, for the command palette. Nothing leaves this process.
      const q = (params.get('q') ?? '').slice(0, 200);
      const words = q.toLowerCase().split(/\s+/).filter((w) => w !== '');
      const found = history.find({ q, sort: 'relevance', offset: 0, limit: 8 });
      const names = projects(history, 90).projects.map((p) => p.project as string);
      return ok({
        conversations: found.results.map((r) => ({ session_ref: r.conversation.session_ref, title: r.conversation.title, provider: r.conversation.provider, project: r.conversation.project, turns: r.conversation.turns, last_at: r.conversation.last_at, seq: r.hits[0]?.seq ?? null })),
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
      const made = report(history, summaryOf, { period, date, words: params.get('words') === '1', ...(name === null || name === '' ? {} : { project: name }) });
      return params.get('format') === 'markdown' ? { status: 200, body: reportMarkdown(made), file: `a2a-${period === 'day' ? 'daily' : 'weekly'}-report-${made.from}.md` } : ok(made);
    }
    default:
      return undefined;
  }
}
