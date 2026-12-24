import { useState } from 'react';

import { personalConversationLink } from '../personal-link.ts';
import { EVENT_TYPES, type EventType, type SessionStatus, type StatusApi } from '../api/types.ts';
import { useSessionDetail, type Failure } from '../data.ts';
import { describeActivity, describeEvent, elapsedSince, EVENT_LABEL, formatClock, formatDate, formatDateTime, contactMarkers, type ContactMarker, formatDuration, NOTE_LABEL, PROVIDER_LABEL, receiptDelay, SILENCE_MS, zoneLabel, STATUS_DESCRIPTION, STATUS_LABEL, STATUS_TONE, UNCONFIRMED_TEXT, unconfirmedFor } from '../format.ts';
import { FailureNotice, Notice } from './Notice.tsx';
import { StatusDot, StatusLabel } from './StatusDot.tsx';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-zinc-200">{children}</dd>
    </div>
  );
}

/** `listFailure`: the session list's latest refresh failed; the panel then shows it too instead of older data. */
export function SessionDetails({
  api,
  sessionRef,
  now,
  refreshMs,
  listFailure,
  onClose,
}: {
  api: StatusApi;
  sessionRef: string;
  now: number;
  refreshMs: number;
  listFailure: Failure | undefined;
  onClose: () => void;
}) {
  const [eventType, setEventType] = useState<EventType | undefined>();
  const filtered = eventType !== undefined;
  const detail = useSessionDetail(api, sessionRef, refreshMs, eventType);
  const value: typeof detail.value = listFailure === undefined ? detail.value : { state: 'failed', failure: listFailure };
  const loadMore = detail.loadMore;
  return (
    <aside aria-label="Session details" className="absolute inset-0 z-20 flex flex-col border-l border-zinc-800 bg-zinc-950 lg:static lg:w-[26rem] lg:shrink-0">
      <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3">
        <h2 className="text-sm font-semibold text-zinc-100">Session details</h2>
        <button type="button" onClick={onClose} className="rounded px-2 py-0.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200" aria-label="Close details">
          Close
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {value.state === 'loading' && <Notice title="Loading session…" />}
        {value.state === 'failed' && <FailureNotice failure={value.failure} />}
        {value.state === 'ready' && (
          <>
            {value.value.session.mine && <NameEditor key={value.value.session.name ?? ''} api={api} sessionRef={sessionRef} name={value.value.session.name} />}
            {value.value.session.mine && (
              <a
                href={personalConversationLink(sessionRef)}
                target="_blank"
                rel="noopener noreferrer"
                className="mb-3 inline-flex items-center gap-1.5 rounded-md border border-cyan-400/30 px-2.5 py-1 text-xs text-cyan-200 hover:border-cyan-300/70"
                title="Opens on the computer where this session ran, if personal history records there. Its content never comes to this server."
              >
                Open conversation (personal history)
              </a>
            )}
            <StatusLabel status={value.value.session.status} />
            <p className="mt-1 text-sm text-zinc-200">{describeActivity(value.value.session)}</p>
            <p className="mt-1 text-sm text-zinc-500">{STATUS_DESCRIPTION[value.value.session.status]}</p>
            {(() => {
              const silent = unconfirmedFor(value.value.session, now);
              return silent === undefined ? null : <p role="note" className="mt-1 text-sm text-amber-200/80">{UNCONFIRMED_TEXT(silent, value.value.session.status)}.</p>;
            })()}
            <dl className="mt-4 divide-y divide-zinc-800/70 border-y border-zinc-800/70">
              <Field label="Session reference">
                <span className="font-mono text-xs break-all text-zinc-300">{value.value.session.session_ref}</span>
              </Field>
              <Field label="Provider">{PROVIDER_LABEL[value.value.session.provider]}</Field>
              {value.value.session.owner !== null && <Field label="Owner">{value.value.session.owner}</Field>}
              {value.value.session.device !== null && <Field label="Device">{value.value.session.device}</Field>}
              {value.value.session.repository !== null && <Field label="Repository">{value.value.session.repository}</Field>}
              {value.value.session.branch !== null && (
                <Field label="Branch">
                  <span className="font-mono text-xs break-all">{value.value.session.branch}</span>
                </Field>
              )}
              <Field label="In status since">
                <span className="tabular-nums">
                  {formatDateTime(value.value.session.status_since)} <span className="text-zinc-500">({elapsedSince(value.value.session.status_since, now)})</span>
                </span>
              </Field>
              <Field label="Last event">
                <span className="tabular-nums">
                  {formatDateTime(value.value.session.last_event_at)} <span className="text-zinc-500">({elapsedSince(value.value.session.last_event_at, now)} ago)</span>
                </span>
              </Field>
              <Field label="Last contact">
                <span className="tabular-nums">
                  {formatDateTime(value.value.session.last_seen_at)} <span className="text-zinc-500">({elapsedSince(value.value.session.last_seen_at, now)} ago)</span>
                </span>
                <span className="block text-xs text-zinc-500">Latest event or reporter heartbeat received by the server.</span>
              </Field>
              <Field label="Events">{value.value.session.event_count}</Field>
              <Field label={value.value.session.start_missing ? 'First event' : 'Started'}>
                <span className="tabular-nums">{formatDateTime(value.value.session.first_event_at)}</span>
                {value.value.session.start_missing && <span className="block text-xs text-zinc-500">The start is not in the history.</span>}
              </Field>
            </dl>
            <div className="mt-6 flex items-center justify-between gap-3">
              <h3 className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Event timeline</h3>
              <label className="flex items-center gap-2 text-xs text-zinc-500">
                Show
                <select
                  value={eventType ?? ''}
                  onChange={(e) => setEventType(e.target.value === '' ? undefined : (e.target.value as EventType))}
                  className="rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-xs text-zinc-200"
                >
                  <option value="">All events</option>
                  {EVENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {EVENT_LABEL[t]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {filtered && (
              <p className="mt-1 text-xs text-zinc-500" data-testid="timeline-filtered">
                Only “{EVENT_LABEL[eventType]}” events. Statuses are those of the full history; gaps and contact changes are hidden.
              </p>
            )}
            <ol aria-label="Event timeline" className="mt-2">
              {value.value.events.map((event, i) => {
                const markers = filtered ? [] : contactMarkers(value.value.contactGaps).filter(
                  (m) => m.at <= event.observed_at && (i === 0 || m.at > (value.value.events[i - 1]?.observed_at ?? '')),
                );
                const previous: SessionStatus | undefined = value.value.events[i - 1]?.status_after;
                const changed = filtered || previous !== event.status_after;
                const before = value.value.events[i - 1];
                const newDay = before === undefined || formatDate(before.observed_at) !== formatDate(event.observed_at);
                const late = receiptDelay(event);
                const silence = before === undefined || filtered ? 0 : Date.parse(event.observed_at) - Date.parse(before.observed_at);
                return (
                  <li key={event.event_id} className="grid grid-cols-[4.5rem_1fr_auto] items-baseline gap-x-3 border-b border-zinc-900 py-1.5 text-sm">
                    {markers.map((m) => (
                      <ContactLine key={`${m.at}${m.text}`} marker={m} />
                    ))}
                    {silence >= SILENCE_MS && (
                      <div className="col-span-3 pb-1 text-xs text-zinc-500 italic" data-testid="timeline-silence">
                        No events observed for {formatDuration(silence)}
                      </div>
                    )}
                    {newDay && (
                      <div className="col-span-3 pt-1 pb-1 text-xs font-medium text-zinc-400" data-testid="timeline-date">
                        {formatDate(event.observed_at)} ({zoneLabel(event.observed_at)})
                      </div>
                    )}
                    <time dateTime={event.observed_at} title={`Observed ${event.observed_at}, received ${event.received_at} (UTC)`} className="font-mono text-xs text-zinc-500 tabular-nums">
                      {formatClock(event.observed_at)}
                    </time>
                    <span className="text-zinc-300">
                      {describeEvent(event)}
                      {late !== undefined && <span className="ml-2 text-xs text-zinc-500">received {formatDuration(late)} later</span>}
                      {event.note !== null && (
                        <span className="block text-xs text-amber-300/80" data-testid="timeline-note">
                          {NOTE_LABEL[event.note]}
                        </span>
                      )}
                    </span>
                    {changed ? (
                      <span className={`inline-flex items-center gap-1.5 text-xs ${STATUS_TONE[event.status_after].text}`}>
                        <StatusDot status={event.status_after} />
                        {STATUS_LABEL[event.status_after]}
                      </span>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ol>
            {!value.value.hasMore &&
              !filtered &&
              contactMarkers(value.value.contactGaps)
                .filter((m) => m.at > (value.value.events.at(-1)?.observed_at ?? ''))
                .map((m) => (
                  <div key={`${m.at}${m.text}`} className="grid grid-cols-[4.5rem_1fr] gap-x-3 py-1.5">
                    <ContactLine marker={m} />
                  </div>
                ))}
            {value.value.hasMore && (
              <button type="button" onClick={loadMore} className="mt-3 w-full rounded-md border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500">
                Load more events
              </button>
            )}
            <p className="mt-3 text-xs text-zinc-600">
              {filtered
                ? `Showing ${value.value.events.length}${value.value.hasMore ? '+' : ''} matching events of ${value.value.session.event_count}`
                : `Showing ${value.value.events.length} of ${value.value.session.event_count} events`}
            </p>
          </>
        )}
      </div>
    </aside>
  );
}

/** A contact gap marker: server time, shown in the local zone like the events. */
function ContactLine({ marker }: { readonly marker: ContactMarker }) {
  return (
    <div className="col-span-3 grid grid-cols-[4.5rem_1fr] gap-x-3 pb-1 text-xs text-violet-300" data-testid="timeline-contact">
      <time dateTime={marker.at} title={`${marker.at} (UTC, server clock)`} className="font-mono tabular-nums">
        {formatClock(marker.at)}
      </time>
      <span>{marker.text}</span>
    </div>
  );
}

/** The owner's own name for the session (D-047): at most 60 characters, saved on the server; empty removes it. */
function NameEditor({ api, sessionRef, name }: { api: StatusApi; sessionRef: string; name: string | null }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name ?? '');
  const [saved, setSaved] = useState(name);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  if (!editing) {
    return (
      <div className="mb-3 flex items-center gap-2">
        <span className={`truncate text-base font-semibold ${saved === null ? 'text-zinc-500' : 'text-zinc-50'}`}>{saved ?? 'Unnamed session'}</span>
        <button type="button" onClick={() => setEditing(true)} className="rounded px-1.5 py-0.5 text-xs text-cyan-200 hover:bg-zinc-800">
          {saved === null ? 'Name it' : 'Rename'}
        </button>
      </div>
    );
  }
  const save = async () => {
    setBusy(true);
    const result = await api.setSessionName(sessionRef, text);
    setBusy(false);
    if (result.ok) {
      setSaved(result.data.name);
      setEditing(false);
      setError(undefined);
    } else {
      setError(result.kind === 'disconnected' ? 'Not saved: the server is not reachable.' : result.code === 'malformed_request' ? 'Not saved: use up to 60 characters, without control characters.' : 'Not saved.');
    }
  };
  return (
    <form
      className="mb-3 space-y-1"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="block text-xs text-zinc-500" htmlFor="session-name">
        Your name for this session (only you see it)
      </label>
      <div className="flex gap-2">
        <input
          id="session-name"
          value={text}
          maxLength={60}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-100"
        />
        <button type="submit" disabled={busy} className="rounded-md bg-cyan-400/15 px-2.5 py-1 text-sm text-cyan-100 ring-1 ring-cyan-300/30 ring-inset hover:bg-cyan-400/25">
          Save
        </button>
        <button type="button" onClick={() => setEditing(false)} className="rounded-md px-2 py-1 text-sm text-zinc-400 hover:bg-zinc-800">
          Cancel
        </button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
    </form>
  );
}
