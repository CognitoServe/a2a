/** The people of the current workspace and what their agents are doing, as far as each shares it (D-069). */

import { useEffect, useState } from 'react';

import type { AuthApi, Person } from '../api/auth.ts';
import { elapsedSince } from '../format.ts';
import { Problem } from './ui.tsx';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function TeamView({ auth, teamId, now, refreshMs }: { auth: AuthApi; teamId: string; now: () => number; refreshMs: number }) {
  const [people, setPeople] = useState<readonly Person[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await auth.read<readonly Person[]>(`/teams/${encodeURIComponent(teamId)}/people`, 'people');
      if (!live) return;
      // Old answers are dropped on failure: they could show someone as working who is not.
      setPeople(result.ok ? result.data : undefined);
      setProblem(result.ok ? undefined : result.code);
      if (refreshMs > 0) timer = setTimeout(() => void load(), refreshMs);
    };
    void load();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [auth, teamId, refreshMs]);
  const time = now();
  return (
    <section aria-label="Team" className="max-w-4xl space-y-3">
      <Problem code={problem} />
      {people === undefined && problem === undefined && <p className="text-sm text-zinc-500">Loading…</p>}
      <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {(people ?? []).map((p, i) => (
          <li key={`${p.name}-${i}`} aria-label={p.name} className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className={`size-2.5 rounded-full ${p.connected === true ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
              <span className="font-medium text-zinc-100">{p.name}{p.me && ' (you)'}</span>
              <span className="ml-auto text-xs text-zinc-500">{p.role}</span>
            </div>
            {!p.shares && !p.me ? (
              <p className="mt-2 text-sm text-zinc-500">Does not share with this workspace.</p>
            ) : (
              <div className="mt-2 space-y-1 text-sm">
                <p className="text-zinc-400">
                  {p.connected === true ? 'Connected' : p.last_seen_at == null ? 'No computer connected yet' : `Not connected. Last seen ${elapsedSince(p.last_seen_at, time)} ago`}
                  {p.me && !p.shares && '. You share nothing here: only you see this.'}
                </p>
                <p className="text-zinc-300">
                  {(p.claude_code ?? 0) + (p.codex ?? 0) === 0
                    ? 'No open agent sessions'
                    : [(p.claude_code ?? 0) > 0 ? `Claude Code: ${plural(p.claude_code ?? 0, 'session')}` : '', (p.codex ?? 0) > 0 ? `Codex: ${plural(p.codex ?? 0, 'session')}` : ''].filter(Boolean).join(' · ')}
                </p>
                {((p.working ?? 0) > 0 || (p.needs_attention ?? 0) > 0) && (
                  <p className="flex gap-2 text-xs">
                    {(p.working ?? 0) > 0 && <span className="rounded-full bg-cyan-400/15 px-2 py-0.5 text-cyan-200">{p.working} working</span>}
                    {(p.needs_attention ?? 0) > 0 && <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-amber-200">{p.needs_attention} need attention</span>}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-zinc-500">Read-only: nobody can start, stop or instruct a teammate&apos;s agent here. Each person chooses what they share under Settings.</p>
    </section>
  );
}
