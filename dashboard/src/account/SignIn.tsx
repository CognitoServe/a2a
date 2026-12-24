/** Signing in, creating an account and recovering one (D-068). */

import { useState, type ReactNode } from 'react';

import type { Account, AuthApi, AuthOptions, ProviderName } from '../api/auth.ts';
import { button, Field, FormCard, link, Problem, secondary } from './ui.tsx';

const PROVIDER: Readonly<Record<ProviderName, string>> = { google: 'Google', github: 'GitHub' };

/** Google and GitHub buttons. The server answers with the address to go to; this page then leaves for it. */
export function ProviderButtons({ auth, options, body = {}, verb = 'Continue with', go = (url) => window.location.assign(url) }: { auth: AuthApi; options: AuthOptions; body?: Readonly<Record<string, string>>; verb?: string; go?: (url: string) => void }) {
  const [problem, setProblem] = useState<string | undefined>();
  if (options.providers.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {options.providers.map((provider) => (
        <button
          key={provider}
          type="button"
          className={secondary}
          onClick={async () => {
            const result = await auth.act<{ url: string }>('/auth/oauth/start', { provider, ...body });
            if (result.ok) go(result.data.url);
            else setProblem(result.code);
          }}
        >
          {verb} {PROVIDER[provider]}
        </button>
      ))}
      <Problem code={problem} />
    </div>
  );
}

type Screen = 'sign-in' | 'register' | 'forgot';

export function SignInScreens({ auth, options, onSignedIn, notice, problem, invitation }: { auth: AuthApi; options: AuthOptions; onSignedIn: (account: Account) => void; notice?: ReactNode; problem?: string | undefined; invitation?: string | undefined }) {
  const [screen, setScreen] = useState<Screen>('sign-in');
  return (
    <div className="flex flex-col gap-3">
      {notice}
      <Problem code={problem} />
      {screen === 'sign-in' && <SignInForm auth={auth} options={options} onSignedIn={onSignedIn} go={setScreen} invitation={invitation} />}
      {screen === 'register' && <EmailForm auth={auth} path="/auth/register" title="Create your A2A account" label="Create account" submit="Email me a link" sent="We sent you a link. Open it on this computer to choose your name and password." onBack={() => setScreen('sign-in')} extra={<ProviderButtons auth={auth} options={options} {...(invitation === undefined ? {} : { body: { invitation } })} />} />}
      {screen === 'forgot' && <EmailForm auth={auth} path="/auth/forgot" title="Reset your password" label="Reset password" submit="Email me a link" sent="If an account uses this address, a link is on its way. It works for 30 minutes." onBack={() => setScreen('sign-in')} />}
      <p className="px-1 text-meta text-faint">Using A2A on one computer needs no account: your personal history stays there either way.</p>
    </div>
  );
}

function SignInForm({ auth, options, onSignedIn, go, invitation }: { auth: AuthApi; options: AuthOptions; onSignedIn: (account: Account) => void; go: (screen: Screen) => void; invitation: string | undefined }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  return (
    <FormCard
      label="Sign in"
      title="Sign in to A2A"
      submitLabel="Sign in"
      busyLabel="Signing in…"
      submit={async () => {
        const result = await auth.login(login.trim(), password, remember);
        setPassword('');
        if (!result.ok) return result.code;
        onSignedIn(result.data);
        return undefined;
      }}
      footer={
        <>
          <div className="flex flex-wrap justify-between gap-2 text-base">
            {options.register && <button type="button" className={link} onClick={() => go('register')}>Create an account</button>}
            {options.email && <button type="button" className={link} onClick={() => go('forgot')}>Forgot password</button>}
          </div>
          <ProviderButtons auth={auth} options={options} body={{ ...(remember ? { remember: 'yes' } : {}), ...(invitation === undefined ? {} : { invitation }) }} />
          {options.signup === 'invite' && <p className="text-meta text-faint">Accounts on this server are created from an invitation.</p>}
        </>
      }
    >
      <Field label="Email or login" autoComplete="username" value={login} onChange={setLogin} />
      <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
      <label className="flex items-center gap-2 text-base text-muted">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep me signed in on this computer
      </label>
    </FormCard>
  );
}

function EmailForm({ auth, path, title, label, submit, sent, onBack, extra }: { auth: AuthApi; path: string; title: string; label: string; submit: string; sent: string; onBack: () => void; extra?: ReactNode }) {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const back = <button type="button" className={`${link} self-start text-base`} onClick={onBack}>Back to sign in</button>;
  if (done) {
    return (
      <section aria-label={label} className="flex flex-col gap-3 rounded-lg border border-line bg-canvas p-6">
        <h1 className="font-display text-heading font-semibold tracking-tight text-ink">Check your email</h1>
        <p role="status" className="text-base text-body">{sent}</p>
        <p className="text-meta text-faint">Nothing there? Look in the spam folder, or try again in a few minutes.</p>
        {back}
      </section>
    );
  }
  return (
    <FormCard
      label={label}
      title={title}
      submitLabel={submit}
      busyLabel="Sending…"
      submit={async () => {
        const result = await auth.act(path, { email });
        if (!result.ok) return result.code;
        setDone(true);
        return undefined;
      }}
      footer={<>{extra}{back}</>}
    >
      <Field label="Email" type="email" autoComplete="email" value={email} onChange={setEmail} />
    </FormCard>
  );
}

/** The page of a mailed sign-up link. */
export function CompleteSignup({ auth, token, onDone }: { auth: AuthApi; token: string; onDone: (account: Account) => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  return (
    <FormCard
      label="Finish creating your account"
      title="Finish creating your account"
      submitLabel="Create account"
      busyLabel="Creating…"
      submit={async () => {
        const result = await auth.act<Account>('/auth/register/complete', { token, display_name: name.trim(), password });
        if (!result.ok) return result.code;
        onDone(result.data);
        return undefined;
      }}
    >
      <Field label="Your name" autoComplete="nickname" value={name} onChange={setName} hint="Shown to people in your workspaces." />
      <Field label="Password" type="password" autoComplete="new-password" value={password} onChange={setPassword} hint="At least 12 characters. A few unrelated words work well." />
    </FormCard>
  );
}

/** The page of a mailed reset link. */
export function ResetPassword({ auth, token, onDone }: { auth: AuthApi; token: string; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <section aria-label="Password changed" className="flex flex-col gap-3 rounded-lg border border-line bg-canvas p-6">
        <p role="status" className="text-base text-body">Your password was changed, and every device that was signed in was signed out.</p>
        <button type="button" className={button} onClick={onDone}>Sign in</button>
      </section>
    );
  }
  return (
    <FormCard
      label="Choose a new password"
      title="Choose a new password"
      submitLabel="Change password"
      busyLabel="Changing…"
      submit={async () => {
        const result = await auth.act('/auth/reset', { token, password });
        if (!result.ok) return result.code;
        setDone(true);
        return undefined;
      }}
    >
      <Field label="New password" type="password" autoComplete="new-password" value={password} onChange={setPassword} hint="At least 12 characters." />
    </FormCard>
  );
}
