/** The people of the current workspace and what their agents are doing, as far as each shares it (D-069). */

import { useEffect, useState } from 'react';

import type { AuthApi, Person } from '../api/auth.ts';
import { PROVIDER_KEY, PROVIDERS } from '../api/types.ts';
import { elapsedSince, PROVIDER_LABEL } from '../format.ts';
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
    <section aria-label="Team" className="space-y-5">
      <Problem code={problem} />
      {people === undefined && problem === undefined && <p className="text-base text-faint">Loading…</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
        {(people ?? []).map((p, i) => (
          <li key={`${p.name}-${i}`} aria-label={p.name} className="panel p-4">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className={`size-2 rounded-full ${p.connected === true ? 'bg-turn' : 'border-[1.5px] border-ended'}`} />
              <span className="text-title font-semibold text-ink">{p.name}{p.me && ' (you)'}</span>
              <span className="ml-auto text-meta text-faint">{p.role}</span>
            </div>
            {!p.shares && !p.me ? (
              <p className="mt-2 text-base text-faint">Does not share with this workspace.</p>
            ) : (
              <div className="mt-2 space-y-1 text-base">
                <p className="text-muted">
                  {p.connected === true ? 'Connected' : p.last_seen_at == null ? 'No computer connected yet' : `Not connected. Last seen ${elapsedSince(p.last_seen_at, time)} ago`}
                  {p.me && !p.shares && '. You share nothing here: only you see this.'}
                </p>
                <p className="text-body">
                  {PROVIDERS.map((provider) => [provider, p[PROVIDER_KEY[provider]] ?? 0] as const)
                    .filter(([, n]) => n > 0)
                    .map(([provider, n]) => `${PROVIDER_LABEL[provider]}: ${plural(n, 'session')}`)
                    .join(' · ') || 'No open agent sessions'}
                </p>
                {((p.working ?? 0) > 0 || (p.needs_attention ?? 0) > 0) && (
                  <p className="flex gap-2 text-meta">
                    {(p.working ?? 0) > 0 && <span className="rounded-full bg-working/10 px-2 py-0.5 font-medium text-working">{p.working} working</span>}
                    {(p.needs_attention ?? 0) > 0 && <span className="rounded-full bg-approval/16 px-2 py-0.5 font-semibold text-approval">{p.needs_attention} need attention</span>}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-meta text-faint">Read-only: nobody can start, stop or instruct a teammate&apos;s agent here. Each person chooses what they share under Settings.</p>
    </section>
  );
}
