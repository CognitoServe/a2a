import { PROVIDER_KEY, type DeviceHealth, type Provider } from './api/types.ts';
import { PROVIDER_LABEL } from './format.ts';
import { CONTACT_MS } from './views-contact.ts';

/** Without the desktop app: the command that connects every agent on an enrolled computer (D-056), run in its A2A folder. */
export const CONNECT_COMMAND = 'node reporter/dist/src/a2a.js connect --yes';
export const START_COMMAND = 'node reporter/dist/src/a2a.js start';

export type ConnectionTone = 'connected' | 'ready' | 'action' | 'offline' | 'absent';

export interface AgentConnection {
  readonly tone: ConnectionTone;
  readonly label: string;
  readonly detail: string;
  /** A command to run on that computer, if one fixes it. */
  readonly command?: string;
  /** Steps in the agent itself, if they fix it. */
  readonly steps?: readonly string[];
}

/**
 * Whether one agent on one computer is connected, from what the server knows: the reporter's contact, its connection
 * report (hooks installed, version) and the agent's last event. Never guesses beyond that.
 */
export function agentConnection(device: DeviceHealth, provider: Provider, now: number): AgentConnection {
  const key = PROVIDER_KEY[provider];
  const lastEvent = device[`${key}_last_event_at`] ?? null;
  const hooks = device[`${key}_hooks`] ?? null;
  const version = device[`${key}_version`] ?? null;
  const processes = device[`${key}_processes`] ?? 0;
  const inContact = device.last_seen_at !== null && now - Date.parse(device.last_seen_at) <= CONTACT_MS;
  const name = PROVIDER_LABEL[provider];
  const versionText = version === null ? '' : ` · ${name} ${version}`;
  // A reporter that reports the other agents but not this one is older than A2A's support for it.
  if (provider === 'antigravity' && hooks === null && lastEvent === null && device.claude_code_hooks != null) {
    return { tone: 'absent', label: 'Needs an update', detail: 'The A2A app on this computer is too old for Antigravity. Update it there to connect Antigravity.' };
  }
  if (!inContact) {
    return { tone: 'offline', label: 'Reporter not running', detail: `A2A on this computer is not in contact, so ${name} sessions are not seen. Open the A2A app on that computer. Without the app, run in its A2A folder:`, command: START_COMMAND };
  }
  if (hooks === null) {
    return lastEvent === null
      ? { tone: 'action', label: 'Unknown', detail: 'This computer runs an older A2A that does not report its connections. Update A2A there, then choose Connect agents in the app. Without the app:', command: CONNECT_COMMAND }
      : { tone: 'connected', label: 'Connected', detail: `Last event ${ago(lastEvent, now)}.` };
  }
  if (hooks === 'none') {
    // Events arrive, so hooks this report does not cover (a project's own) connect it.
    if (lastEvent !== null) return { tone: 'connected', label: 'Connected', detail: `Last event ${ago(lastEvent, now)}${versionText} · through a project's own hooks.` };
    if (version === null && processes === 0 && lastEvent === null) return { tone: 'absent', label: 'Not on this computer', detail: `${name} was not found here.` };
    return { tone: 'action', label: 'Not connected', detail: `${name}${version === null ? '' : ` ${version}`} is here, but A2A is not connected to it. In the A2A app on that computer, choose Connect agents. Without the app, run in its A2A folder:`, command: CONNECT_COMMAND };
  }
  if (lastEvent !== null) return { tone: 'connected', label: 'Connected', detail: `Last event ${ago(lastEvent, now)}${versionText}${hooks === 'managed' ? ' · for every user of this computer' : ''}.` };
  if (provider === 'codex' && hooks === 'installed') {
    return {
      tone: 'action',
      label: 'Approve in Codex',
      detail: 'Connected, but Codex has not run A2A yet: it asks you to approve new hooks once.',
      steps: ['Codex app: Settings > Hooks, trust the A2A hooks.', 'Codex in a terminal: run codex, type /hooks, trust the A2A hooks.', 'Then start a new Codex session.'],
    };
  }
  return { tone: 'ready', label: 'Ready', detail: `Connected; no ${name} session has started since${versionText}. Start one and it appears here.` };
}

function ago(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86_400)} days ago`;
}
