/**
 * Level 1 grouping and counting (D-049). Pure functions over loaded sessions and devices, so every number on the
 * Overview has one written definition (`COUNTER_DEFINITION`) and no session is counted twice within a group set.
 */

import type { DeviceHealth, Provider, SessionStatus, SessionView } from './api/types.ts';
import { unconfirmedFor } from './format.ts';

/** Ended sessions count as "recent" this long after their last event. */
export const RECENT_MS = 24 * 3_600_000;
/** Process counts older than this are not shown as current (the reporter scans every 60 s). */
export const COUNTS_FRESH_MS = 3 * 60_000;

export interface LiveGroups {
  /** Needs approval or Failed. */
  readonly attention: readonly SessionView[];
  /** Working, with an event in the last 10 minutes. */
  readonly working: readonly SessionView[];
  /** Idle or Your turn. */
  readonly waiting: readonly SessionView[];
  /** Lost contact, or Working without any event for 10 minutes or more. */
  readonly uncertain: readonly SessionView[];
  /** Ended within `RECENT_MS`, newest first. */
  readonly ended: readonly SessionView[];
}

/** Every non-ended session lands in exactly one group; ended ones only if recent. */
export function liveGroups(sessions: readonly SessionView[], now: number): LiveGroups {
  const attention: SessionView[] = [];
  const working: SessionView[] = [];
  const waiting: SessionView[] = [];
  const uncertain: SessionView[] = [];
  const ended: SessionView[] = [];
  for (const s of sessions) {
    if (s.status === 'needs_approval' || s.status === 'failed') attention.push(s);
    else if (s.status === 'working') (unconfirmedFor(s, now) === undefined ? working : uncertain).push(s);
    else if (s.status === 'idle' || s.status === 'your_turn') waiting.push(s);
    else if (s.status === 'lost_contact') uncertain.push(s);
    else if (now - Date.parse(s.last_event_at) <= RECENT_MS) ended.push(s);
  }
  ended.sort((a, b) => (a.last_event_at < b.last_event_at ? 1 : -1));
  return { attention, working, waiting, uncertain, ended };
}

export interface Unmonitored {
  readonly reporterId: string;
  readonly device: string | null;
  readonly provider: Provider;
  /** Agent processes counted beyond the sessions A2A monitors there. */
  readonly count: number;
}

const fresh = (d: DeviceHealth, now: number) => d.processes_at !== null && now - Date.parse(d.processes_at) <= COUNTS_FRESH_MS;

/** Per device and provider: processes counted minus monitored sessions not Ended, when positive and fresh. */
export function unmonitored(devices: readonly DeviceHealth[], now: number): Unmonitored[] {
  const result: Unmonitored[] = [];
  for (const d of devices) {
    if (!fresh(d, now)) continue;
    const extra: [Provider, number][] = [
      ['claude-code', (d.claude_code_processes ?? 0) - d.claude_code_monitored],
      ['codex', (d.codex_processes ?? 0) - d.codex_monitored],
      // The Antigravity app is one process however many conversations it holds, so it counts only while A2A is not connected to it.
      ['antigravity', d.antigravity_hooks === 'installed' || (d.antigravity_monitored ?? 0) > 0 ? 0 : (d.antigravity_processes ?? 0)],
    ];
    for (const [provider, count] of extra) if (count > 0) result.push({ reporterId: d.reporter_id, device: d.device, provider, count });
  }
  return result;
}

export interface OverviewCounts {
  /** Agent processes counted on your devices now; undefined without a fresh count. */
  readonly detected: number | undefined;
  readonly monitored: number;
  readonly working: number;
  readonly waiting: number;
  readonly approval: number;
  readonly troubled: number;
  readonly recentlyEnded: number;
}

export function overviewCounts(sessions: readonly SessionView[], devices: readonly DeviceHealth[] | undefined, now: number): OverviewCounts {
  const counted = (devices ?? []).filter((d) => fresh(d, now));
  return {
    detected: counted.length === 0 ? undefined : counted.reduce((sum, d) => sum + (d.claude_code_processes ?? 0) + (d.codex_processes ?? 0) + (d.antigravity_processes ?? 0), 0),
    monitored: sessions.filter((s) => s.status !== 'ended' && s.status !== 'lost_contact').length,
    working: sessions.filter((s) => s.status === 'working').length,
    waiting: sessions.filter((s) => s.status === 'idle' || s.status === 'your_turn').length,
    approval: sessions.filter((s) => s.status === 'needs_approval').length,
    troubled: sessions.filter((s) => s.status === 'lost_contact' || s.status === 'failed').length,
    recentlyEnded: sessions.filter((s) => s.status === 'ended' && now - Date.parse(s.last_event_at) <= RECENT_MS).length,
  };
}

export const COUNTER_DEFINITION: Readonly<Record<keyof OverviewCounts, { readonly label: string; readonly text: string }>> = {
  detected: { label: 'Detected agents', text: 'Claude Code, Codex and Antigravity processes counted on your devices in the last 3 minutes, monitored or not.' },
  monitored: { label: 'Monitored sessions', text: 'Sessions reporting through A2A hooks that are not Ended and not out of contact.' },
  working: { label: 'Working', text: 'In a turn: an instruction or tool activity was observed and the turn has not ended.' },
  waiting: { label: 'Idle or your turn', text: 'Open with no turn yet (Idle), or finished responding and waiting for you.' },
  approval: { label: 'Needs approval', text: 'Waiting for a permission decision.' },
  troubled: { label: 'Disconnected or failed', text: 'Reporter not heard from for 90 s (Lost contact), or the turn ended with an error.' },
  recentlyEnded: { label: 'Ended today', text: 'Sessions that ended in the last 24 hours.' },
};

export interface Headline {
  /** The state the sentence is about; the page is lit in its colour. */
  readonly tone: SessionStatus;
  readonly text: string;
  readonly detail: string | undefined;
}

const sessionsText = (n: number, one: string, many: string) => (n === 1 ? `1 session ${one}` : `${n} sessions ${many}`);

/**
 * The Overview's one sentence: the most urgent thing first, from the same statuses the counters use. It never says all
 * is well while some session's state is unknown; `detail` names those.
 */
export function headline(sessions: readonly SessionView[], now: number): Headline {
  const count = (...statuses: SessionStatus[]) => sessions.filter((s) => statuses.includes(s.status)).length;
  const approval = count('needs_approval');
  const failed = count('failed');
  const working = count('working');
  const waiting = count('idle', 'your_turn');
  const uncertain = liveGroups(sessions, now).uncertain.length;
  const detail = uncertain === 0 ? undefined : `${sessionsText(uncertain, 'is', 'are')} uncertain: out of contact, or working without an event for 10 minutes or more.`;
  if (approval > 0) return { tone: 'needs_approval', text: `${sessionsText(approval, 'needs', 'need')} your approval${failed === 0 ? '' : `, ${failed} failed`}`, detail };
  if (failed > 0) return { tone: 'failed', text: sessionsText(failed, 'failed', 'failed'), detail };
  if (working > 0) return { tone: 'working', text: `${sessionsText(working, 'is', 'are')} working, none needs approval`, detail };
  if (waiting > 0) return { tone: 'your_turn', text: `${sessionsText(waiting, 'is', 'are')} waiting for you`, detail };
  if (count('lost_contact') > 0) return { tone: 'lost_contact', text: `${sessionsText(count('lost_contact'), 'is', 'are')} out of contact`, detail: 'Their agents may still be running: A2A cannot tell until the reporter is heard again.' };
  return { tone: 'ended', text: 'No agent sessions are open', detail: undefined };
}
