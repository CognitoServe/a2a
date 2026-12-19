import type { Failure } from '../data.ts';
import { ERROR_MESSAGE } from '../format.ts';

/** Neutral message block for loading, empty, disconnected and error states. */
export function Notice({ title, detail, tone = 'neutral', children }: { title: string; detail?: string; tone?: 'neutral' | 'problem'; children?: React.ReactNode }) {
  return (
    <div role={tone === 'problem' ? 'alert' : 'status'} className={`rounded-md border px-4 py-6 text-center ${tone === 'problem' ? 'border-red-900/60 bg-red-950/20' : 'border-zinc-800 bg-zinc-900/50'}`}>
      <div className="text-sm font-medium text-zinc-200">{title}</div>
      {detail !== undefined && <div className="mt-1 text-sm text-zinc-500">{detail}</div>}
      {children !== undefined && <div className="mt-3">{children}</div>}
    </div>
  );
}

export function FailureNotice({ failure }: { failure: Failure }) {
  return failure.kind === 'disconnected' ? (
    <Notice tone="problem" title="Cannot reach the A2A server" detail="No status is shown. Agent sessions are unaffected; their status is unknown, not idle." />
  ) : (
    <Notice tone="problem" title={ERROR_MESSAGE[failure.code]} detail={`Error code: ${failure.code}`} />
  );
}
