/** Settings of the signed-in person: computers, email, password, Google and GitHub, sign-ins, deletion (D-068). */

import { useCallback, useEffect, useState } from 'react';

import type { Account, AuthApi, AuthOptions, Device, ProviderName, SignIn, Team } from '../api/auth.ts';
import { button, danger, Field, link, Panel, Problem, secondary, useProof } from './ui.tsx';

const PROVIDER: Readonly<Record<ProviderName, string>> = { google: 'Google', github: 'GitHub' };
const day = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The person's computers, and for owners and admins everyone's in the workspaces they manage. */
export function Computers({ auth, account, team, origin }: { auth: AuthApi; account: Account; team: Team; origin: string }) {
  const [devices, setDevices] = useState<readonly Device[] | undefined>();
  const [code, setCode] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const load = useCallback(async () => {
    const result = await auth.devices();
    if (result.ok) setDevices(result.data);
    else setProblem(result.code);
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);
  const teamName = (id: string) => account.teams.find((t) => t.team_id === id)?.name ?? '';
  return (
    <Panel title="Computers" label="Devices">
      <p className="text-sm text-zinc-300">To add a computer, install A2A on it and choose <b>Join my team</b>. It opens this site and asks you to approve.</p>
      {devices !== undefined && devices.length === 0 && <p className="text-sm text-zinc-500">No computers yet.</p>}
      {devices !== undefined && devices.length > 0 && (
        <ul className="divide-y divide-zinc-800/70 text-sm">
          {devices.map((d) => (
            <li key={d.reporter_id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="text-zinc-100">{d.label ?? `Computer ${d.reporter_id.slice(0, 8)}`}</span>
              <span className="text-xs text-zinc-500">{d.mine ? 'yours' : d.owner} · {teamName(d.team_id)} · added {day(d.enrolled_at)}</span>
              {d.revoked_at === null ? (
                <button
                  type="button"
                  className={`${link} ml-auto text-xs`}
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
                <span className="ml-auto text-xs text-zinc-500">revoked</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <details className="text-xs text-zinc-500">
        <summary className="cursor-pointer">Without the desktop app (needs Node.js and a terminal)</summary>
        <button
          type="button"
          className={`${link} mt-2`}
          onClick={async () => {
            const result = await auth.enrollmentCode(team.team_id);
            if (result.ok) {
              setProblem(undefined);
              setCode(result.data.code);
            } else setProblem(result.code);
          }}
        >
          Enroll a device
        </button>
        {code !== undefined && (
          <div role="note" className="mt-2">
            Single-use code for {team.name}, valid 15 minutes. In the A2A folder on that computer, run this one command. It connects this account, adds A2A&apos;s hooks to
            Claude Code and Codex for your user (other settings are kept), and starts A2A now and at sign-in. Leave out --yes to see what it would change first.
            <input aria-label="Enrollment command" readOnly className="mt-1 w-full bg-transparent font-mono text-zinc-100" value={`node reporter/dist/src/a2a.js setup ${origin} ${code} --label "<device name>" --autostart --yes`} onFocus={(e) => e.target.select()} />
          </div>
        )}
      </details>
      <Problem code={problem} />
    </Panel>
  );
}

export function AccountSettings({ auth, account, options, onChanged, onSignedOut, go = (url) => window.location.assign(url) }: { auth: AuthApi; account: Account; options: AuthOptions; onChanged: () => Promise<void>; onSignedOut: () => void; go?: (url: string) => void }) {
  const hasPassword = account.user.has_password !== false;
  const { run, prompt, problem, setProblem } = useProof(auth, hasPassword);
  const [signIns, setSignIns] = useState<readonly SignIn[]>([]);
  const [linked, setLinked] = useState<readonly ProviderName[]>([]);
  const [open, setOpen] = useState<'email' | 'password' | 'delete' | undefined>();
  const [email, setEmail] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState<string | undefined>();
  const [blockedBy, setBlockedBy] = useState(false);
  const load = useCallback(async () => {
    const result = await auth.read<{ sessions?: readonly SignIn[]; identities?: readonly ProviderName[] }>('/auth/account');
    if (!result.ok) return;
    setSignIns(result.data.sessions ?? []);
    setLinked(result.data.identities ?? []);
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);
  const show = (what: typeof open) => {
    setSaid(undefined);
    setProblem(undefined);
    setOpen(open === what ? undefined : what);
  };
  return (
    <Panel title="Your account">
      <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
        <dt className="text-zinc-500">Name</dt>
        <dd className="text-zinc-200">{account.user.display_name} <span className="text-zinc-500">@{account.user.login}</span></dd>
        <dt className="text-zinc-500">Email</dt>
        <dd className="text-zinc-200">
          {account.user.email ?? <span className="text-amber-200">None: you could not recover this account</span>}{' '}
          {options.email && <button type="button" className={`${link} text-xs`} onClick={() => show('email')}>{account.user.email == null ? 'Add' : 'Change'}</button>}
        </dd>
        <dt className="text-zinc-500">Password</dt>
        <dd className="text-zinc-200">{hasPassword ? 'Set' : 'Not set'} <button type="button" className={`${link} text-xs`} onClick={() => show('password')}>{hasPassword ? 'Change' : 'Set'}</button></dd>
        {options.providers.map((p) => (
          <div key={p} className="contents">
            <dt className="text-zinc-500">{PROVIDER[p]}</dt>
            <dd className="text-zinc-200">
              {linked.includes(p) ? 'Connected' : 'Not connected'}{' '}
              <button
                type="button"
                className={`${link} text-xs`}
                onClick={() =>
                  linked.includes(p)
                    ? void run(() => auth.act('/auth/oauth/unlink', { provider: p }), () => void load())
                    : void run(() => auth.act<{ url: string }>('/auth/oauth/start', { provider: p, link: 'yes' }), (started) => go(started.url))
                }
              >
                {linked.includes(p) ? 'Disconnect' : 'Connect'}
              </button>
            </dd>
          </div>
        ))}
      </dl>
      {open === 'email' && (
        <form className="flex items-end gap-2" aria-label="Email address" onSubmit={(e) => { e.preventDefault(); void run(() => auth.act('/auth/email', { email }), () => { setSaid('We sent a link to the new address. Open it in this browser, while signed in.'); setOpen(undefined); }); }}>
          <div className="flex-1"><Field label="New email address" type="email" autoComplete="email" value={email} onChange={setEmail} /></div>
          <button type="submit" className={button}>Send link</button>
        </form>
      )}
      {open === 'password' && (
        <form className="space-y-2" aria-label="Password" onSubmit={(e) => { e.preventDefault(); void run(() => auth.act('/auth/password', { current_password: current, new_password: next }), () => { setCurrent(''); setNext(''); setOpen(undefined); setSaid('Password changed. Every other browser was signed out.'); void onChanged(); void load(); }); }}>
          {hasPassword && <Field label="Current password" type="password" autoComplete="current-password" value={current} onChange={setCurrent} />}
          <Field label="New password" type="password" autoComplete="new-password" value={next} onChange={setNext} hint="At least 12 characters." />
          <button type="submit" className={button}>Change password</button>
        </form>
      )}
      {signIns.length > 0 && (
        <div>
          <h3 className="text-xs text-zinc-500">Signed in on</h3>
          <ul aria-label="Sign-ins" className="divide-y divide-zinc-800/70 text-sm">
            {signIns.map((s) => (
              <li key={s.session_id} className="flex items-center gap-2 py-1.5">
                <span className="text-zinc-200">{s.client ?? 'Unknown browser'}</span>
                <span className="text-xs text-zinc-500">{s.current ? 'this one' : `last used ${day(s.last_used_at)}`}</span>
                {!s.current && <button type="button" className={`${link} ml-auto text-xs`} onClick={() => void run(() => auth.act('/auth/sessions/revoke', { session_id: s.session_id }), () => void load())}>Sign out</button>}
              </li>
            ))}
          </ul>
          {signIns.length > 1 && <button type="button" className={`${secondary} mt-2`} onClick={() => void run(() => auth.act('/auth/sessions/revoke', { session_id: 'others' }), () => void load())}>Sign out everywhere else</button>}
        </div>
      )}
      <button type="button" className={danger} onClick={() => show('delete')}>Delete account</button>
      {open === 'delete' && (
        <form
          className="space-y-2"
          aria-label="Delete account"
          onSubmit={(e) => {
            e.preventDefault();
            setBlockedBy(false);
            void run(async () => {
              const result = await auth.act('/auth/delete', { confirm: typed });
              if (!result.ok && result.code === 'last_owner') setBlockedBy(true);
              return result;
            }, onSignedOut);
          }}
        >
          <p className="text-sm text-zinc-300">Deletes your account, your activity in every workspace, your computers&apos; access, and workspaces only you are in. This cannot be undone. Personal history on your computers is not here, so it stays; remove it in the A2A app.</p>
          <Field label="Type DELETE to confirm" value={typed} onChange={setTyped} />
          <button type="submit" className={danger} disabled={typed !== 'DELETE'}>Delete my account</button>
          {blockedBy && <p className="text-xs text-zinc-400">You are the only owner of a workspace with other people in it. Choose another owner under People, or delete it.</p>}
        </form>
      )}
      {prompt}
      {said !== undefined && <p role="status" className="text-sm text-emerald-300">{said}</p>}
      <Problem code={problem} />
    </Panel>
  );
}
