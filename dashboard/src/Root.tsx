import { useCallback, useEffect, useMemo, useState } from 'react';

import type { Account, AuthApi, AuthOptions, AuthState, Team, TeamNotices } from './api/auth.ts';
import type { StatusApi } from './api/types.ts';
import { AccountSettings, Computers } from './account/AccountSettings.tsx';
import { AcceptForm, ConfirmEmail, ConnectComputer, FirstWorkspace } from './account/Join.tsx';
import { CompleteSignup, ResetPassword, SignInScreens } from './account/SignIn.tsx';
import { TeamSpace } from './account/TeamSpace.tsx';
import { Centered, link as linkStyle, message } from './account/ui.tsx';
import { WorkspaceSettings } from './account/WorkspaceSettings.tsx';
import { App, type AppProps } from './App.tsx';
import { Notice } from './components/Notice.tsx';

export interface RootProps extends Omit<AppProps, 'api' | 'account' | 'user' | 'team'> {
  readonly api: StatusApi;
  readonly auth: AuthApi;
  /** The page's fragment (`location.hash`): mailed links, invitations, a computer to connect, or a provider's answer. */
  readonly hash?: string;
  /** Removes the fragment once read, so a token leaves the address bar and history. */
  readonly clearHash?: () => void;
  /** The origin invitation links point to. */
  readonly origin?: string;
}

/** Team mode refreshes less often than development: the server allows 120 requests a minute per sign-in. */
export const TEAM_REFRESH_MS = 5000;

/** What the page was opened for. */
interface Purpose {
  readonly invite?: string;
  readonly connect?: string;
  readonly register?: string;
  readonly reset?: string;
  readonly email?: string;
  /** A provider sign-in that failed, by its fixed code. */
  readonly failed?: string;
}

const TOKEN = /^#(invite|register|reset|email)=([A-Za-z0-9_-]{43})$/;
const CONNECT = /^#connect=([A-Za-z]{4}-?[A-Za-z]{4})$/;
const FAILED = /^#sign-in-failed=([a-z_]{1,40})$/;
/**
 * An invitation or connection waits here while the person signs in, goes to Google and back, or opens the mailed sign-up
 * link, which comes in a new tab. For an hour at most, and only until it is used or declined.
 */
const PENDING = 'a2a-pending';
const PENDING_MS = 60 * 60 * 1000;
const WORKSPACE = 'a2a-workspace';

function readPurpose(hash: string): Purpose {
  const token = TOKEN.exec(hash);
  if (token !== null) return { [token[1] as string]: token[2] };
  const code = CONNECT.exec(hash)?.[1];
  if (code !== undefined) return { connect: code.toUpperCase() };
  let waiting: Purpose = {};
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING) ?? '{}') as Record<string, unknown>;
    if (typeof saved['at'] !== 'number' || Date.now() - saved['at'] > PENDING_MS) localStorage.removeItem(PENDING);
    else waiting = { ...(typeof saved['invite'] === 'string' && TOKEN.test(`#invite=${saved['invite']}`) ? { invite: saved['invite'] } : {}), ...(typeof saved['connect'] === 'string' && CONNECT.test(`#connect=${saved['connect']}`) ? { connect: saved['connect'] } : {}) };
  } catch {
    // Storage is not available: the person opens the link again.
  }
  const failed = FAILED.exec(hash)?.[1];
  return failed === undefined ? waiting : { ...waiting, failed };
}

function remember(purpose: Purpose): void {
  try {
    const { invite, connect } = purpose;
    if (invite === undefined && connect === undefined) localStorage.removeItem(PENDING);
    else localStorage.setItem(PENDING, JSON.stringify({ invite, connect, at: Date.now() }));
  } catch {
    // as above
  }
}

/** What is new in the workspace for the signed-in person, and a way to read it again now. */
function useTeamNotices(auth: AuthApi, teamId: string | undefined, refreshMs: number): [TeamNotices | undefined, () => void] {
  const [state, setState] = useState<{ teamId: string; notices: TeamNotices } | undefined>();
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (teamId === undefined) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await auth.read<TeamNotices>(`/teams/${encodeURIComponent(teamId)}/notices`);
      if (!live) return;
      setState(result.ok ? { teamId, notices: result.data } : undefined);
      if (refreshMs > 0) timer = setTimeout(() => void load(), refreshMs);
    };
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [auth, teamId, refreshMs, turn]);
  return [state?.teamId === teamId ? state?.notices : undefined, useCallback(() => setTurn((n) => n + 1), [])];
}

/**
 * Chooses what to show: the dashboard alone in development mode (no sign-in exists behind the proxy), or, in team
 * mode, signing in and whatever the page was opened for, then the dashboard of one workspace. A session that ends while
 * the dashboard is open (401 from the API) returns to the sign-in form.
 */
export function Root({ api, auth, hash = window.location.hash, clearHash = () => history.replaceState(null, '', window.location.pathname), origin = window.location.origin, ...rest }: RootProps) {
  const [state, setState] = useState<AuthState | undefined>();
  const [options, setOptions] = useState<AuthOptions>({ signup: 'invite', register: false, email: false, providers: [] });
  const [purpose, setPurposeState] = useState(() => readPurpose(hash));
  const setPurpose = useCallback((next: Purpose) => {
    remember(next);
    setPurposeState(next);
  }, []);
  /** An invited person chose to sign in instead of creating an account. */
  const [haveAccount, setHaveAccount] = useState(false);
  const [workspace, setWorkspaceState] = useState<string | undefined>(() => {
    try {
      return localStorage.getItem(WORKSPACE) ?? undefined;
    } catch {
      return undefined;
    }
  });
  const setWorkspace = useCallback((id: string | undefined) => {
    setWorkspaceState(id);
    try {
      if (id === undefined) localStorage.removeItem(WORKSPACE);
      else localStorage.setItem(WORKSPACE, id);
    } catch {
      // The choice lasts until the page is closed.
    }
  }, []);
  useEffect(() => {
    let live = true;
    if (hash !== '') clearHash();
    if (purpose.invite !== undefined || purpose.connect !== undefined) remember(purpose);
    void Promise.all([auth.state(), auth.options()]).then(([current, offered]) => {
      if (!live) return;
      setOptions(offered);
      setState(current);
    });
    return () => {
      live = false;
    };
    // Read once on load.
  }, []);
  const signedIn = useCallback((account: Account) => setState({ mode: 'signed_in', account }), []);
  const signedOut = useCallback(() => {
    setPurpose({});
    setState({ mode: 'signed_out' });
  }, [setPurpose]);
  /** Reads the account again after its workspaces changed, and opens `teamId` if given. */
  const reload = useCallback(
    async (teamId?: string) => {
      const next = await auth.state();
      if (teamId !== undefined) setWorkspace(teamId);
      setState(next);
    },
    [auth, setWorkspace],
  );

  const account = state?.mode === 'signed_in' ? state.account : undefined;
  const team: Team | undefined = account?.teams.find((t) => t.team_id === workspace) ?? account?.teams[0];
  const teamId = team?.team_id;
  const [notices, readNotices] = useTeamNotices(auth, teamId, rest.refreshMs ?? TEAM_REFRESH_MS);

  // In team mode, an API answer of 401 means the login session ended, and lists are those of the chosen workspace.
  const guarded = useMemo<StatusApi>(() => {
    if (state?.mode !== 'signed_in') return api;
    const watch = <T,>(result: Awaited<T>) => {
      if (typeof result === 'object' && result !== null && 'code' in result && result.code === 'unauthorized') setState({ mode: 'signed_out' });
      return result;
    };
    return {
      listSessions: async (q) => watch(await api.listSessions({ ...q, team_id: teamId })),
      getSession: async (r) => watch(await api.getSession(r)),
      listEvents: async (r, c, e) => watch(await api.listEvents(r, c, e)),
      listDevices: async () => watch(await api.listDevices(teamId)),
      setSessionName: async (r, n) => watch(await api.setSessionName(r, n)),
    };
  }, [api, state?.mode, teamId]);

  if (state === undefined) return <Centered><Notice title="Loading…" /></Centered>;
  if (state.mode === 'unreachable') {
    return (
      <Centered>
        <Notice tone="problem" title="Cannot reach the A2A server" detail="Check your internet connection, then reload the page. Your agents are unaffected, and your personal history keeps working in the A2A app on your computer." />
        <button type="button" className={`${linkStyle} mt-3 text-base`} onClick={() => window.location.reload()}>Reload</button>
      </Centered>
    );
  }
  if (state.mode === 'development') return <App api={api} {...rest} />;

  if (purpose.reset !== undefined) return <Centered><ResetPassword auth={auth} token={purpose.reset} onDone={() => { setPurpose({}); setState({ mode: 'signed_out' }); }} /></Centered>;
  if (account === undefined) {
    if (purpose.register !== undefined) {
      // The invitation or connection that led here goes on afterwards.
      return <Centered><CompleteSignup auth={auth} token={purpose.register} onDone={(created) => { setPurpose(readPurpose('')); signedIn(created); }} /></Centered>;
    }
    if (purpose.invite !== undefined && options.signup === 'invite' && !haveAccount) {
      return <Centered><AcceptForm auth={auth} token={purpose.invite} signedIn={undefined} options={options} onDone={(joined) => { setPurpose({}); signedIn(joined); }} onSignIn={() => setHaveAccount(true)} onDismiss={() => setPurpose({})} /></Centered>;
    }
    const why =
      purpose.invite !== undefined ? 'Sign in or create an account to accept the invitation.' : purpose.connect !== undefined ? 'Sign in or create an account to connect your computer.' : purpose.email !== undefined ? 'Sign in to confirm your new email address.' : undefined;
    return <Centered><SignInScreens auth={auth} options={options} onSignedIn={signedIn} problem={purpose.failed} invitation={purpose.invite} notice={why === undefined ? undefined : <p role="status" className="panel px-4 py-3 text-base text-body">{why}</p>} /></Centered>;
  }

  if (purpose.email !== undefined) return <Centered><ConfirmEmail auth={auth} token={purpose.email} onDone={async () => { setPurpose({}); await reload(); }} /></Centered>;
  if (purpose.invite !== undefined) {
    const { invite: _used, ...left } = purpose;
    return <Centered><AcceptForm auth={auth} token={purpose.invite} signedIn={account} options={options} onDone={(joined) => { const added = joined.teams.find((t) => !account.teams.some((o) => o.team_id === t.team_id)); if (added !== undefined) setWorkspace(added.team_id); setPurpose(left); signedIn(joined); }} onSignIn={() => {}} onDismiss={() => setPurpose(left)} /></Centered>;
  }
  const signOut = async () => {
    await auth.logout();
    signedOut();
  };
  if (team === undefined) return <Centered><FirstWorkspace auth={auth} options={options} onChanged={reload} onInvitation={(invite) => setPurpose({ ...purpose, invite })} onSignOut={() => void signOut()} /></Centered>;
  if (purpose.connect !== undefined) return <Centered><ConnectComputer auth={auth} account={account} code={purpose.connect} onSettled={() => remember({})} onDone={() => setPurpose({})} /></Centered>;

  if (purpose.failed !== undefined) {
    // Connecting Google or GitHub in Settings did not work; the person is still signed in.
    return <Centered><Notice tone="problem" title="Not connected" detail={message(purpose.failed)} /><button type="button" className={`${linkStyle} mt-3 text-base`} onClick={() => setPurpose({})}>Continue</button></Centered>;
  }

  const mayCreate = options.signup === 'open' || account.teams.some((t) => t.role === 'owner');
  return (
    <App
      key={team.team_id}
      api={guarded}
      refreshMs={TEAM_REFRESH_MS}
      {...rest}
      teamNews={(notices?.handoffs ?? 0) + (notices?.posts ?? 0) + (notices?.overlaps ?? 0)}
      team={(sessions, onOpen) => <TeamSpace auth={auth} team={team} now={rest.now ?? Date.now} refreshMs={rest.refreshMs ?? TEAM_REFRESH_MS} notices={notices} onNotices={readNotices} sessions={sessions} onOpen={onOpen} />}
      account={
        <div className="space-y-5">
          <WorkspaceSettings auth={auth} account={account} team={team} origin={origin} emailAvailable={options.email} mayCreate={mayCreate} notices={notices} onNotices={readNotices} onChanged={reload} />
          <Computers auth={auth} account={account} team={team} origin={origin} />
          <AccountSettings auth={auth} account={account} options={options} onChanged={reload} onSignedOut={signedOut} />
        </div>
      }
      user={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-base">
          {account.teams.length > 1 ? (
            <select aria-label="Workspace" className="select max-w-56" value={team.team_id} onChange={(e) => setWorkspace(e.target.value)}>
              {account.teams.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
            </select>
          ) : (
            <span className="text-faint">{team.name}</span>
          )}
          <span className="font-medium text-body">{account.user.display_name}</span>
          <button type="button" className="-ml-2 rounded-control px-2.5 py-1.5 text-muted hover:bg-raised hover:text-ink" onClick={() => void signOut()}>Sign out</button>
        </div>
      }
    />
  );
}
