import { useState, type ReactNode } from 'react';

import { AUTH_MESSAGE, type AuthApi, type AuthResult } from '../api/auth.ts';
import { Mark } from '../components/Sidebar.tsx';
import { CAUTION } from '../components/ui.tsx';

export { Panel } from '../components/ui.tsx';

export const message = (code: string) => AUTH_MESSAGE[code] ?? 'Something went wrong. Try again.';

export const button = 'btn-primary';
export const secondary = 'btn';
export const danger = 'btn-danger';
export const link = 'link';
export const select = 'select';

export function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-8">
      <div className="mb-6 flex items-center gap-2.5">
        <Mark />
        <span className="font-display text-heading font-semibold tracking-tight text-ink">A2A</span>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}

export function Problem({ code }: { code: string | undefined }) {
  return code === undefined ? null : <p role="alert" className="text-base text-failed">{message(code)}</p>;
}

/** A card with a form: runs `submit`, shows its problem, and stays disabled meanwhile. */
export function FormCard({ label, title, submitLabel, busyLabel, submit, children, footer }: { label: string; title: string; submitLabel: string; busyLabel: string; submit: () => Promise<string | undefined>; children?: ReactNode; footer?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <form
      aria-label={label}
      className="panel flex flex-col gap-4 p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(undefined);
        const failed = await submit();
        setBusy(false);
        setProblem(failed);
      }}
    >
      <h1 className="font-display text-heading font-semibold tracking-tight text-ink">{title}</h1>
      {children}
      <Problem code={problem} />
      <button type="submit" className={button} disabled={busy}>{busy ? busyLabel : submitLabel}</button>
      {footer}
    </form>
  );
}

export function Field({ label, value, onChange, type = 'text', autoComplete, hint }: { label: string; value: string; onChange: (value: string) => void; type?: 'text' | 'password' | 'email'; autoComplete?: string; hint?: string }) {
  return (
    <label className="block text-base text-muted">
      {label}
      <input className="field mt-1.5" type={type} {...(autoComplete === undefined ? {} : { autoComplete })} value={value} onChange={(e) => onChange(e.target.value)} required />
      {hint !== undefined && <span className="mt-1 block text-meta text-faint">{hint}</span>}
    </label>
  );
}

/**
 * Runs actions the server allows only shortly after signing in. When it asks for a new proof, `prompt` shows a password
 * field; the action runs again once the password is confirmed.
 */
export function useProof(auth: AuthApi, hasPassword: boolean): { run: <T>(action: () => Promise<AuthResult<T>>, done: (data: T) => void) => Promise<void>; prompt: ReactNode; problem: string | undefined; setProblem: (code: string | undefined) => void } {
  const [waiting, setWaiting] = useState<(() => Promise<void>) | undefined>();
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  async function run<T>(action: () => Promise<AuthResult<T>>, done: (data: T) => void): Promise<void> {
    setProblem(undefined);
    const result = await action();
    if (result.ok) {
      setWaiting(undefined);
      done(result.data);
    } else if (result.code === 'recent_sign_in_required') setWaiting(() => () => run(action, done));
    else setProblem(result.code);
  }
  const prompt =
    waiting === undefined ? null : hasPassword ? (
      <form
        aria-label="Confirm your password"
        className={`flex flex-wrap items-end gap-2 ${CAUTION}`}
        onSubmit={async (e) => {
          e.preventDefault();
          const confirmed = await auth.act('/auth/confirm', { password });
          setPassword('');
          if (confirmed.ok) await waiting();
          else setProblem(confirmed.code);
        }}
      >
        <div className="min-w-0 flex-1"><Field label="Confirm your password to continue" type="password" autoComplete="current-password" value={password} onChange={setPassword} /></div>
        <button type="submit" className={button}>Confirm</button>
      </form>
    ) : (
      <p role="note" className={CAUTION}>For your safety, sign out and sign in again, then repeat this within ten minutes.</p>
    );
  return { run, prompt, problem, setProblem };
}
