import { useCallback, useEffect, useMemo, useState } from 'react';

import { AUTH_MESSAGE, type Account, type AuthApi, type AuthState, type Device, type Member, type Sharing, type Team } from './api/auth.ts';
import type { StatusApi } from './api/types.ts';
import { App, type AppProps } from './App.tsx';
import { Notice } from './components/Notice.tsx';

export interface RootProps extends Omit<AppProps, 'api' | 'account' | 'user'> {
  readonly api: StatusApi;
  readonly auth: AuthApi;
  /** The page's fragment (`location.hash`); an invitation arrives as `#invite=<token>`. */
  readonly hash?: string;
  /** Removes the fragment once read, so the token leaves the address bar and history. */
  readonly clearHash?: () => void;
  /** The origin invitation links point to. */
  readonly origin?: string;
}

/** Team mode refreshes less often than development: the server allows 120 requests a minute per sign-in. */
export const TEAM_REFRESH_MS = 5000;

const INVITE = /^#invite=([A-Za-z0-9_-]{43})$/;
const message = (code: string) => AUTH_MESSAGE[code] ?? 'Something went wrong. Try again.';

const input = 'w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-zinc-400 focus:outline-none';
const button = 'rounded-md bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-50';

/**
 * Chooses what to show: the dashboard alone in development mode (no sign-in exists behind the proxy), or, in team
 * mode, the sign-in or invitation form until a login session exists. A session that ends while the dashboard is
 * open (401 from the API) returns to the sign-in form.
 */
export function Root({ api, auth, hash = window.location.hash, clearHash = () => history.replaceState(null, '', window.location.pathname), origin = window.location.origin, ...rest }: RootProps) {
  const [state, setState] = useState<AuthState | undefined>();
  const [invitation] = useState(() => INVITE.exec(hash)?.[1]);
  useEffect(() => {
    if (invitation !== undefined) clearHash();
    let live = true;
    void auth.state().then((next) => live && setState(next));
    return () => {
      live = false;
    };
    // Read once on load.
  }, []);
  const [accepted, setAccepted] = useState(false);
  const signedIn = useCallback((account: Account) => setState({ mode: 'signed_in', account }), []);

  // In team mode, an API answer of 401 means the login session ended.
  const guarded = useMemo<StatusApi>(() => {
    if (state?.mode !== 'signed_in') return api;
    const watch = <T,>(result: Awaited<T>) => {
      if (typeof result === 'object' && result !== null && 'code' in result && result.code === 'unauthorized') setState({ mode: 'signed_out' });
      return result;
    };
    return {
      listSessions: async (q) => watch(await api.listSessions(q)),
      getSession: async (r) => watch(await api.getSession(r)),
      listEvents: async (r, c, e) => watch(await api.listEvents(r, c, e)),
      listDevices: async () => watch(await api.listDevices()),
      setSessionName: async (r, n) => watch(await api.setSessionName(r, n)),
    };
  }, [api, state?.mode]);

  if (state === undefined) return <Centered><Notice title="Loading…" /></Centered>;
  if (state.mode === 'unreachable') return <Centered><Notice tone="problem" title="Cannot reach the A2A server" detail="Reload the page to try again. Agents are unaffected." /></Centered>;
  if (state.mode === 'development') return <App api={api} {...rest} />;
  if (invitation !== undefined && !accepted && (state.mode === 'signed_out' || state.mode === 'signed_in')) {
    return <Centered><AcceptForm auth={auth} token={invitation} signedIn={state.mode === 'signed_in' ? state.account : undefined} onDone={(account) => { setAccepted(true); signedIn(account); }} /></Centered>;
  }
  if (state.mode === 'signed_out') return <Centered><SignInForm auth={auth} onSignedIn={signedIn} /></Centered>;
  if (state.account.teams.length === 0) {
    return (
      <Centered>
        <Notice title="You are not in a team" detail="Ask a team admin for an invitation link." />
        <button type="button" className="mt-3 text-sm text-zinc-400 underline underline-offset-2" onClick={async () => { await auth.logout(); setState({ mode: 'signed_out' }); }}>Sign out</button>
      </Centered>
    );
  }
  return <App api={guarded} refreshMs={TEAM_REFRESH_MS} {...rest} account={<AccountBar auth={auth} account={state.account} origin={origin} />} user={<UserChip auth={auth} account={state.account} onSignedOut={() => setState({ mode: 'signed_out' })} />} />;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4"><div className="w-full max-w-sm">{children}</div></main>;
}

function Problem({ code }: { code: string | undefined }) {
  return code === undefined ? null : <p role="alert" className="text-sm text-red-300">{message(code)}</p>;
}

function SignInForm({ auth, onSignedIn }: { auth: AuthApi; onSignedIn: (account: Account) => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <form
      aria-label="Sign in"
      className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const result = await auth.login(login.trim(), password);
        setBusy(false);
        setPassword('');
        if (result.ok) onSignedIn(result.data);
        else setProblem(result.code);
      }}
    >
      <h1 className="text-lg font-semibold text-zinc-100">Sign in to A2A</h1>
      <label className="text-sm text-zinc-400">Login<input className={input} autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} required /></label>
      <label className="text-sm text-zinc-400">Password<input className={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
      <Problem code={problem} />
      <button type="submit" className={button} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="text-xs text-zinc-500">Accounts are created from an invitation link sent by a team admin.</p>
    </form>
  );
}

function AcceptForm({ auth, token, signedIn, onDone }: { auth: AuthApi; token: string; signedIn: Account | undefined; onDone: (account: Account) => void }) {
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <form
      aria-label="Accept invitation"
      className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const result = await auth.accept(token, signedIn === undefined ? { login: login.trim().toLowerCase(), display_name: name.trim(), password } : undefined);
        setBusy(false);
        if (result.ok) onDone(result.data);
        else setProblem(result.code);
      }}
    >
      <h1 className="text-lg font-semibold text-zinc-100">Join a team on A2A</h1>
      {signedIn !== undefined ? (
        <p className="text-sm text-zinc-400">Add this team to your account, {signedIn.user.display_name}.</p>
      ) : (
        <>
          <label className="text-sm text-zinc-400">Login<input className={input} autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} required /></label>
          <label className="text-sm text-zinc-400">Display name (shown to your team)<input className={input} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} required /></label>
          <label className="text-sm text-zinc-400">Password (at least 12 characters)<input className={input} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        </>
      )}
      <Problem code={problem} />
      <button type="submit" className={button} disabled={busy}>{busy ? 'Joining…' : 'Join'}</button>
    </form>
  );
}

/** The signed-in person and Sign out, in every view's header. */
function UserChip({ auth, account, onSignedOut }: { auth: AuthApi; account: Account; onSignedOut: () => void }) {
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="text-zinc-300">{account.user.display_name}</span>
      <span className="text-zinc-500">{account.teams.map((t) => t.name).join(', ')}</span>
      <button
        type="button"
        className="text-zinc-400 underline underline-offset-2 hover:text-zinc-200"
        onClick={async () => {
          await auth.logout();
          onSignedOut();
        }}
      >
        Sign out
      </button>
    </div>
  );
}

/** Team controls (invitations, members, sharing, devices), shown in Settings (Dashboard V2). */
function AccountBar({ auth, account, origin }: { auth: AuthApi; account: Account; origin: string }) {
  const adminOf = account.teams.filter((t) => t.role === 'admin');
  const [team, setTeam] = useState(adminOf[0]?.team_id);
  const [link, setLink] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      {team !== undefined && (
        <div className="flex items-center gap-2">
          {adminOf.length > 1 && (
            <select aria-label="Team to invite to" className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-xs text-zinc-200" value={team} onChange={(e) => setTeam(e.target.value)}>
              {adminOf.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
            </select>
          )}
          <button
            type="button"
            className="text-xs text-zinc-400 underline underline-offset-2 hover:text-zinc-200"
            onClick={async () => {
              const result = await auth.invite(team, 'member');
              if (result.ok) {
                setProblem(undefined);
                setLink(`${origin}/#invite=${result.data.token}`);
              } else setProblem(result.code);
            }}
          >
            Invite a member
          </button>
        </div>
      )}
      {team !== undefined && <Members key={team} auth={auth} team={account.teams.find((t) => t.team_id === team) as Team} self={account.user.login} />}
      {link !== undefined && (
        <div role="note" className="max-w-md rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-300">
          Single-use link, valid 24 hours. Shown once; send it to one person:
          <input aria-label="Invitation link" readOnly className="mt-1 w-full bg-transparent font-mono text-zinc-100" value={link} onFocus={(e) => e.target.select()} />
        </div>
      )}
      <Problem code={problem} />
      <SharingChoice auth={auth} account={account} />
      <Devices auth={auth} account={account} origin={origin} />
    </div>
  );
}

/** What the signed-in user shares with each of their teams; applies to past sessions too. */
function SharingChoice({ auth, account }: { auth: AuthApi; account: Account }) {
  const [levels, setLevels] = useState<Readonly<Record<string, Sharing>>>(() => Object.fromEntries(account.teams.map((t) => [t.team_id, t.sharing])));
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <>
      {account.teams.map((t) => (
        <label key={t.team_id} className="flex items-center gap-2 text-xs text-zinc-500">
          Share with {t.name}
          <select
            className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-200"
            value={levels[t.team_id]}
            onChange={async (e) => {
              const next = e.target.value as Sharing;
              const result = await auth.setSharing(t.team_id, next);
              // Shown only once the server has applied it.
              if (result.ok) setLevels((all) => ({ ...all, [t.team_id]: next }));
              setProblem(result.ok ? undefined : result.code);
            }}
          >
            <option value="status_only">Status, name, device and labels</option>
            <option value="nothing">Nothing (only you see your sessions)</option>
          </select>
        </label>
      ))}
      <Problem code={problem} />
    </>
  );
}

/** The members of a team the signed-in user administers, and removing one (asked twice). */
function Members({ auth, team, self }: { auth: AuthApi; team: Team; self: string }) {
  const [members, setMembers] = useState<readonly Member[] | undefined>();
  const [confirming, setConfirming] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const load = async () => {
    const result = await auth.members(team.team_id);
    if (result.ok) setMembers(result.data);
    setProblem(result.ok ? undefined : result.code);
  };
  if (members === undefined) {
    return (
      <>
        <button type="button" className="text-xs text-zinc-400 underline underline-offset-2 hover:text-zinc-200" onClick={() => void load()}>
          Members
        </button>
        <Problem code={problem} />
      </>
    );
  }
  return (
    <section aria-label="Members" className="w-[28rem] rounded border border-zinc-700 bg-zinc-900 p-3 text-xs text-zinc-300">
      <div className="flex items-center">
        <span className="text-zinc-500">Members of {team.name}</span>
        <button type="button" className="ml-auto text-zinc-500 hover:text-zinc-200" onClick={() => setMembers(undefined)}>Close</button>
      </div>
      <Problem code={problem} />
      <ul className="mt-2 flex flex-col gap-1">
        {members.map((m) => (
          <li key={m.login} className="flex items-center gap-2">
            <span className="text-zinc-100">{m.display_name}</span>
            <span className="text-zinc-500">@{m.login} · {m.role}</span>
            {m.login !== self && (
              <button
                type="button"
                className={`ml-auto underline underline-offset-2 hover:text-red-300 ${confirming === m.login ? 'text-red-300' : ''}`}
                aria-label={`${confirming === m.login ? 'Confirm removing' : 'Remove'} ${m.login}`}
                onClick={async () => {
                  if (confirming !== m.login) return setConfirming(m.login);
                  setConfirming(undefined);
                  const result = await auth.removeMember(team.team_id, m.login);
                  if (result.ok) void load();
                  else setProblem(result.code);
                }}
              >
                {confirming === m.login ? 'Remove, and stop their devices?' : 'Remove'}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Enrolling this user's devices and revoking devices (own, or any of a team the user administers). */
function Devices({ auth, account, origin }: { auth: AuthApi; account: Account; origin: string }) {
  const [open, setOpen] = useState(false);
  const [team, setTeam] = useState(account.teams[0]?.team_id);
  const [devices, setDevices] = useState<readonly Device[] | undefined>();
  const [code, setCode] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const load = async () => {
    const result = await auth.devices();
    if (result.ok) setDevices(result.data);
    else setProblem(result.code);
  };
  const teamName = (id: string) => account.teams.find((t) => t.team_id === id)?.name ?? '';
  if (!open) {
    return (
      <button type="button" className="text-xs text-zinc-400 underline underline-offset-2 hover:text-zinc-200" onClick={() => { setOpen(true); void load(); }}>
        Devices
      </button>
    );
  }
  return (
    <section aria-label="Devices" className="w-[28rem] rounded border border-zinc-700 bg-zinc-900 p-3 text-xs text-zinc-300">
      <div className="flex items-center gap-2">
        {account.teams.length > 1 && (
          <select aria-label="Team to enroll for" className="rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-200" value={team} onChange={(e) => setTeam(e.target.value)}>
            {account.teams.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
          </select>
        )}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-zinc-100"
          onClick={async () => {
            if (team === undefined) return;
            const result = await auth.enrollmentCode(team);
            if (result.ok) { setProblem(undefined); setCode(result.data.code); } else setProblem(result.code);
          }}
        >
          Enroll a device
        </button>
        <button type="button" className="ml-auto text-zinc-500 hover:text-zinc-200" onClick={() => setOpen(false)}>Close</button>
      </div>
      {code !== undefined && (
        <div role="note" className="mt-2">
          Single-use code, valid 15 minutes. In the A2A folder on that computer, run this one command. It connects this account, adds A2A&apos;s
          hooks to Claude Code and Codex for your user (other settings are kept), and starts A2A now and at sign-in. Then check Settings &gt;
          Connections. Leave out --yes to see what it would change first.
          <input aria-label="Enrollment command" readOnly className="mt-1 w-full bg-transparent font-mono text-zinc-100" value={`node reporter/dist/src/a2a.js setup ${origin} ${code} --label "<device name>" --autostart --yes`} onFocus={(e) => e.target.select()} />
        </div>
      )}
      <Problem code={problem} />
      {devices !== undefined && devices.length === 0 && <p className="mt-2 text-zinc-500">No devices enrolled.</p>}
      {devices !== undefined && devices.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {devices.map((d) => (
            <li key={d.reporter_id} className="flex items-center gap-2">
              <span className="text-zinc-100">{d.label ?? `Device ${d.reporter_id.slice(0, 8)}`}</span>
              <span className="text-zinc-500">{d.mine ? 'yours' : d.owner} · {teamName(d.team_id)}</span>
              {d.revoked_at === null ? (
                <button
                  type="button"
                  className="ml-auto underline underline-offset-2 hover:text-red-300"
                  aria-label={`Revoke ${d.label ?? d.reporter_id.slice(0, 8)}`}
                  onClick={async () => {
                    const result = await auth.revokeDevice(d.reporter_id);
                    if (result.ok) void load();
                    else setProblem(result.code);
                  }}
                >
                  Revoke
                </button>
              ) : (
                <span className="ml-auto text-zinc-500">revoked</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
