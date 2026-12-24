/**
 * The Team page (D-080): people, activity, projects, handoffs and notes, standup, opt-in usage and the workspace's
 * history. It shows what members chose to share; nothing here reaches anyone's agents.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';

import type { AuthApi, HistoryEntry, Overlap, Post, SharedProject, Standup, Team, TeamFeed, TeamNotices, TeamUsage } from '../api/auth.ts';
import { PROVIDERS, type Provider, type SessionStatus, type SessionView } from '../api/types.ts';
import { StatusChip } from '../components/Status.tsx';
import { CAUTION, Section } from '../components/ui.tsx';
import { elapsedSince, formatWhen, PROVIDER_LABEL, sessionTitle } from '../format.ts';
import { ShareForm } from './ShareForm.tsx';
import { TeamView } from './TeamView.tsx';
import { Problem } from './ui.tsx';

interface TeamSpaceProps {
  readonly auth: AuthApi;
  readonly team: Team;
  readonly now: () => number;
  readonly refreshMs: number;
  readonly notices: TeamNotices | undefined;
  /** Reads the notices again after something here changed them. */
  readonly onNotices: () => void;
  /** Sessions the reader can see, to refer to one of their own in a handoff. */
  readonly sessions: readonly SessionView[];
  readonly onOpen: (ref: string) => void;
}

const TABS = ['people', 'activity', 'projects', 'notes', 'standup', 'usage', 'history'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Readonly<Record<Tab, string>> = { people: 'People', activity: 'Activity', projects: 'Projects', notes: 'Handoffs and notes', standup: 'Standup', usage: 'Usage', history: 'Workspace history' };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const agents = (providers: readonly string[]) => providers.map((p) => PROVIDER_LABEL[p as Provider] ?? p).join(', ');

/** Reads `path` of the workspace, again every `refreshMs`. An old answer is dropped on failure: it could be wrong by now. */
function useTeamRead<T>(auth: AuthApi, teamId: string, path: string, refreshMs: number, field?: string): { data: T | undefined; problem: string | undefined; reload: () => void } {
  const [state, setState] = useState<{ key: string; data: T | undefined; problem: string | undefined }>({ key: '', data: undefined, problem: undefined });
  const [turn, setTurn] = useState(0);
  const url = `/teams/${encodeURIComponent(teamId)}/${path}`;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await auth.read<T>(url, field);
      if (!live) return;
      setState({ key: url, data: result.ok ? result.data : undefined, problem: result.ok ? undefined : result.code });
      if (refreshMs > 0) timer = setTimeout(() => void load(), refreshMs);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [auth, url, field, refreshMs, turn]);
  const current = state.key === url;
  return { data: current ? state.data : undefined, problem: current ? state.problem : undefined, reload: useCallback(() => setTurn((n) => n + 1), []) };
}

const Loading = ({ problem }: { problem: string | undefined }) => (problem === undefined ? <p className="text-base text-faint">Loading…</p> : <Problem code={problem} />);
const Empty = ({ children }: { children: ReactNode }) => <p className="panel max-w-3xl px-5 py-4 text-base text-muted">{children}</p>;

export function TeamSpace(props: TeamSpaceProps) {
  const { auth, team, now, refreshMs, notices } = props;
  const [tab, setTab] = useState<Tab>('people');
  const [project, setProject] = useState<string | undefined>();
  const news: Partial<Record<Tab, number>> = { notes: (notices?.handoffs ?? 0) + (notices?.posts ?? 0), activity: notices?.overlaps ?? 0 };
  const openProject = (name: string) => {
    setProject(name);
    setTab('projects');
  };
  return (
    <div className="space-y-6">
      <nav aria-label="Team pages" className="flex gap-1 overflow-x-auto border-b border-line">
        {TABS.filter((t) => t !== 'history' || team.role !== 'member').map((t) => (
          <button
            key={t}
            type="button"
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => {
              setProject(undefined);
              setTab(t);
            }}
            className={`-mb-px flex min-h-9 shrink-0 items-center gap-2 border-b-2 px-3 text-base whitespace-nowrap -outline-offset-2 ${tab === t ? 'border-ink font-semibold text-ink' : 'border-transparent text-muted hover:text-body'}`}
          >
            {TAB_LABEL[t]}
            {(news[t] ?? 0) > 0 && <span className="min-w-5 rounded-full bg-control px-1.5 text-center text-meta font-semibold text-ink tabular-nums" aria-label={`${news[t]} new`}>{news[t]}</span>}
          </button>
        ))}
      </nav>
      {tab === 'people' && <TeamView auth={auth} teamId={team.team_id} now={now} refreshMs={refreshMs} />}
      {tab === 'activity' && <Activity {...props} onProject={openProject} />}
      {tab === 'projects' && (project === undefined ? <Projects {...props} onProject={openProject} /> : <ProjectPage {...props} name={project} onBack={() => setProject(undefined)} />)}
      {tab === 'notes' && <Notes {...props} onProject={openProject} />}
      {tab === 'standup' && <StandupPage {...props} />}
      {tab === 'usage' && <Usage {...props} />}
      {tab === 'history' && <History {...props} />}
    </div>
  );
}

function Overlaps({ overlaps, now, onOpen }: { overlaps: readonly Overlap[]; now: number; onOpen: (ref: string) => void }) {
  if (overlaps.length === 0) return null;
  return (
    <section aria-label="Potential overlaps" className={`space-y-2 ${CAUTION}`}>
      <h2 className="text-title font-semibold text-ink">Potential overlap</h2>
      {overlaps.map((o) => (
        <div key={o.repository}>
          <p>
            <strong className="font-semibold text-ink">{o.repository}</strong>: {o.me ? 'you and others have' : 'several people have'} active agents in this project.
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-meta text-muted">
            {o.sessions.map((s) => (
              <li key={s.session_ref}>
                <button type="button" className="link" onClick={() => onOpen(s.session_ref)}>{s.me ? 'You' : s.owner}</button> · {PROVIDER_LABEL[s.provider]}
                {s.branch === null ? ' · branch unknown' : ` · ${s.branch}`} · {elapsedSince(s.last_event_at, now)} ago
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="text-meta text-muted">Inferred: the same project label within half an hour, and no known difference in branch. A2A does not know which files anyone changes.</p>
    </section>
  );
}

const FEED_TEXT: Readonly<Record<string, string>> = {
  session_start: 'started a session',
  session_end: 'ended a session',
  permission_request: 'has an agent waiting for approval',
  agent_turn_failure: 'had a turn that failed',
  handoff: 'shared a handoff',
  summary: 'shared a summary',
  standup: 'wrote a standup note',
};

function Activity({ auth, team, now, refreshMs, onOpen, onProject }: TeamSpaceProps & { onProject: (name: string) => void }) {
  const { data, problem } = useTeamRead<TeamFeed>(auth, team.team_id, 'feed', refreshMs);
  if (data === undefined) return <Loading problem={problem} />;
  return (
    <div className="space-y-6">
      <Overlaps overlaps={data.overlaps} now={now()} onOpen={onOpen} />
      {data.feed.length === 0 ? (
        <Empty>Nothing in the last 7 days that anyone shares with this workspace.</Empty>
      ) : (
        <Section title="Last 7 days" hint="Latest first">
          <ol className="panel divide-y divide-line">
            {data.feed.map((f, i) => (
              <li key={`${f.at}-${i}`} className="grid grid-cols-[8.5rem_1fr] gap-x-4 px-5 py-2.5 text-base max-sm:grid-cols-1">
                <time className="text-meta leading-5 text-faint tabular-nums">{formatWhen(f.at, now())}</time>
                <span className="min-w-0 text-muted">
                  <span className="font-medium text-ink">{f.me ? 'You' : f.who}</span> {f.me ? (FEED_TEXT[f.what] ?? f.what).replace(/^has /, 'have ') : (FEED_TEXT[f.what] ?? f.what)}
                  {f.title !== null && <>: <span className="text-body">{f.title}</span></>}
                  {f.provider !== null && ` · ${PROVIDER_LABEL[f.provider]}`}
                  {f.repository !== null && <> · <button type="button" className="link" onClick={() => onProject(f.repository as string)}>{f.repository}</button></>}
                  {f.session_ref !== null && <> · <button type="button" className="link" onClick={() => onOpen(f.session_ref as string)}>session</button></>}
                </span>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}

function Projects({ auth, team, now, refreshMs, onProject }: TeamSpaceProps & { onProject: (name: string) => void }) {
  const { data, problem } = useTeamRead<TeamFeed>(auth, team.team_id, 'feed', refreshMs);
  if (data === undefined) return <Loading problem={problem} />;
  if (data.projects.length === 0) return <Empty>No shared project yet. A project appears when someone gives a folder a name in A2A and shares it here.</Empty>;
  return (
    <Section title="Shared projects" hint="Last 30 days">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
        {data.projects.map((p) => (
          <li key={p.repository} className="panel p-4">
            <button type="button" className="text-left text-title font-semibold text-ink underline-offset-4 hover:underline" onClick={() => onProject(p.repository)}>{p.repository}</button>
            <p className="mt-1 text-base text-body">{plural(p.sessions, 'session')}{p.open > 0 && `, ${p.open} open`}</p>
            <p className="text-base text-muted">{p.people.join(', ')}</p>
            <p className="mt-1 text-meta text-faint">{agents(p.providers)} · last active {elapsedSince(p.last_event_at, now())} ago</p>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** One row of columns per agent on one scale; neutral, because colour means state here. */
function DayBars({ days, rows, unit }: { days: readonly string[]; rows: readonly { readonly name: string; readonly values: ReadonlyMap<string, number> }[]; unit: string }) {
  const max = Math.max(1, ...rows.flatMap((r) => [...r.values.values()]));
  return (
    <div className="space-y-3">
      {rows.map((r) => {
        const total = [...r.values.values()].reduce((a, b) => a + b, 0);
        return (
          <div key={r.name} className="grid grid-cols-[7.5rem_1fr_5rem] items-end gap-3 text-base">
            <span className="text-body">{r.name}</span>
            <svg role="img" aria-label={`${r.name}: ${plural(total, unit)} over ${days.length} days`} viewBox={`0 0 ${days.length * 10} 36`} preserveAspectRatio="none" className="h-9 w-full border-b border-line-strong">
              {days.map((day, i) => {
                const n = r.values.get(day) ?? 0;
                const height = n === 0 ? 0 : Math.max(2, (n / max) * 34);
                return (
                  <g key={day}>
                    <rect x={i * 10} y={0} width={10} height={36} fill="transparent"><title>{`${day}: ${plural(n, unit)}`}</title></rect>
                    <rect x={i * 10 + 1.5} y={36 - height} width={7} height={height} className="pointer-events-none fill-muted" />
                  </g>
                );
              })}
            </svg>
            <span className="text-right text-ink tabular-nums">{total}</span>
          </div>
        );
      })}
      <p className="flex justify-between pr-[5.75rem] pl-[8.25rem] text-meta text-faint tabular-nums"><span>{days[0]}</span><span>{days.at(-1)}</span></p>
    </div>
  );
}
const lastDays = (n: number, now: number) => Array.from({ length: n }, (_, i) => new Date(now - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));

function byProvider<T extends { readonly provider: Provider; readonly day: string }>(items: readonly T[], value: (item: T) => number) {
  return PROVIDERS.filter((p) => items.some((d) => d.provider === p)).map((p) => {
    const values = new Map<string, number>();
    for (const d of items) if (d.provider === p) values.set(d.day, (values.get(d.day) ?? 0) + value(d));
    return { name: PROVIDER_LABEL[p], values };
  });
}

const TH = 'py-1.5 pr-6 text-left font-normal';
const TD = 'py-2.5 pr-6';

function ProjectPage({ auth, team, now, refreshMs, onOpen, name, onBack, onNotices }: TeamSpaceProps & { name: string; onBack: () => void }) {
  const { data, problem, reload } = useTeamRead<SharedProject>(auth, team.team_id, `shared-project?name=${encodeURIComponent(name)}`, refreshMs);
  const back = <button type="button" className="link text-base" onClick={onBack}>All projects</button>;
  if (data === undefined) return <div className="space-y-4">{back}{problem === 'not_found' ? <Empty>Nothing shared about {name} in the last 30 days.</Empty> : <Loading problem={problem} />}</div>;
  const time = now();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline gap-x-4">
        <h2 className="font-display text-heading font-semibold tracking-tight text-ink">{name}</h2>
        {back}
      </div>
      <Overlaps overlaps={data.overlaps} now={time} onOpen={onOpen} />
      {data.sessions.length > 0 && (
        <div className="grid gap-3 xl:grid-cols-2">
          <section aria-label="Sessions per day" className="panel space-y-4 p-5">
            <h3 className="text-title font-semibold text-ink">Active sessions per day</h3>
            <DayBars days={lastDays(30, time)} rows={byProvider(data.days, (d) => d.sessions)} unit="session" />
          </section>
          <section aria-label="People in this project" className="panel p-5">
            <h3 className="text-title font-semibold text-ink">People</h3>
            <table className="mt-2 w-full text-base">
              <thead className="text-meta text-faint"><tr><th className={TH}>Name</th><th className={TH}>Sessions</th><th className={TH}>Branches</th><th className={TH}>Last active</th></tr></thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={p.name} className="border-t border-line"><td className={`${TD} text-ink`}>{p.name}</td><td className={`${TD} tabular-nums`}>{p.sessions}</td><td className={`${TD} text-muted`}>{p.branches.join(', ') || 'not reported'}</td><td className={`${TD} text-muted`}>{elapsedSince(p.last_event_at, time)} ago</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
      {data.posts.length > 0 && <Section title="Handoffs and notes"><PostList auth={auth} team={team} posts={data.posts} now={time} onOpen={onOpen} onChanged={() => { reload(); onNotices(); }} /></Section>}
      {data.sessions.length > 0 && (
        <Section title="Sessions" count={data.sessions.length} hint="Last 30 days">
          <ul className="panel divide-y divide-line">
            {data.sessions.map((s) => (
              <li key={s.session_ref} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-base">
                <span className="w-32"><StatusChip status={s.status as SessionStatus} /></span>
                <button type="button" className="link" onClick={() => onOpen(s.session_ref)}>{s.owner}</button>
                <span className="text-muted">{PROVIDER_LABEL[s.provider]}{s.branch !== null && ` · ${s.branch}`}</span>
                <span className="ml-auto text-meta text-faint">{elapsedSince(s.last_event_at, time)} ago</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

const KIND_LABEL = { handoff: 'Handoff', summary: 'Summary', standup: 'Standup note' } as const;

function PostList({ auth, team, posts, now, onOpen, onChanged, onProject }: { auth: AuthApi; team: Team; posts: readonly Post[]; now: number; onOpen: (ref: string) => void; onChanged: () => void; onProject?: (name: string) => void }) {
  const [problem, setProblem] = useState<string | undefined>();
  const [removing, setRemoving] = useState<string | undefined>();
  const act = async (path: string, body: Record<string, string>) => {
    const result = await auth.act(`/teams/${encodeURIComponent(team.team_id)}/posts/${path}`, body);
    setProblem(result.ok ? undefined : result.code);
    onChanged();
  };
  const answer = (p: Post, value: string, text: string, style = 'btn') => <button key={value} type="button" className={style} onClick={() => void act('answer', { post_id: p.post_id, answer: value })}>{text}</button>;
  return (
    <div className="space-y-3">
      <Problem code={problem} />
      <ul className="space-y-3">
        {posts.map((p) => {
          const actions = [
            ...(p.kind === 'handoff' && p.state === 'open' && !p.mine ? [answer(p, 'accepted', 'Take it over', 'btn-primary'), ...(p.to_me ? [answer(p, 'declined', 'Decline')] : [])] : []),
            ...(p.kind === 'handoff' && p.state === 'accepted' && (p.mine || p.i_answered) ? [answer(p, 'done', 'Mark as done')] : []),
          ];
          return (
            <li key={p.post_id} aria-label={p.title} className="panel p-5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="text-title font-semibold text-ink">{p.title}</h3>
                <span className="text-meta text-faint">{KIND_LABEL[p.kind]}</span>
                {(p.mine || (team.role !== 'member' && p.recipient === null)) && (
                  <button type="button" className={`ml-auto text-meta underline underline-offset-2 ${removing === p.post_id ? 'text-failed' : 'text-muted hover:text-body'}`} onClick={() => (removing === p.post_id ? void act('delete', { post_id: p.post_id }) : setRemoving(p.post_id))}>
                    {removing === p.post_id ? 'Delete for everyone?' : 'Delete'}
                  </button>
                )}
              </div>
              <p className="text-meta text-muted">
                {p.mine ? 'You' : p.author} to {p.recipient === null ? team.name : p.to_me ? 'you only' : `${p.recipient} only`} · {formatWhen(p.created_at, now)}
                {p.repository !== null && (onProject === undefined ? ` · ${p.repository}` : <> · <button type="button" className="link" onClick={() => onProject(p.repository as string)}>{p.repository}</button></>)}
                {p.session_ref !== null && <> · <button type="button" className="link" onClick={() => onOpen(p.session_ref as string)}>session</button></>}
              </p>
              <p className="mt-3 max-w-3xl text-base break-words whitespace-pre-wrap text-body">{p.body}</p>
              {p.kind === 'handoff' && p.state !== 'open' && <p className="mt-3 text-base text-muted">{{ accepted: 'Taken over by', declined: 'Declined by', done: 'Marked as done by' }[p.state as 'accepted'] ?? p.state} {p.i_answered ? 'you' : (p.state_by ?? 'someone')}</p>}
              {actions.length > 0 && <div className="mt-4 flex flex-wrap gap-2">{actions}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Notes({ auth, team, now, refreshMs, sessions, onOpen, onNotices, onProject }: TeamSpaceProps & { onProject: (name: string) => void }) {
  const { data, problem, reload } = useTeamRead<{ readonly posts: readonly Post[]; readonly people: readonly { readonly member_id: string; readonly name: string }[] }>(auth, team.team_id, 'posts', refreshMs);
  const [writing, setWriting] = useState(false);
  const path = `/teams/${encodeURIComponent(team.team_id)}`;
  // Opening this page is reading the notes; open handoffs keep counting until they are answered.
  useEffect(() => {
    void auth.act(`${path}/preferences`, { seen: 'yes' }).then(onNotices);
  }, [auth, path, onNotices]);
  if (data === undefined) return <Loading problem={problem} />;
  const own = sessions.filter((s) => s.mine === true).map((s) => ({ ref: s.session_ref, name: `${sessionTitle(s)} · ${PROVIDER_LABEL[s.provider]}`, repository: s.repository }));
  return (
    <div className="space-y-5">
      {writing ? (
        <ShareForm
          team={team}
          people={data.people}
          sessions={own}
          onCancel={() => setWriting(false)}
          onShare={async (body) => {
            const result = await auth.act(`${path}/posts`, body);
            if (!result.ok) return result.code;
            setWriting(false);
            reload();
            return undefined;
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" className="btn-primary" onClick={() => setWriting(true)}>Write a handoff or note</button>
          <span className="text-base text-muted">Only what you write here is shared. Your conversations stay on your computer.</span>
        </div>
      )}
      {data.posts.length === 0 ? <Empty>Nothing shared yet.</Empty> : <PostList auth={auth} team={team} posts={data.posts} now={now()} onOpen={onOpen} onProject={onProject} onChanged={() => { reload(); onNotices(); }} />}
    </div>
  );
}

const startOfDay = (ms: number) => new Date(new Date(ms).setHours(0, 0, 0, 0));
/** The local day, or the Monday-to-Sunday week, that contains `day` (YYYY-MM-DD). */
export function standupRange(day: string, period: 'day' | 'week'): { from: Date; to: Date } {
  const from = startOfDay(new Date(`${day}T12:00:00`).getTime());
  if (period === 'week') from.setDate(from.getDate() - ((from.getDay() + 6) % 7));
  const to = new Date(from);
  to.setDate(to.getDate() + (period === 'week' ? 7 : 1));
  return { from, to: new Date(to.getTime() - 1) };
}
const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const projectLine = (p: Standup['people'][number]['projects'][number]) => `${p.repository ?? 'No project name'}: ${plural(p.sessions, 'session')} (${agents(p.providers)})`;

export function standupMarkdown(team: string, title: string, people: Standup['people']): string {
  // Names and texts come from people: a line of theirs must not become a heading or a list of ours.
  const plain = (text: string) => text.replace(/([\\`*_[\]<>#|])/g, '\\$1');
  const lines = [`# ${plain(team)}: ${title}`, ''];
  for (const p of people) {
    lines.push(`## ${plain(p.name)}`, '');
    for (const x of p.projects) lines.push(`- ${plain(projectLine(x))}`);
    if (p.waiting > 0) lines.push(`- ${plural(p.waiting, 'session')} waiting for approval or failed`);
    for (const n of p.notes) lines.push('', `**${plain(n.title)}**${n.repository === null ? '' : ` (${plain(n.repository)})`}`, '', ...n.body.split('\n').map((l) => `> ${plain(l)}`));
    lines.push('');
  }
  if (people.length === 0) lines.push('Nothing was shared.', '');
  lines.push('From observed agent events and notes their authors shared. Sessions are not a measure of work done.', '');
  return lines.join('\n');
}

function StandupPage({ auth, team, now, refreshMs }: TeamSpaceProps) {
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [day, setDay] = useState(() => localDay(new Date(now())));
  const [copied, setCopied] = useState(false);
  const { from, to } = standupRange(day, period);
  const { data, problem } = useTeamRead<Standup>(auth, team.team_id, `standup?from=${from.toISOString()}&to=${to.toISOString()}`, refreshMs);
  const title = period === 'day' ? `daily report, ${localDay(from)}` : `weekly report, ${localDay(from)} to ${localDay(to)}`;
  const text = () => standupMarkdown(team.name, title, data?.people ?? []);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Period" className="select" value={period} onChange={(e) => setPeriod(e.target.value as 'day' | 'week')}>
          <option value="day">Day</option>
          <option value="week">Week</option>
        </select>
        <input aria-label="Date" type="date" className="field w-auto!" value={day} max={localDay(new Date(now()))} onChange={(e) => e.target.value !== '' && setDay(e.target.value)} />
        <span className="ml-auto flex gap-2">
          <button type="button" className="btn" disabled={data === undefined} onClick={async () => { await navigator.clipboard.writeText(text()); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? 'Copied' : 'Copy as text'}</button>
          <button
            type="button"
            className="btn"
            disabled={data === undefined}
            onClick={() => {
              const url = URL.createObjectURL(new Blob([text()], { type: 'text/markdown' }));
              Object.assign(document.createElement('a'), { href: url, download: `a2a-${period === 'day' ? 'daily' : 'weekly'}-${localDay(from)}.md` }).click();
              setTimeout(() => URL.revokeObjectURL(url), 10_000);
            }}
          >
            Save as Markdown
          </button>
        </span>
      </div>
      {data === undefined ? (
        <Loading problem={problem} />
      ) : data.people.length === 0 ? (
        <Empty>Nothing was shared in this time.</Empty>
      ) : (
        <ul className="grid gap-3 xl:grid-cols-2">
          {data.people.map((p) => (
            <li key={p.name} aria-label={p.name} className="panel p-5">
              <h3 className="text-title font-semibold text-ink">{p.name}{p.me && ' (you)'}</h3>
              <ul className="mt-2 space-y-1 text-base text-body">
                {p.projects.map((x) => <li key={x.repository ?? ''}>{projectLine(x)}</li>)}
                {p.waiting > 0 && <li className="text-approval">{plural(p.waiting, 'session')} waiting for approval or failed</li>}
              </ul>
              {p.notes.map((n, i) => (
                <div key={i} className="mt-3 border-l-2 border-line-strong pl-3 text-base">
                  <p className="font-medium text-ink">{n.title}{n.repository !== null && <span className="font-normal text-faint"> · {n.repository}</span>}</p>
                  <p className="break-words whitespace-pre-wrap text-muted">{n.body}</p>
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
      <p className="text-meta text-faint">From observed agent events and notes their authors shared. Sessions are not a measure of work done.</p>
    </div>
  );
}

function Usage({ auth, team, now, refreshMs }: TeamSpaceProps) {
  const { data, problem, reload } = useTeamRead<TeamUsage>(auth, team.team_id, 'usage', refreshMs);
  const [failed, setFailed] = useState<string | undefined>();
  if (data === undefined) return <Loading problem={problem} />;
  const shared = data.usage.filter((u) => !u.me || data.i_share);
  const people = [...new Set(data.usage.map((u) => u.name))].map((name) => {
    const mine = data.usage.filter((u) => u.name === name);
    const sum = (key: 'prompts' | 'tool_runs' | 'failures') => mine.reduce((n, u) => n + u[key], 0);
    return { name, me: mine[0]?.me === true, days: new Set(mine.map((u) => u.day)).size, prompts: sum('prompts'), tools: sum('tool_runs'), failures: sum('failures') };
  });
  return (
    <div className="space-y-6">
      <label className="flex max-w-3xl items-start gap-3 text-base text-body">
        <input
          type="checkbox"
          className="mt-1"
          checked={data.i_share}
          disabled={team.sharing === 'nothing'}
          onChange={async (e) => {
            const result = await auth.act(`/teams/${encodeURIComponent(team.team_id)}/preferences`, { share_usage: e.target.checked ? 'yes' : 'no' });
            setFailed(result.ok ? undefined : result.code);
            reload();
          }}
        />
        <span>
          Share my counts with {team.name}
          <span className="block text-meta text-muted">
            {team.sharing === 'nothing' ? 'You share nothing with this workspace; change that under Settings first.' : 'How many prompts, tool runs and failures your agents had per day. Never what they were. Off unless you turn it on, and you can turn it off again.'}
          </span>
        </span>
      </label>
      <Problem code={failed} />
      <p className="text-base text-muted">{data.sharing} of {plural(data.members, 'member')} {data.sharing === 1 ? 'shares' : 'share'} counts. Last {data.days} days.</p>
      {shared.length > 0 && (
        <section aria-label="Prompts per day" className="panel max-w-4xl space-y-4 p-5">
          <h3 className="text-title font-semibold text-ink">Prompts per day, of everyone who shares</h3>
          <DayBars days={lastDays(data.days, now())} rows={byProvider(shared, (u) => u.prompts)} unit="prompt" />
        </section>
      )}
      {people.length > 0 && (
        <section aria-label="Counts by person" className="panel max-w-4xl p-5">
          <table className="w-full text-base">
            <thead className="text-meta text-faint"><tr><th className={TH}>Person</th><th className={TH}>Active days</th><th className={TH}>Prompts</th><th className={TH}>Tool runs</th><th className={TH}>Failures</th></tr></thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.name} className="border-t border-line tabular-nums"><td className={`${TD} text-ink`}>{p.name}{p.me && (data.i_share ? ' (you)' : ' (you; only you see this)')}</td><td className={TD}>{p.days}</td><td className={TD}>{p.prompts}</td><td className={TD}>{p.tools}</td><td className={TD}>{p.failures}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <p className="max-w-3xl text-meta text-faint">Counted from observed events, by UTC day. These numbers do not measure anyone&apos;s work: a hard problem can take one prompt. Tokens and costs are not here; they stay on each person&apos;s computer.</p>
    </div>
  );
}

const HISTORY_TEXT: Readonly<Record<string, string>> = {
  team_created: 'created the workspace', member_left: 'left the workspace', member_removed: 'removed', role_owner: 'made an owner:', role_admin: 'made an admin:', role_member: 'made a member:',
  invitation_created: 'created an invitation', invitation_accepted: 'joined with an invitation', invitation_revoked: 'revoked an invitation', enrollment_code_created: 'created a code to connect a computer',
  reporter_enrolled: 'connected a computer', reporter_revoked: 'disconnected a computer', device_approved: 'approved a computer', post_shared: 'shared a note', post_deleted: 'deleted a note',
  handoff_accepted: 'took over a handoff', handoff_declined: 'declined a handoff', handoff_done: 'marked a handoff as done',
};

function History({ auth, team, now, refreshMs }: TeamSpaceProps) {
  const { data, problem } = useTeamRead<readonly HistoryEntry[]>(auth, team.team_id, 'history', refreshMs, 'history');
  if (data === undefined) return <Loading problem={problem} />;
  return (
    <div className="space-y-3">
      {data.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
        <ol className="panel max-w-4xl divide-y divide-line">
          {data.map((h, i) => (
            <li key={i} className="grid grid-cols-[8.5rem_1fr] gap-x-4 px-5 py-2.5 text-base">
              <time className="text-meta leading-5 text-faint tabular-nums">{formatWhen(h.at, now())}</time>
              <span className="text-muted"><span className="font-medium text-ink">{h.actor ?? 'The server'}</span> {HISTORY_TEXT[h.action] ?? h.action.replaceAll('_', ' ')}{h.person !== null && <> {h.action === 'enrollment_code_created' && 'for '}<span className="text-body">{h.person}</span></>}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="max-w-3xl text-meta text-faint">The latest 200 entries, kept for one year. Owners and admins see this. It leaves out personal choices: what someone shares, their sign-ins, and handoffs between two people.</p>
    </div>
  );
}
