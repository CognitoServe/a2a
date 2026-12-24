import type { Failure } from '../data.ts';
import { ERROR_MESSAGE } from '../format.ts';

/** Message block for loading, empty, disconnected and error states. */
export function Notice({ title, detail, tone = 'neutral', children }: { title: string; detail?: string; tone?: 'neutral' | 'problem'; children?: React.ReactNode }) {
  const problem = tone === 'problem';
  return (
    <div
      role={problem ? 'alert' : 'status'}
      className={`px-6 py-12 text-center ${problem ? 'panel-lit' : 'panel'}`}
      style={problem ? ({ '--lit': 'var(--color-failed)' } as React.CSSProperties) : undefined}
    >
      <div className="text-title font-semibold text-ink">{title}</div>
      {detail !== undefined && <div className="mx-auto mt-1.5 max-w-xl text-base text-pretty text-muted">{detail}</div>}
      {children !== undefined && <div className="mt-4">{children}</div>}
    </div>
  );
}

export function FailureNotice({ failure }: { failure: Failure }) {
  if (failure.kind === 'disconnected') {
    const what = failure.reason === 'proxy' ? 'the dashboard proxy' : 'the A2A server';
    return <Notice tone="problem" title={`Cannot reach ${what}`} detail="No status is shown: it is unknown, not idle. Agents are unaffected. Retrying automatically." />;
  }
  const hint = failure.code === 'unauthorized' ? ' Check that the proxy and the server use the same A2A_DEV_TOKEN.' : ' Retrying automatically.';
  return <Notice tone="problem" title={ERROR_MESSAGE[failure.code]} detail={`Error code: ${failure.code}.${hint}`} />;
}
