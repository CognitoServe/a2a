import type { SessionStatus } from '../api/types.ts';
import { STATUS_LABEL, STATUS_TONE } from '../format.ts';

export function StatusDot({ status }: { status: SessionStatus }) {
  return <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${STATUS_TONE[status].dot}`} />;
}

export function StatusLabel({ status }: { status: SessionStatus }) {
  return (
    <span className="inline-flex items-center gap-2">
      <StatusDot status={status} />
      <span className={`text-sm font-medium ${STATUS_TONE[status].text}`}>{STATUS_LABEL[status]}</span>
    </span>
  );
}
