import { useState, type ReactNode } from 'react';

import { AUTH_MESSAGE, type AuthApi, type AuthResult } from '../api/auth.ts';

export const message = (code: string) => AUTH_MESSAGE[code] ?? 'Something went wrong. Try again.';

export const input = 'mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-zinc-400 focus:outline-none';
export const button = 'rounded-md bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-50';
export const secondary = 'rounded-md border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:border-zinc-500 disabled:opacity-50';
export const danger = 'rounded-md border border-red-900/70 px-3 py-1.5 text-sm text-red-300 hover:border-red-500 disabled:opacity-50';
export const link = 'text-zinc-400 underline underline-offset-2 hover:text-zinc-200';
export const select = 'rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-200';

export function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 py-8">
      <div className="w-full max-w-sm">{children}</div>
    </main>
  );
}

export function Problem({ code }: { code: string | undefined }) {
  return code === undefined ? null : <p role="alert" className="text-sm text-red-300">{message(code)}</p>;
}

export function Panel({ title, label, children }: { title: string; label?: string; children: ReactNode }) {
  return (
    <section aria-label={label ?? title} className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
      <h2 className="text-xs font-semibold tracking-[0.12em] text-zinc-400 uppercase">{title}</h2>
      {children}
    </section>
  );
}

/** A card with a form: runs `submit`, shows its problem, and stays disabled meanwhile. */
export function FormCard({ label, title, submitLabel, busyLabel, submit, children, footer }: { label: string; title: string; submitLabel: string; busyLabel: string; submit: () => Promise<string | undefined>; children?: ReactNode; footer?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <form
      aria-label={label}
      className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(undefined);
        const failed = await submit();
        setBusy(false);
        setProblem(failed);
      }}
    >
      <h1 className="text-lg font-semibold text-zinc-100">{title}</h1>
      {children}
      <Problem code={problem} />
      <button type="submit" className={button} disabled={busy}>{busy ? busyLabel : submitLabel}</button>
      {footer}
    </form>
  );
}

export function Field({ label, value, onChange, type = 'text', autoComplete, hint }: { label: string; value: string; onChange: (value: string) => void; type?: 'text' | 'password' | 'email'; autoComplete?: string; hint?: string }) {
  return (
    <label className="block text-sm text-zinc-400">
      {label}
      <input className={input} type={type} {...(autoComplete === undefined ? {} : { autoComplete })} value={value} onChange={(e) => onChange(e.target.value)} required />
      {hint !== undefined && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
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
        className="flex flex-wrap items-end gap-2 rounded-md border border-amber-900/60 bg-amber-950/20 p-3"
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
      <p role="note" className="rounded-md border border-amber-900/60 bg-amber-950/20 p-3 text-sm text-amber-200">For your safety, sign out and sign in again, then repeat this within ten minutes.</p>
    );
  return { run, prompt, problem, setProblem };
}
