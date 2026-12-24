/** Invented sessions, people and devices for the design preview. Nothing here comes from a real computer. */

import type { Activity, DeviceHealth, EventType, Provider, SessionStatus, SessionView, TimelineEvent } from '../src/api/types.ts';
import type { FixtureData } from '../src/fixtures/fixture-api.ts';

const NOW = Date.now();
const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const MIN = 60;
const HOUR = 3600;

interface Sketch {
  readonly name?: string;
  readonly repository?: string;
  readonly branch?: string;
  readonly provider?: Provider;
  readonly status: SessionStatus;
  readonly since: number;
  readonly last: number;
  readonly started: number;
  readonly type: EventType;
  readonly activity?: Activity;
  readonly events: number;
  readonly device?: string;
  readonly owner?: string;
  readonly startMissing?: boolean;
}

const SKETCHES: readonly Sketch[] = [
  { name: 'Checkout: retry failed payments', repository: 'billing-service', branch: 'fix/payment-retries', status: 'needs_approval', since: 3 * MIN + 12, last: 3 * MIN + 12, started: 48 * MIN, type: 'permission_request', activity: 'command', events: 146 },
  { name: 'Upgrade the image pipeline', repository: 'harbour-web', branch: 'chore/images', provider: 'codex', status: 'failed', since: 11 * MIN, last: 11 * MIN, started: 74 * MIN, type: 'agent_turn_failure', events: 88, device: 'Travel laptop' },
  { name: 'Search results page', repository: 'harbour-web', branch: 'feat/search', status: 'working', since: 6 * MIN + 40, last: 4, started: 32 * MIN, type: 'tool_use_start', activity: 'edit', events: 203 },
  { repository: 'infra', branch: 'main', provider: 'codex', status: 'working', since: 95, last: 21, started: 95, type: 'tool_use_end', activity: 'search', events: 17 },
  { name: 'Map tiles offline cache', repository: 'mobile-app', branch: 'feat/offline-maps', provider: 'antigravity', status: 'working', since: 4 * MIN, last: 12, started: 51 * MIN, type: 'tool_use_end', activity: 'edit', events: 64 },
  { name: 'Write onboarding emails', repository: 'harbour-web', status: 'working', since: 26 * MIN, last: 17 * MIN, started: 3 * HOUR, type: 'tool_use_start', activity: 'command', events: 512, device: 'Travel laptop' },
  { name: 'Invoice PDF layout', repository: 'billing-service', branch: 'feat/invoice-pdf', status: 'your_turn', since: 2 * MIN, last: 2 * MIN, started: 5 * HOUR, type: 'agent_stop', events: 391 },
  { repository: 'design-tokens', branch: 'main', status: 'your_turn', since: 42 * MIN, last: 42 * MIN, started: 2 * HOUR, type: 'agent_stop', activity: 'read', events: 64, startMissing: true },
  { status: 'idle', since: 55, last: 55, started: 55, type: 'session_start', events: 1 },
  { repository: 'mobile-app', branch: 'release/4.2', status: 'lost_contact', since: 14 * MIN, last: 15 * MIN, started: 4 * HOUR, type: 'tool_use_end', activity: 'read', events: 118, device: 'Build machine', owner: 'Tomas Reyes' },
  { name: 'Fix flaky date tests', repository: 'harbour-web', status: 'ended', since: 38 * MIN, last: 38 * MIN, started: 80 * MIN, type: 'session_end', events: 97 },
  { repository: 'infra', branch: 'main', provider: 'codex', status: 'ended', since: 2 * HOUR, last: 2 * HOUR, started: 3 * HOUR, type: 'agent_exit', events: 41 },
  { name: 'Rename the pricing tiers', repository: 'billing-service', status: 'ended', since: 5 * HOUR, last: 5 * HOUR, started: 6 * HOUR, type: 'session_end', events: 72, owner: 'Tomas Reyes', device: 'Build machine' },
  { repository: 'design-tokens', status: 'ended', since: 27 * HOUR, last: 27 * HOUR, started: 28 * HOUR, type: 'session_end', events: 133 },
  { name: 'Accessibility pass on forms', repository: 'harbour-web', branch: 'fix/forms', status: 'ended', since: 50 * HOUR, last: 50 * HOUR, started: 53 * HOUR, type: 'session_end', events: 240 },
];

const ref = (i: number) => Array.from({ length: 64 }, (_, k) => ((i * 7 + k * 11 + ((i + 3) * k * k) % 13) % 16).toString(16)).join('');

const session = (s: Sketch, i: number): SessionView => ({
  session_ref: ref(i),
  provider: s.provider ?? 'claude-code',
  status: s.status,
  needs_attention: s.status === 'needs_approval' || s.status === 'failed' || s.status === 'lost_contact',
  status_since: at(s.since),
  first_event_at: at(s.started),
  last_event_at: at(s.last),
  last_event_type: s.type,
  last_seen_at: at(s.status === 'lost_contact' ? s.last : 6),
  event_count: s.events,
  start_missing: s.startMissing ?? false,
  owner: s.owner ?? 'Ada Lind',
  device: s.device ?? 'Studio desktop',
  repository: s.repository ?? null,
  branch: s.branch ?? null,
  mine: s.owner === undefined,
  last_activity: s.activity ?? null,
  name: s.name ?? null,
});

const STEPS: readonly (readonly [EventType, Activity | null, SessionStatus, number])[] = [
  ['session_start', null, 'idle', 0],
  ['prompt_submit', null, 'working', 40],
  ['tool_use_start', 'search', 'working', 52],
  ['tool_use_end', 'search', 'working', 55],
  ['tool_use_start', 'read', 'working', 61],
  ['tool_use_end', 'read', 'working', 62],
  ['tool_use_start', 'edit', 'working', 98],
  ['tool_use_end', 'edit', 'working', 99],
  ['agent_stop', null, 'your_turn', 131],
  ['prompt_submit', null, 'working', 1100],
  ['tool_use_start', 'command', 'working', 1124],
  ['tool_use_failure', 'command', 'working', 1190],
  ['tool_use_start', 'command', 'working', 1202],
  ['permission_request', 'command', 'needs_approval', 1203],
];

const timeline = (s: SessionView): TimelineEvent[] =>
  STEPS.map(([event_type, activity, status_after, offset], i) => {
    const when = new Date(Date.parse(s.last_event_at) - (1203 - offset) * 1000).toISOString();
    return { event_id: `${s.session_ref.slice(0, 8)}-${i}`, event_type, activity, observed_at: when, received_at: when, status_after: i === STEPS.length - 1 ? s.status : status_after, note: null };
  });

const device = (id: string, name: string, over: Partial<DeviceHealth>): DeviceHealth => ({
  reporter_id: id,
  device: name,
  last_seen_at: at(6),
  claude_code_processes: 5,
  codex_processes: 1,
  processes_at: at(30),
  claude_code_monitored: 5,
  codex_monitored: 1,
  claude_code_hooks: 'installed',
  codex_hooks: 'installed',
  claude_code_version: '2.1.353',
  codex_version: '0.121.0',
  claude_code_last_event_at: at(4),
  codex_last_event_at: at(21),
  antigravity_processes: 1,
  antigravity_monitored: 1,
  antigravity_hooks: 'installed',
  antigravity_version: '2.33.4',
  antigravity_last_event_at: at(12),
  ...over,
});

const DEVICES: readonly DeviceHealth[] = [
  device('r1', 'Studio desktop', { claude_code_processes: 7 }),
  device('r2', 'Travel laptop', { claude_code_processes: 0, claude_code_monitored: 1, codex_last_event_at: null, antigravity_processes: 1, antigravity_monitored: 0, antigravity_hooks: 'none', antigravity_last_event_at: null }),
  device('r3', 'Old workstation', { last_seen_at: at(3 * HOUR), processes_at: at(3 * HOUR), claude_code_monitored: 0, codex_monitored: 0, antigravity_processes: null, antigravity_monitored: 0, antigravity_hooks: null, antigravity_version: null, antigravity_last_event_at: null }),
];

const build = (sketches: readonly Sketch[], devices: readonly DeviceHealth[]): FixtureData => {
  const sessions = sketches.map(session);
  return { reference_time: new Date(NOW).toISOString(), sessions, timelines: Object.fromEntries(sessions.map((s) => [s.session_ref, timeline(s)])), contact_gaps: {}, devices };
};

export const previewData = () => build(SKETCHES, DEVICES);
/** Nothing needs the reader: the quiet state of the same screens. */
export const calmData = () => build(SKETCHES.filter((s) => s.status === 'working' || s.status === 'ended' || s.status === 'your_turn').filter((s) => s.last < 10 * MIN || s.status === 'ended'), DEVICES.slice(0, 1));
