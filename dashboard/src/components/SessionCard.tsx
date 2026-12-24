import { useId, type CSSProperties } from 'react';

import type { SessionView } from '../api/types.ts';
import { describeActivity, elapsedSince, formatDateTime, formatWhen, PROVIDER_LABEL, sessionTitle, shortRef, STATUS_TONE, UNCONFIRMED_TEXT, unconfirmedFor } from '../format.ts';
import { ProviderBadge } from './ProviderBadge.tsx';
import { StatusChip } from './Status.tsx';

interface SessionProps {
  readonly session: SessionView;
  readonly now: number;
  readonly selected: boolean;
  readonly onSelect: () => void;
}

/** Shared by the card and the row: a button named by the session's reference and described by its title, state and activity. */
function useSessionButton({ session, selected, onSelect }: SessionProps) {
  const id = useId();
  const ids = { title: `${id}t`, status: `${id}s`, activity: `${id}a` };
  return {
    ids,
    button: { type: 'button', 'aria-pressed': selected, 'aria-label': `Session ${shortRef(session.session_ref)}`, 'aria-describedby': Object.values(ids).join(' '), onClick: onSelect } as const,
  };
}

function Title({ session, id }: { session: SessionView; id: string }) {
  return (
    <span id={id} className="block truncate text-title font-semibold text-ink" title={sessionTitle(session)}>
      {sessionTitle(session)}
      {session.name !== null && <span className="sr-only"> (your name for this session)</span>}
    </span>
  );
}

const DOT = "before:mx-1.5 before:text-faint before:content-['·']";

/** Which agent, whose, where. A person's own sessions do not repeat their name. */
function Context({ session, reference = false }: { session: SessionView; reference?: boolean }) {
  // What tells sessions apart comes first, so a narrow column cuts the rest.
  const parts = [session.name !== null ? session.repository : null, session.branch, session.mine ? null : session.owner, PROVIDER_LABEL[session.provider], session.device].filter((part): part is string => part !== null);
  return (
    <span className="block truncate text-meta text-muted">
      {parts.map((part, i) => (
        <span key={`${i}${part}`} className={i === 0 ? '' : DOT}>
          {part}
        </span>
      ))}
      {reference && <span className={`hidden text-faint @6xl:inline ${DOT}`}>{shortRef(session.session_ref)}</span>}
    </span>
  );
}

function Activity({ session, now, id }: { session: SessionView; now: number; id: string }) {
  const silent = unconfirmedFor(session, now);
  return (
    <span id={id} className="block min-w-0">
      <span className="block text-base text-body" title="Last observed activity">
        {describeActivity(session)}
      </span>
      {silent !== undefined && <span className="block text-meta text-approval">{UNCONFIRMED_TEXT(silent, session.status)}</span>}
    </span>
  );
}

/** A session that is happening now or needs someone: large, with how long it has been in its state. */
export function SessionCard(props: SessionProps) {
  const { session, now, selected } = props;
  const { ids, button } = useSessionButton(props);
  const urgent = session.status === 'needs_approval' || session.status === 'failed';
  return (
    <button
      {...button}
      style={urgent ? ({ '--lit': STATUS_TONE[session.status].lit } as CSSProperties) : undefined}
      className={`flex h-full w-full flex-col p-4 text-left transition-colors ${urgent ? 'panel-lit' : 'panel hover:bg-raised'} ${selected ? 'outline-2 -outline-offset-1 outline-muted' : ''}`}
    >
      <span className="flex w-full items-center justify-between gap-3">
        <span className="-ml-1.5">
          <StatusChip status={session.status} id={ids.status} />
        </span>
        <span className="text-base text-muted tabular-nums" title="Time in the current status">
          for {elapsedSince(session.status_since, now)}
        </span>
      </span>
      <span className="mt-3 block w-full min-w-0">
        <Title session={session} id={ids.title} />
        <Context session={session} />
      </span>
      <span className="mt-3 block w-full">
        <Activity session={session} now={now} id={ids.activity} />
      </span>
      <span className="mt-auto block w-full pt-4">
        <span className="flex flex-wrap gap-x-4 border-t border-line pt-3 text-meta text-faint tabular-nums">
          <span>Last event {elapsedSince(session.last_event_at, now)} ago</span>
          <span title={formatDateTime(session.first_event_at)}>
            {session.start_missing ? 'First event' : 'Started'} {formatWhen(session.first_event_at, now)}
          </span>
          <span>{events(session.event_count)}</span>
          {session.start_missing && <span>Start not observed</span>}
        </span>
      </span>
    </button>
  );
}

const events = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'event' : 'events'}`;

/** Columns once the list is wide enough; below that each row stacks and says in words what a column heading would. */
const COLUMNS = '@4xl:grid-cols-[minmax(0,1.25fr)_8.75rem_minmax(0,1fr)_6rem_7.5rem_3.25rem]';

function SessionRow(props: SessionProps) {
  const { session, now, selected } = props;
  const { ids, button } = useSessionButton(props);
  return (
    <button {...button} className={`grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2 px-4 py-3 text-left -outline-offset-2 transition-colors ${COLUMNS} ${selected ? 'bg-raised' : 'hover:bg-raised/60'}`}>
      <span className="flex min-w-0 items-center gap-3">
        <ProviderBadge provider={session.provider} />
        <span className="min-w-0">
          <Title session={session} id={ids.title} />
          <Context session={session} reference />
        </span>
      </span>
      <span className="flex flex-col items-start gap-0.5">
        <StatusChip status={session.status} id={ids.status} />
        <span className="pl-1.5 text-meta text-faint tabular-nums" title="Time in the current status">
          for {elapsedSince(session.status_since, now)}
        </span>
      </span>
      <span className="col-span-2 @4xl:col-span-1">
        <Activity session={session} now={now} id={ids.activity} />
      </span>
      <span className="col-span-2 flex flex-wrap gap-x-4 text-meta text-faint tabular-nums @4xl:contents">
        <span className="@4xl:text-base @4xl:text-muted">
          <span className="@4xl:sr-only">Last event </span>
          {elapsedSince(session.last_event_at, now)} ago
        </span>
        <span className="@4xl:text-base @4xl:text-muted" title={formatDateTime(session.first_event_at)}>
          <span className={session.start_missing ? '' : '@4xl:sr-only'}>{session.start_missing ? 'First event' : 'Started'} </span>
          {formatWhen(session.first_event_at, now)}
          {session.start_missing && <span className="ml-4 @4xl:ml-0 @4xl:block @4xl:text-meta @4xl:text-faint">Start not observed</span>}
        </span>
        <span className="@4xl:text-right @4xl:text-base @4xl:text-muted">
          {session.event_count.toLocaleString('en-GB')}
          <span className="@4xl:sr-only"> {session.event_count === 1 ? 'event' : 'events'}</span>
        </span>
      </span>
    </button>
  );
}

export interface SessionsProps {
  readonly sessions: readonly SessionView[];
  readonly now: number;
  readonly selected: string | undefined;
  readonly onSelect: (ref: string) => void;
  readonly label?: string;
}

const each = ({ sessions, now, selected, onSelect }: SessionsProps, Item: (props: SessionProps) => React.ReactNode, className?: string) =>
  sessions.map((s) => (
    <li key={s.session_ref} className={className}>
      <Item session={s} now={now} selected={s.session_ref === selected} onSelect={() => onSelect(s.session_ref)} />
    </li>
  ));

export function SessionCards(props: SessionsProps) {
  return (
    <div className="@container">
      <ul aria-label={props.label} className="grid gap-3 @2xl:grid-cols-2 @7xl:grid-cols-3">
        {each(props, SessionCard)}
      </ul>
    </div>
  );
}

export function SessionRows(props: SessionsProps) {
  return (
    <div className="panel @container overflow-hidden">
      <div aria-hidden="true" className={`hidden gap-x-5 border-b border-line px-4 py-2 text-meta text-faint @4xl:grid ${COLUMNS}`}>
        <span>Session</span>
        <span className="pl-1.5">State</span>
        <span>Last observed</span>
        <span>Last event</span>
        <span>Started</span>
        <span className="text-right">Events</span>
      </div>
      <ul aria-label={props.label} className="divide-y divide-line">
        {each(props, SessionRow)}
      </ul>
    </div>
  );
}
