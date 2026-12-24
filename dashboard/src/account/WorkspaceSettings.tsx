/** Settings of the current workspace: people, invitations, what you share, leaving and deleting (D-069). */

import { useCallback, useEffect, useState } from 'react';

import type { Account, AuthApi, Invitation, Member, Project, Role, Sharing, Team, TeamNotices } from '../api/auth.ts';
import { button, danger, Field, link, Panel, Problem, secondary, select, useProof } from './ui.tsx';

export const SHARING_LABEL: Readonly<Record<Sharing, string>> = {
  status_only: 'Status, device and project labels',
  activity: 'The same, and what kind of work (reading, editing, …)',
  nothing: 'Nothing (only you see your sessions)',
};

export function WorkspaceSettings({ auth, account, team, origin, emailAvailable, mayCreate, notices, onNotices, onChanged }: { auth: AuthApi; account: Account; team: Team; origin: string; emailAvailable: boolean; mayCreate: boolean; notices: TeamNotices | undefined; onNotices: () => void; onChanged: (teamId?: string) => Promise<void> }) {
  const manages = team.role !== 'member';
  return (
    <>
      <SharingPanel key={`share-${team.team_id}`} auth={auth} team={team} />
      {notices !== undefined && <NoticePanel auth={auth} team={team} notices={notices} onNotices={onNotices} />}
      {manages && <People key={`people-${team.team_id}`} auth={auth} team={team} account={account} />}
      {manages && <Invitations key={`invite-${team.team_id}`} auth={auth} team={team} origin={origin} emailAvailable={emailAvailable} />}
      <WorkspacePanel key={`ws-${team.team_id}`} auth={auth} account={account} team={team} mayCreate={mayCreate} onChanged={onChanged} />
    </>
  );
}

const NOTICE_LABEL = [
  ['handoff', 'Handoffs for me that I have not answered'],
  ['post', 'New notes and summaries for everyone'],
  ['overlap', 'Someone else is active in a project I am working in'],
] as const;

/** What the number beside Team counts. Nothing is mailed. */
function NoticePanel({ auth, team, notices, onNotices }: { auth: AuthApi; team: Team; notices: TeamNotices; onNotices: () => void }) {
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <Panel title={`What you hear from ${team.name}`} label="Team notices">
      <fieldset className="space-y-1">
        <legend className="text-meta text-faint">Counted beside Team in the menu.</legend>
        {NOTICE_LABEL.map(([id, text]) => (
          <label key={id} className="flex items-center gap-2 text-base text-body">
            <input
              type="checkbox"
              checked={notices.notify.includes(id)}
              onChange={async (e) => {
                const next = NOTICE_LABEL.map(([n]) => n).filter((n) => (n === id ? e.target.checked : notices.notify.includes(n)));
                const result = await auth.act(`/teams/${encodeURIComponent(team.team_id)}/preferences`, { notify: next.join(',') });
                setProblem(result.ok ? undefined : result.code);
                onNotices();
              }}
            />
            {text}
          </label>
        ))}
      </fieldset>
      <Problem code={problem} />
    </Panel>
  );
}

/** What the signed-in person shares with this workspace; applies to past sessions too, from the next read. */
function SharingPanel({ auth, team }: { auth: AuthApi; team: Team }) {
  const [level, setLevel] = useState(team.sharing);
  const [projects, setProjects] = useState<readonly Project[]>([]);
  const [problem, setProblem] = useState<string | undefined>();
  const path = `/teams/${encodeURIComponent(team.team_id)}/projects`;
  useEffect(() => {
    let live = true;
    void auth.read<readonly Project[]>(path, 'projects').then((result) => {
      if (live && result.ok) setProjects(result.data);
    });
    return () => {
      live = false;
    };
  }, [auth, path]);
  return (
    <Panel title={`What you share with ${team.name}`} label="Sharing">
      <label className="flex flex-wrap items-center gap-2 text-base text-muted">
        Share with {team.name}
        <select
          className={select}
          value={level}
          onChange={async (e) => {
            const next = e.target.value as Sharing;
            const result = await auth.setSharing(team.team_id, next);
            // Shown only once the server has applied it.
            if (result.ok) setLevel(next);
            setProblem(result.ok ? undefined : result.code);
          }}
        >
          {(['status_only', 'activity', 'nothing'] as const).map((s) => <option key={s} value={s}>{SHARING_LABEL[s]}</option>)}
        </select>
      </label>
      {projects.length > 0 && level !== 'nothing' && (
        <fieldset className="space-y-1">
          <legend className="text-meta text-faint">Projects you labelled. Untick one to hide its sessions from everyone else, owners included.</legend>
          {projects.map((p) => (
            <label key={p.repository} className="flex items-center gap-2 text-base text-body">
              <input
                type="checkbox"
                checked={p.shared}
                onChange={async (e) => {
                  const shared = e.target.checked;
                  const result = await auth.act(path, { repository: p.repository, shared: shared ? 'yes' : 'no' });
                  if (result.ok) setProjects((all) => all.map((o) => (o.repository === p.repository ? { ...o, shared } : o)));
                  setProblem(result.ok ? undefined : result.code);
                }}
              />
              {p.repository}
            </label>
          ))}
        </fieldset>
      )}
      <p className="text-meta text-faint">Never on this server, unless you write it into a handoff or note yourself: your prompts, replies, conversation history, the names in your personal history, summaries, searches and usage. A name you give a session here in the dashboard is stored here, but only you see it.</p>
      <Problem code={problem} />
    </Panel>
  );
}

function People({ auth, team, account }: { auth: AuthApi; team: Team; account: Account }) {
  const [members, setMembers] = useState<readonly Member[] | undefined>();
  const [confirming, setConfirming] = useState<string | undefined>();
  const { run, prompt, problem, setProblem } = useProof(auth, account.user.has_password !== false);
  const load = useCallback(async () => {
    const result = await auth.members(team.team_id);
    if (result.ok) setMembers(result.data);
    else setProblem(result.code);
  }, [auth, team.team_id, setProblem]);
  useEffect(() => {
    void load();
  }, [load]);
  const owner = team.role === 'owner';
  return (
    <Panel title="People" label="Members">
      <ul className="divide-y divide-line">
        {(members ?? []).map((m) => {
          const self = m.login === account.user.login;
          return (
            <li key={m.login} className="flex flex-wrap items-center gap-2 py-2 text-base">
              <span className="text-ink">{m.display_name}{self && ' (you)'}</span>
              <span className="text-meta text-faint">@{m.login}</span>
              <span className="ml-auto flex items-center gap-2">
                {owner ? (
                  <select aria-label={`Role of ${m.login}`} className={select} value={m.role} onChange={(e) => void run(() => auth.act(`/teams/${encodeURIComponent(team.team_id)}/members/role`, { login: m.login, role: e.target.value }), () => void load())}>
                    {(['owner', 'admin', 'member'] satisfies Role[]).map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                ) : (
                  <span className="text-meta text-faint">{m.role}</span>
                )}
                {!self && (owner || m.role === 'member') && (
                  <button
                    type="button"
                    className={`text-meta underline underline-offset-2 hover:text-failed ${confirming === m.login ? 'text-failed' : 'text-muted'}`}
                    aria-label={`${confirming === m.login ? 'Confirm removing' : 'Remove'} ${m.login}`}
                    onClick={async () => {
                      if (confirming !== m.login) return setConfirming(m.login);
                      setConfirming(undefined);
                      await run(() => auth.removeMember(team.team_id, m.login), () => void load());
                    }}
                  >
                    {confirming === m.login ? 'Remove, and stop their devices?' : 'Remove'}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-meta text-faint">Owners manage everything. Admins invite and remove members. Nobody can see what someone chose not to share.</p>
      {prompt}
      <Problem code={problem} />
    </Panel>
  );
}

function Invitations({ auth, team, origin, emailAvailable }: { auth: AuthApi; team: Team; origin: string; emailAvailable: boolean }) {
  const [open, setOpen] = useState<readonly Invitation[]>([]);
  const [role, setRole] = useState<Role>('member');
  const [uses, setUses] = useState('1');
  const [days, setDays] = useState('7');
  const [email, setEmail] = useState('');
  const [created, setCreated] = useState<string | undefined>();
  const [sentTo, setSentTo] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const path = `/teams/${encodeURIComponent(team.team_id)}/invitations`;
  const load = useCallback(async () => {
    const result = await auth.read<readonly Invitation[]>(path, 'invitations');
    if (result.ok) setOpen(result.data);
  }, [auth, path]);
  useEffect(() => {
    void load();
  }, [load]);
  const invite = async (address?: string) => {
    setCreated(undefined);
    setSentTo(undefined);
    const result = await auth.invite(team.team_id, role, address === undefined ? { uses: role === 'member' ? uses : '1', days } : { email: address, days });
    setProblem(result.ok ? undefined : result.code);
    if (!result.ok) return;
    if (result.data.token !== undefined) setCreated(`${origin}/#invite=${result.data.token}`);
    else {
      setSentTo(address);
      setEmail('');
    }
    void load();
  };
  return (
    <Panel title="Invite people" label="Invitations">
      <div className="flex flex-wrap items-center gap-3 text-base text-muted">
        <label className="flex items-center gap-2">
          As
          <select className={select} value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="member">member</option>
            {team.role === 'owner' && <option value="admin">admin</option>}
            {team.role === 'owner' && <option value="owner">owner</option>}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Valid for
          <select className={select} value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
          </select>
        </label>
        {role === 'member' && (
          <label className="flex items-center gap-2">
            Link works for
            <select className={select} value={uses} onChange={(e) => setUses(e.target.value)}>
              <option value="1">1 person</option>
              <option value="5">5 people</option>
              <option value="25">25 people</option>
            </select>
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <button type="button" className={secondary} onClick={() => void invite()}>Create an invitation link</button>
        {emailAvailable && (
          <form className="flex flex-1 items-end gap-2" aria-label="Invite by email" onSubmit={(e) => { e.preventDefault(); void invite(email); }}>
            <div className="min-w-40 flex-1"><Field label="Or invite by email" type="email" value={email} onChange={setEmail} /></div>
            <button type="submit" className={button}>Send</button>
          </form>
        )}
      </div>
      {created !== undefined && (
        <div role="note" className="rounded-control border border-line-strong bg-canvas px-3 py-2 text-meta text-body">
          Shown once. Send it only to people who should join: anyone with the link can.
          <input aria-label="Invitation link" readOnly className="mt-1 w-full bg-transparent font-mono text-ink" value={created} onFocus={(e) => e.target.select()} />
        </div>
      )}
      {sentTo !== undefined && <p role="status" className="text-base text-turn">Invitation sent to {sentTo}.</p>}
      {open.length > 0 && (
        <ul aria-label="Open invitations" className="divide-y divide-line text-meta text-muted">
          {open.map((i) => (
            <li key={i.invitation_id} className="flex items-center gap-2 py-1.5">
              <span className="text-body">{i.email ?? 'Link'}</span>
              <span>{i.role} · used {i.uses} of {i.max_uses} · until {new Date(i.expires_at).toLocaleDateString()}</span>
              {(team.role === 'owner' || i.role === 'member') && (
                <button
                  type="button"
                  className={`${link} ml-auto`}
                  onClick={async () => {
                    const result = await auth.act(`${path}/revoke`, { invitation_id: i.invitation_id });
                    setProblem(result.ok ? undefined : result.code);
                    void load();
                  }}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Problem code={problem} />
    </Panel>
  );
}

function WorkspacePanel({ auth, account, team, mayCreate, onChanged }: { auth: AuthApi; account: Account; team: Team; mayCreate: boolean; onChanged: (teamId?: string) => Promise<void> }) {
  const [asking, setAsking] = useState<'new' | 'leave' | 'delete' | undefined>();
  const [name, setName] = useState('');
  const [erase, setErase] = useState(false);
  const { run, prompt, problem } = useProof(auth, account.user.has_password !== false);
  const path = `/teams/${encodeURIComponent(team.team_id)}`;
  const ask = (what: typeof asking) => {
    setName('');
    setAsking(asking === what ? undefined : what);
  };
  return (
    <Panel title="Workspace">
      <p className="text-base text-body">{team.name}: you are {team.role === 'member' ? 'a member' : `an ${team.role}`}.</p>
      <div className="flex flex-wrap gap-3">
        {mayCreate && <button type="button" className={secondary} onClick={() => ask('new')}>New workspace</button>}
        <button type="button" className={secondary} onClick={() => ask('leave')}>Leave</button>
        {team.role === 'owner' && <button type="button" className={danger} onClick={() => ask('delete')}>Delete workspace</button>}
      </div>
      {asking === 'new' && (
        <form className="flex items-end gap-2" aria-label="New workspace" onSubmit={(e) => { e.preventDefault(); void run(() => auth.act<{ team_id: string }>('/workspaces', { name: name.trim() }), (made) => void onChanged(made.team_id)); }}>
          <div className="flex-1"><Field label="Name" value={name} onChange={setName} /></div>
          <button type="submit" className={button}>Create</button>
        </form>
      )}
      {asking === 'leave' && (
        <div className="space-y-2 text-base text-body">
          <p>Your computers stop reporting to {team.name}. Personal history on your computers is not affected.</p>
          <label className="flex items-center gap-2 text-muted"><input type="checkbox" checked={erase} onChange={(e) => setErase(e.target.checked)} /> Also delete my activity from this workspace</label>
          <button type="button" className={danger} onClick={() => void run(() => auth.act(`${path}/leave`, { delete_activity: erase ? 'yes' : 'no' }), () => void onChanged())}>Leave {team.name}</button>
        </div>
      )}
      {asking === 'delete' && (
        <form className="space-y-2" aria-label="Delete workspace" onSubmit={(e) => { e.preventDefault(); void run(() => auth.act(`${path}/delete`, { name }), () => void onChanged()); }}>
          <p className="text-base text-body">Everyone loses access, all their computers stop reporting here, and all of its activity is deleted. This cannot be undone.</p>
          <Field label={`Type ${team.name} to confirm`} value={name} onChange={setName} />
          <button type="submit" className={danger} disabled={name !== team.name}>Delete for good</button>
        </form>
      )}
      {prompt}
      <Problem code={problem} />
    </Panel>
  );
}
