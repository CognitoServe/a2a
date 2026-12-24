/** Joining a workspace, creating the first one, and connecting a computer (D-069, D-070). */

import { useEffect, useState } from 'react';

import type { Account, AuthApi, AuthOptions, InvitationInfo } from '../api/auth.ts';
import { ProviderButtons } from './SignIn.tsx';
import { button, Field, FormCard, link, Problem, secondary, select } from './ui.tsx';

const ROLE: Readonly<Record<string, string>> = { owner: 'an owner', admin: 'an admin', member: 'a member' };

/** Accepts an invitation, for the signed-in account or (invitation-only servers) with a new one. */
export function AcceptForm({ auth, token, signedIn, options, onDone, onSignIn, onDismiss }: { auth: AuthApi; token: string; signedIn: Account | undefined; options: AuthOptions; onDone: (account: Account) => void; onSignIn: () => void; onDismiss: () => void }) {
  const [info, setInfo] = useState<InvitationInfo | undefined>();
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    let live = true;
    void auth.act<InvitationInfo>('/invitations/inspect', { token }).then((result) => {
      if (live && result.ok) setInfo(result.data);
    });
    return () => {
      live = false;
    };
  }, [auth, token]);
  return (
    <FormCard
      label="Accept invitation"
      title={info === undefined ? 'Join a workspace on A2A' : `Join “${info.team_name}” on A2A`}
      submitLabel="Join"
      busyLabel="Joining…"
      submit={async () => {
        const result = await auth.accept(token, signedIn === undefined ? { login: login.trim().toLowerCase(), display_name: name.trim(), password } : undefined);
        if (!result.ok) return result.code;
        onDone(result.data);
        return undefined;
      }}
      footer={
        signedIn === undefined ? (
          <>
            <ProviderButtons auth={auth} options={options} body={{ invitation: token }} />
            <button type="button" className={`${link} self-start text-sm`} onClick={onSignIn}>I already have an account</button>
          </>
        ) : (
          <button type="button" className={`${link} self-start text-sm`} onClick={onDismiss}>Not now</button>
        )
      }
    >
      {info !== undefined && <p className="text-sm text-zinc-300">You join as {ROLE[info.role]}{info.email === null ? '' : `, with ${info.email}`}.</p>}
      <p className="text-xs text-zinc-500">Members see each other&apos;s agent status, not prompts, replies or files. You choose what you share, and nothing recorded before you connect a computer is sent.</p>
      {signedIn !== undefined ? (
        <p className="text-sm text-zinc-400">Add this workspace to your account, {signedIn.user.display_name}.</p>
      ) : (
        <>
          <Field label="Login" autoComplete="username" value={login} onChange={setLogin} />
          <Field label="Display name (shown to your team)" autoComplete="nickname" value={name} onChange={setName} />
          <Field label="Password (at least 12 characters)" type="password" autoComplete="new-password" value={password} onChange={setPassword} />
        </>
      )}
    </FormCard>
  );
}

const INVITE_LINK = /#invite=([A-Za-z0-9_-]{43})$/;

/** For an account without a workspace: create one, or paste an invitation. */
export function FirstWorkspace({ auth, options, onChanged, onInvitation, onSignOut }: { auth: AuthApi; options: AuthOptions; onChanged: (teamId?: string) => Promise<void>; onInvitation: (token: string) => void; onSignOut: () => void }) {
  const [name, setName] = useState('');
  const [pasted, setPasted] = useState('');
  return (
    <div className="flex flex-col gap-4">
      {options.signup === 'open' && (
        <FormCard
          label="Create a workspace"
          title="Create your workspace"
          submitLabel="Create workspace"
          busyLabel="Creating…"
          submit={async () => {
            const result = await auth.act<{ team_id: string }>('/workspaces', { name: name.trim() });
            if (!result.ok) return result.code;
            await onChanged(result.data.team_id);
            return undefined;
          }}
        >
          <p className="text-sm text-zinc-400">A workspace is where you and your teammates see each other&apos;s agents. You can invite people afterwards.</p>
          <Field label="Workspace name" value={name} onChange={setName} />
        </FormCard>
      )}
      <FormCard
        label="Join with an invitation"
        title={options.signup === 'open' ? 'Or join one' : 'You are not in a workspace'}
        submitLabel="Continue"
        busyLabel="Checking…"
        submit={async () => {
          const token = INVITE_LINK.exec(pasted.trim())?.[1];
          if (token === undefined) return 'invalid_invitation';
          onInvitation(token);
          return undefined;
        }}
        footer={<button type="button" className={`${link} self-start text-sm`} onClick={onSignOut}>Sign out</button>}
      >
        <Field label="Invitation link" value={pasted} onChange={setPasted} hint="Ask a workspace owner or admin for one." />
      </FormCard>
    </div>
  );
}

/** Approves a computer that shows a code in the A2A app. */
export function ConnectComputer({ auth, account, code, onSettled, onDone }: { auth: AuthApi; account: Account; code: string; /** The code was used, refused or is no longer valid: there is nothing to come back to. */ onSettled: () => void; onDone: () => void }) {
  const [found, setFound] = useState<{ user_code: string; label: string | null } | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [team, setTeam] = useState(account.teams[0]?.team_id ?? '');
  const [decided, setDecided] = useState<'approve' | 'deny' | undefined>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void auth.act<{ user_code: string; label: string | null }>('/device/request', { user_code: code }).then((result) => {
      if (!live) return;
      if (result.ok) setFound(result.data);
      else {
        setProblem(result.code);
        if (result.code === 'device_request_expired') onSettled();
      }
    });
    return () => {
      live = false;
    };
    // `onSettled` only clears what was remembered.
  }, [auth, code]);
  const decide = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    const result = await auth.act('/device/decide', { user_code: code, decision, ...(decision === 'approve' ? { team_id: team } : {}) });
    setBusy(false);
    if (result.ok) {
      setDecided(decision);
      onSettled();
    } else setProblem(result.code);
  };
  return (
    <section aria-label="Connect a computer" className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-6">
      <h1 className="text-lg font-semibold text-zinc-100">Connect this computer</h1>
      {decided !== undefined ? (
        <p role="status" className="text-sm text-zinc-200">{decided === 'approve' ? 'Approved. Go back to the A2A app: it continues by itself.' : 'Refused. That computer was not connected.'}</p>
      ) : (
        found !== undefined && (
          <>
            <p className="text-sm text-zinc-300">Check that the A2A app on your computer shows exactly this code:</p>
            <p aria-label="Code" className="rounded-md border border-cyan-300/30 bg-cyan-400/5 py-3 text-center font-mono text-2xl tracking-[0.2em] text-cyan-100">{found.user_code}</p>
            <dl className="grid grid-cols-[6rem_1fr] gap-y-1 text-sm">
              <dt className="text-zinc-500">Computer</dt>
              <dd className="text-zinc-200">{found.label ?? 'No name given'}</dd>
              <dt className="text-zinc-500">Account</dt>
              <dd className="text-zinc-200">{account.user.display_name}</dd>
            </dl>
            <label className="flex items-center justify-between gap-2 text-sm text-zinc-400">
              Workspace
              <select className={select} value={team} onChange={(e) => setTeam(e.target.value)}>
                {account.teams.map((t) => <option key={t.team_id} value={t.team_id}>{t.name}</option>)}
              </select>
            </label>
            <p className="rounded-md border border-amber-900/60 bg-amber-950/20 p-3 text-xs text-amber-200">Approve only if you started this yourself just now. If someone sent you this link or code, refuse: their computer would report in your name.</p>
            <div className="flex gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => void decide('approve')}>Approve</button>
              <button type="button" className={secondary} disabled={busy} onClick={() => void decide('deny')}>Refuse</button>
            </div>
          </>
        )
      )}
      <Problem code={problem} />
      {(decided !== undefined || problem !== undefined) && <button type="button" className={`${link} self-start text-sm`} onClick={onDone}>Open the dashboard</button>}
    </section>
  );
}

/** The page of a mailed confirmation link, for the signed-in account that asked for it. */
export function ConfirmEmail({ auth, token, onDone }: { auth: AuthApi; token: string; onDone: () => Promise<void> }) {
  return (
    <FormCard
      label="Confirm email address"
      title="Confirm your email address"
      submitLabel="Confirm"
      busyLabel="Confirming…"
      submit={async () => {
        const result = await auth.act('/auth/email/confirm', { token });
        if (!result.ok) return result.code;
        await onDone();
        return undefined;
      }}
    >
      <p className="text-sm text-zinc-400">From now on you can sign in and recover your account with this address.</p>
    </FormCard>
  );
}
