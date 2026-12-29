/**
 * Desktop notifications (Block 5, D-062). Windows toasts through the built-in Windows PowerShell (no dependency),
 * driven by the Level 1 events the reporter already receives and by its own delivery state. Off until the person turns
 * them on, but for one: that A2A itself cannot record (D-092). A notification never holds conversation text: only the
 * agent, the kind and the repository label the person chose (D-040). Everything here runs after the event was handled and never blocks or fails the hook.
 */

import { spawn } from 'node:child_process';
import { constants, copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { PROVIDER_NAME, PROVIDERS, type Provider } from './event.js';
import { REPORTER_DIRECTORY_NAME } from './ipc.js';
import { windowsPowerShellEnv } from './key-store-windows.js';
import type { Note } from './webhooks.js';

/** Both in the reporter's own folder, which only this Windows account can read: they name projects and times (FA-07, D-095). */
export const NOTIFY_FILE = 'notifications.json';
export const NOTIFY_HISTORY_FILE = 'notifications-history.json';

/** Moves both files from where versions before 0.2.13 kept them: beside that folder, readable by whoever may read its parent. */
export function moveNotifyFiles(root: string): void {
  for (const name of [NOTIFY_FILE, NOTIFY_HISTORY_FILE]) {
    const old = join(root, name);
    const file = join(root, REPORTER_DIRECTORY_NAME, name);
    try {
      if (!existsSync(old)) continue;
      // Copied, not renamed: a renamed file would keep the wider access it had.
      if (!existsSync(file)) copyFileSync(old, file, constants.COPYFILE_EXCL);
      rmSync(old, { force: true });
    } catch {
      // Tried again at the next start.
    }
  }
}
const HISTORY_CAP = 200;

export const KINDS = ['approval', 'finished', 'failure', 'stalled', 'server_lost', 'server_back', 'budget', 'not_recording'] as const;
export type Kind = (typeof KINDS)[number];

/** Observed: an event said so. Inferred: A2A concluded it from silence or repetition. */
export const BASIS: Readonly<Record<Kind, 'observed' | 'inferred'>> = {
  approval: 'observed',
  finished: 'observed',
  failure: 'observed',
  stalled: 'inferred',
  server_lost: 'inferred',
  server_back: 'observed',
  budget: 'observed',
  not_recording: 'observed',
};

export interface NotifySettings {
  readonly enabled: boolean;
  readonly providers: Readonly<Record<Provider, boolean>>;
  readonly kinds: Readonly<Record<Kind, boolean>>;
  /** Local "HH:MM"; null for none. Notifications in quiet hours are kept in the history only. */
  readonly quiet: { readonly from: string; readonly to: string } | null;
  /** The same kind for the same session at most once in this many minutes. */
  readonly cooldown_minutes: number;
  /** No event for this long while a tool runs and no turn end: "no activity observed" (inferred). */
  readonly stall_minutes: number;
}

export const DEFAULT_SETTINGS: NotifySettings = {
  enabled: false,
  providers: { 'claude-code': true, codex: true, antigravity: true },
  kinds: { approval: true, finished: true, failure: true, stalled: true, server_lost: true, server_back: true, budget: true, not_recording: true },
  quiet: null,
  cooldown_minutes: 2,
  stall_minutes: 15,
};

export interface HistoryEntry {
  readonly at: string;
  readonly kind: Kind;
  readonly basis: 'observed' | 'inferred';
  readonly provider: Provider | null;
  readonly session_ref: string | null;
  readonly title: string;
  readonly body: string;
  /** shown, or why not. */
  readonly outcome: 'shown' | 'quiet_hours' | 'failed';
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Settings from untrusted JSON: every field checked, unknown ones ignored, defaults for the rest. */
export function parseNotifySettings(value: unknown): NotifySettings | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const bool = (x: unknown, fallback: boolean) => (typeof x === 'boolean' ? x : fallback);
  const map = <K extends string>(x: unknown, keys: readonly K[], fallback: Readonly<Record<K, boolean>>): Record<K, boolean> => {
    const src = x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
    return Object.fromEntries(keys.map((k) => [k, bool(src[k], fallback[k])])) as Record<K, boolean>;
  };
  const int = (x: unknown, min: number, max: number, fallback: number) => (Number.isInteger(x) && (x as number) >= min && (x as number) <= max ? (x as number) : fallback);
  let quiet: NotifySettings['quiet'] = null;
  if (v['quiet'] !== null && v['quiet'] !== undefined) {
    const q = v['quiet'] as Record<string, unknown>;
    if (typeof q !== 'object' || typeof q['from'] !== 'string' || typeof q['to'] !== 'string' || !TIME.test(q['from']) || !TIME.test(q['to'])) return undefined;
    quiet = { from: q['from'], to: q['to'] };
  }
  return {
    enabled: bool(v['enabled'], DEFAULT_SETTINGS.enabled),
    providers: map(v['providers'], PROVIDERS, DEFAULT_SETTINGS.providers),
    kinds: map(v['kinds'], KINDS, DEFAULT_SETTINGS.kinds),
    quiet,
    cooldown_minutes: int(v['cooldown_minutes'], 0, 1440, DEFAULT_SETTINGS.cooldown_minutes),
    stall_minutes: int(v['stall_minutes'], 2, 1440, DEFAULT_SETTINGS.stall_minutes),
  };
}

export function readNotifySettings(root: string): NotifySettings {
  try {
    // The old place counts until a reporter has moved it.
    const file = [join(root, REPORTER_DIRECTORY_NAME, NOTIFY_FILE), join(root, NOTIFY_FILE)].find((f) => existsSync(f));
    return file !== undefined ? (parseNotifySettings(JSON.parse(readFileSync(file, 'utf8'))) ?? DEFAULT_SETTINGS) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Whether local time `now` falls in quiet hours (which may cross midnight). */
export function inQuietHours(quiet: NotifySettings['quiet'], now: Date): boolean {
  if (quiet === null) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const from = at(quiet.from);
  const to = at(quiet.to);
  return from === to ? false : from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

const xml = (text: string) => text.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] as string);

/** Toast XML: plain text only; clicking opens `link` (an http URL on this computer) when given. */
export function toastXml(title: string, body: string, link: string | undefined): string {
  const launch = link !== undefined && /^http:\/\/127\.0\.0\.1:\d{1,5}\/[\w#=./-]*$/.test(link) || link !== undefined && /^https:\/\/[\w.-]+(:\d{1,5})?\/$/.test(link) ? ` activationType="protocol" launch="${xml(link)}"` : '';
  return `<toast${launch}><visual><binding template="ToastGeneric"><text>${xml(title.slice(0, 120))}</text><text>${xml(body.slice(0, 240))}</text></binding></visual></toast>`;
}

/**
 * Shows a toast through Windows PowerShell's WinRT access, under PowerShell's own app identity (no registration).
 * The XML goes in an environment variable, never into the command line, so no text is ever parsed as script.
 */
export function showToast(xmlText: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$doc = New-Object Windows.Data.Xml.Dom.XmlDocument',
    '$doc.LoadXml($env:A2A_TOAST_XML)',
    "$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($doc))',
  ].join('; ');
  const exe = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve) => {
    try {
      const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        env: { ...windowsPowerShellEnv(), A2A_TOAST_XML: xmlText },
        stdio: 'ignore',
        windowsHide: true,
      });
      const timer = setTimeout(() => child.kill(), 15_000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

export interface NotifierOptions {
  readonly settings: () => NotifySettings;
  readonly show?: (xml: string) => Promise<boolean>;
  /** Where a click leads for a session (the personal viewer when it runs), else undefined. */
  readonly linkFor?: (sessionRef: string | null) => string | undefined;
  readonly history?: { read(): HistoryEntry[]; write(entries: readonly HistoryEntry[]): void };
  /** Also gets each notification that is shown, for the person's own destinations (D-081). Never waited for. */
  readonly forward?: (note: Note) => void;
  readonly now?: () => Date;
}

export interface Notifier {
  /** A stored Level 1 event. Never throws. */
  event(input: { provider: Provider; sessionRef: string; type: string; project?: string | undefined }): void;
  /** The sender's state: consecutive delivery failures (0 after a success). */
  delivery(consecutiveFailures: number, configured: boolean): void;
  /** Whether the personal history could be opened; said once, when it cannot (D-092). */
  recording(possible: boolean): void;
  /** A budget that became near or was reached (D-079). */
  budget(alert: { readonly id: string; readonly title: string; readonly body: string }): void;
  /** Checks for sessions with no activity; called each minute. */
  tick(): void;
  history(): HistoryEntry[];
  /** Shows one notification at once (`a2a notify test`), whatever the settings. */
  test(): Promise<boolean>;
}

export function createNotifier(options: NotifierOptions): Notifier {
  const now = options.now ?? (() => new Date());
  const show = options.show ?? showToast;
  const last = new Map<string, number>();
  /** Sessions with a tool running and no turn end yet: when their last event came. */
  const busy = new Map<string, { provider: Provider; at: number; project: string | undefined; notified: boolean }>();
  const repeatedFailures = new Map<string, number>();
  let serverLost = false;
  let recording = true;
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;

  const record = (entry: HistoryEntry) => {
    try {
      const store = options.history;
      if (store === undefined) return;
      store.write([...store.read(), entry].slice(-HISTORY_CAP));
    } catch {
      // History is a convenience.
    }
  };

  const fire = (kind: Kind, provider: Provider | null, sessionRef: string | null, project: string | undefined, what: string, body: string, about = sessionRef ?? '') => {
    const s = options.settings();
    if ((!s.enabled && kind !== 'not_recording') || !s.kinds[kind] || (provider !== null && !s.providers[provider])) return;
    const key = `${kind}|${about}`;
    const t = now().getTime();
    if (t - (last.get(key) ?? -Infinity) < s.cooldown_minutes * 60_000) return;
    last.set(key, t);
    if (last.size > 2000) last.delete(last.keys().next().value as string);
    const title = provider === null ? what : `${PROVIDER_NAME[provider]}${project === undefined ? '' : ` · ${project}`}: ${what}`;
    const base = { at: now().toISOString(), kind, basis: BASIS[kind], provider, session_ref: sessionRef, title, body };
    if (inQuietHours(s.quiet, now())) return record({ ...base, outcome: 'quiet_hours' });
    options.forward?.({ at: base.at, kind, basis: base.basis, provider, agent: provider === null ? null : PROVIDER_NAME[provider], project: project ?? null, what, body });
    // One toast at a time, at most a few waiting: a burst never piles up processes.
    if (pending >= 3) return record({ ...base, outcome: 'failed' });
    pending += 1;
    queue = queue.then(async () => {
      const ok = await show(toastXml(title, body, options.linkFor?.(sessionRef))).catch(() => false);
      pending -= 1;
      record({ ...base, outcome: ok ? 'shown' : 'failed' });
    });
  };

  return {
    event({ provider, sessionRef, type, project }) {
      try {
        if (type === 'tool_use_start' || type === 'permission_request' || type === 'prompt_submit' || type === 'tool_use_end' || type === 'tool_use_failure') {
          busy.set(sessionRef, { provider, at: now().getTime(), project, notified: false });
          if (busy.size > 500) busy.delete(busy.keys().next().value as string);
        }
        if (type === 'agent_stop' || type === 'session_end' || type === 'agent_turn_failure' || type === 'agent_exit') busy.delete(sessionRef);
        // "In a row" counts tool outcomes: the start (and permission request) before each failure does not end the run (BUG-05).
        if (type !== 'tool_use_failure' && type !== 'tool_use_start' && type !== 'permission_request') repeatedFailures.delete(sessionRef);
        if (type === 'permission_request') fire('approval', provider, sessionRef, project, 'waiting for your approval', 'The agent asked for permission. Answer it in the agent.');
        else if (type === 'agent_stop') fire('finished', provider, sessionRef, project, 'finished its turn', 'It is waiting for your next instruction.');
        else if (type === 'agent_turn_failure') fire('failure', provider, sessionRef, project, 'turn failed', 'The agent reported that its turn failed.');
        else if (type === 'tool_use_failure') {
          const n = (repeatedFailures.get(sessionRef) ?? 0) + 1;
          repeatedFailures.set(sessionRef, n);
          if (n === 3) fire('failure', provider, sessionRef, project, 'repeated tool failures', '3 tool failures in a row were observed.');
        }
      } catch {
        // Never affects the event.
      }
    },
    delivery(failures, configured) {
      if (!configured) return;
      if (!serverLost && failures >= 3) {
        serverLost = true;
        fire('server_lost', null, null, undefined, 'A2A: cannot reach the server', 'Events are kept on this computer and sent when the server is back.');
      } else if (serverLost && failures === 0) {
        serverLost = false;
        fire('server_back', null, null, undefined, 'A2A: server reachable again', 'Queued events are being delivered.');
      }
    },
    recording(possible) {
      if (recording && !possible) fire('not_recording', null, null, undefined, 'A2A: your personal history is not being recorded', 'Your agents are not affected, but their prompts, replies and times are not kept. Open A2A to see why.');
      recording = possible;
    },
    budget: ({ id, title, body }) => fire('budget', null, null, undefined, title, body, id),
    tick() {
      const s = options.settings();
      const t = now().getTime();
      for (const [ref, b] of busy) {
        if (!b.notified && t - b.at >= s.stall_minutes * 60_000) {
          b.notified = true;
          fire('stalled', b.provider, ref, b.project, `no activity for ${s.stall_minutes} min`, 'No event observed and no turn end. It may be running a long command or waiting in the agent; A2A cannot tell.');
        }
      }
    },
    history() {
      try {
        return options.history?.read() ?? [];
      } catch {
        return [];
      }
    },
    test() {
      return show(toastXml('A2A notifications work', 'This is a test. Notifications never show your conversation text.', options.linkFor?.(null)));
    },
  };
}
