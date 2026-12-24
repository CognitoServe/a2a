import type { ReactNode } from 'react';

import type { SessionStatus } from '../api/types.ts';
import { STATUS_LABEL, STATUS_TONE } from '../format.ts';

/** One shape per state, so states differ without colour too. A finished turn gets an arrow, never a tick: it is not a success. */
const GLYPH: Readonly<Record<SessionStatus, ReactNode>> = {
  needs_approval: (
    <>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="M8 4.75v3.75M8 11v.01" stroke="var(--color-canvas)" strokeWidth="1.75" />
    </>
  ),
  failed: (
    <>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="m5.9 5.9 4.2 4.2m0-4.2-4.2 4.2" stroke="var(--color-canvas)" strokeWidth="1.75" />
    </>
  ),
  lost_contact: <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.75" strokeDasharray="2.6 3.16" />,
  your_turn: <path d="M6.25 4 3 7.25l3.25 3.25M3.25 7.25h6.5a3 3 0 0 1 3 3V12" stroke="currentColor" strokeWidth="1.75" />,
  idle: <circle cx="8" cy="8" r="4.75" stroke="currentColor" strokeWidth="1.75" />,
  working: (
    <>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.25" opacity="0.4" />
      <circle cx="8" cy="8" r="3.25" fill="currentColor" />
    </>
  ),
  ended: <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="2" fill="currentColor" opacity="0.8" />,
};

export function StatusGlyph({ status, className = '' }: { status: SessionStatus; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" strokeLinecap="round" strokeLinejoin="round" className={`size-4 shrink-0 ${STATUS_TONE[status].text} ${className}`}>
      {GLYPH[status]}
    </svg>
  );
}

export function StatusChip({ status, id }: { status: SessionStatus; id?: string }) {
  return (
    <span id={id} className={`inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-meta whitespace-nowrap ${STATUS_TONE[status].chip}`}>
      <StatusGlyph status={status} />
      {STATUS_LABEL[status]}
    </span>
  );
}
