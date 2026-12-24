/**
 * The live board (D-075): how many sessions work or need the person, for the desktop app's tray icon. Kept from the events
 * the reporter already receives and written to `reporter\live.json` when it changes, so the tray reads one small file and
 * starts nothing. It holds the agent, the project label the person chose and the state; no content, no session reference.
 */

import type { Provider } from './event.js';

export const LIVE_FILE_NAME = 'live.json';
export type LiveState = 'working' | 'needs_approval' | 'your_turn' | 'failed';

const STATE: Readonly<Record<string, LiveState | 'gone'>> = {
  prompt_submit: 'working',
  tool_use_start: 'working',
  tool_use_end: 'working',
  tool_use_failure: 'working',
  permission_request: 'needs_approval',
  agent_stop: 'your_turn',
  agent_turn_failure: 'failed',
  session_end: 'gone',
  agent_exit: 'gone',
};
/** No event for this long while working: it is no longer counted, since A2A cannot tell whether it still works. */
const QUIET_MS = 30 * 60_000;
/** A session that finished longer ago than this is not worth a line in the tray. */
const KEEP_MS = 8 * 60 * 60_000;
const SHOWN = 6;
const PRIORITY: Readonly<Record<LiveState, number>> = { needs_approval: 0, failed: 1, working: 2, your_turn: 3 };

export interface LiveBoard {
  readonly v: 1;
  readonly at: string;
  readonly counts: Readonly<Record<LiveState, number>>;
  readonly sessions: readonly { readonly provider: Provider; readonly project: string | null; readonly state: LiveState; readonly since: string }[];
}

export function createLive(write: (board: LiveBoard) => void, now: () => number = Date.now) {
  const sessions = new Map<string, { provider: Provider; project: string | null; state: LiveState; since: number; last: number }>();
  let written = '';
  let timer: NodeJS.Timeout | undefined;

  const board = (): LiveBoard => {
    const t = now();
    for (const [ref, s] of sessions) if (t - s.last > (s.state === 'working' ? QUIET_MS : KEEP_MS)) sessions.delete(ref);
    const list = [...sessions.values()].sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.since - a.since);
    const counts = { working: 0, needs_approval: 0, your_turn: 0, failed: 0 };
    for (const s of list) counts[s.state] += 1;
    return { v: 1, at: new Date(t).toISOString(), counts, sessions: list.slice(0, SHOWN).map((s) => ({ provider: s.provider, project: s.project, state: s.state, since: new Date(s.since).toISOString() })) };
  };
  const flush = () => {
    timer = undefined;
    const next = board();
    const key = JSON.stringify([next.counts, next.sessions]);
    if (key === written) return;
    written = key;
    write(next);
  };

  return {
    board,
    event(provider: Provider, sessionRef: string, type: string, project: string | undefined) {
      const state = STATE[type];
      if (state === undefined) return;
      const before = sessions.get(sessionRef);
      if (state === 'gone') sessions.delete(sessionRef);
      else {
        const t = now();
        sessions.set(sessionRef, { provider, project: project ?? before?.project ?? null, state, since: before?.state === state ? before.since : t, last: t });
        if (sessions.size > 500) sessions.delete(sessions.keys().next().value as string);
      }
      timer ??= setTimeout(flush, 1_000);
      timer.unref();
    },
    /** Lets quiet sessions leave the board; called each minute and once at the start. */
    tick: flush,
    stop: () => clearTimeout(timer),
  };
}
