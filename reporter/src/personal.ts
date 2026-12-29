/**
 * Personal history in the reporter (Level 2, D-053): opens the encrypted store and the local viewer only while the
 * person's settings say it is on, and takes in prompts and final messages handed over by the hooks. Nothing here
 * reaches the event queue, the sender or the server.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { PROVIDERS, type Provider } from './event.js';
import type { StorageProtection } from './key-store-windows.js';
import { loadOrCreatePersonalKey, type KeyProtector } from './personal-key.js';
import { readUsageToken, startUsageReceiver, USAGE_PORT } from './personal-usage.js';
import { HISTORY_FILE_NAME, isRecording, PERSONAL_DIRECTORY_NAME, PERSONAL_KEY_FILE_NAME, readPersonalSettings, serializeSettings, SETTINGS_FILE_NAME, USAGE_TOKEN_FILE_NAME, VIEWER_FILE_NAME } from './personal-settings.js';
import type { PersonalStore } from './personal-store.js';
import type { Viewer } from './personal-viewer.js';
import { createWebhooks, type Note, type Post } from './webhooks.js';

const PURGE_INTERVAL_MS = 60 * 60 * 1000;
/** Enough for several busy agents while Windows takes its time with the key; more is not worth the memory. */
const MAX_HELD = 200;

export interface PersonalStatus {
  readonly enabled: boolean;
  readonly open: boolean;
  /** Prompts and replies are being kept now (on and not paused). */
  readonly recording?: boolean;
  readonly retention_days?: number;
  readonly max_megabytes?: number;
  readonly conversations?: number;
  readonly turns?: number;
  readonly bytes?: number;
  /** The port the token-usage receiver listens on (D-061); null when it could not start. */
  readonly usage_port?: number | null;
  /** Why it is on but not open; a fixed code. */
  readonly problem?: 'settings_invalid' | 'folder_insecure' | 'key_missing' | 'key_unavailable' | 'store_unavailable' | 'viewer_unavailable';
}

export interface ContentInput {
  readonly provider: Provider;
  readonly sessionRef: string;
  /** The agent's own ID of the session, kept encrypted for its resume command (D-075). */
  readonly sessionId?: string;
  /** `closing_prompt`: the prompt of a turn that just ended, as its last hook gave it (Antigravity, EXP-4.58). */
  readonly kind: 'prompt' | 'response' | 'closing_prompt';
  readonly turnKey?: string;
  readonly at: string;
  readonly text: string | null;
  readonly truncated: boolean;
}

export interface PersonalController {
  isOpen(): boolean;
  /** Whether events are taken: the history is open, or is being opened. */
  accepts(): boolean;
  /** Reads the settings again and opens or closes the store to match. */
  reload(): Promise<PersonalStatus>;
  status(): PersonalStatus;
  content(input: ContentInput): 'stored' | 'duplicate' | 'off' | 'failed';
  /** A stored Level 1 event of a session, for its conversation's timeline (D-057); only while recording. */
  event(input: { provider: Provider; sessionRef: string; at: string; type: string; activity?: string; project?: string; branch?: string; model?: string }): void;
  /** Budgets that became near or were reached since the last call (D-079). */
  budgetAlerts(): readonly { readonly id: string; readonly title: string; readonly body: string }[];
  /** A notification that was shown, for the person's own destinations (D-081). Only while the history is open. */
  notify(note: Note): void;
  /** Deletes every conversation, with `everything` also the library and other saved items; with the store closed always the whole history and its key. */
  deleteAll(everything?: boolean): boolean;
  close(): Promise<void>;
}

export interface PersonalOptions {
  readonly root: string;
  readonly protection: StorageProtection;
  readonly protector: KeyProtector;
  readonly write: (directory: string, name: string, content: string) => boolean;
  /** When each provider's last Level 1 event arrived (ms), to show whether its hooks run. */
  readonly lastEvents?: () => Partial<Record<Provider, number>>;
  /** The team dashboard's address (the enrolled server's origin), for a link back; not content. */
  readonly dashboardUrl?: () => string | undefined;
  /** The viewer's port; `VIEWER_PORT` by default, 0 for any free port. */
  readonly viewerPort?: number;
  /** Desktop notification settings and history for the viewer (D-062). */
  readonly notifications?: import('./personal-viewer.js').NotificationAccess;
  /** What else the viewer may read or change: folder labels (D-040) and the person's connections. */
  readonly access?: import('./workspace.js').ViewerAccess;
  /** Replaces outgoing requests in tests. */
  readonly post?: Post;
  /** The usage receiver's port (D-061); `USAGE_PORT` by default, 0 for any free port, null for none. */
  readonly usagePort?: number | null;
  /** After each try to open the history: why nothing is recorded although it should be, or `undefined` (D-092). */
  readonly onOpened?: (problem: string | undefined) => void;
  /** The opaque session reference for a provider session ID, with the same key the hooks use. */
  readonly sessionRef?: (provider: Provider, sessionId: string) => string | undefined;
}

export function createPersonalController(options: PersonalOptions): PersonalController {
  const directory = join(options.root, PERSONAL_DIRECTORY_NAME);
  let store: PersonalStore | undefined;
  let viewer: Viewer | undefined;
  let usage: import('./personal-usage.js').UsageReceiver | undefined;
  let insights: typeof import('./personal-insights.js') | undefined;
  let purgeTimer: NodeJS.Timeout | undefined;
  let problem: PersonalStatus['problem'];
  let pending: Promise<PersonalStatus> | undefined;
  let closed = false;
  /** What arrives while the history opens (about a second, longer on a busy computer) waits here, in memory only (D-093). */
  const held: (() => void)[] = [];
  const hold = (input: () => void): boolean => {
    if (store !== undefined || pending === undefined || held.length >= MAX_HELD || !isRecording(readPersonalSettings(options.root))) return false;
    held.push(input);
    return true;
  };
  // Addresses are in the encrypted store, so nothing can be sent while it is closed.
  const webhooks = createWebhooks({ store: () => store, ...(options.post === undefined ? {} : { post: options.post }) });

  /** `keepPage`: the history is opened again at once, and the page in the A2A window stays where it is (D-094). */
  const shut = async (keepPage = false) => {
    clearInterval(purgeTimer);
    purgeTimer = undefined;
    if (!keepPage) {
      await viewer?.close();
      viewer = undefined;
      rmSync(join(directory, VIEWER_FILE_NAME), { force: true });
    }
    await usage?.close();
    usage = undefined;
    store?.close();
    store = undefined;
  };

  /** Notes pauses in the history, so that they are shown as unknown time and not as idle (D-091). */
  const noted = (on: boolean) => {
    try {
      store?.noteRecording(on);
    } catch {
      // Only for the time report; recording goes on or off all the same.
    }
  };

  const status = (): PersonalStatus => {
    const settings = readPersonalSettings(options.root);
    if (settings === undefined) return { enabled: false, open: false, problem: 'settings_invalid' };
    const base = { enabled: settings.enabled, open: store !== undefined, recording: store !== undefined && isRecording(settings), retention_days: settings.retentionDays, max_megabytes: settings.maxMegabytes, ...(store === undefined ? {} : { usage_port: usage?.port ?? null }) };
    if (store === undefined) return problem === undefined ? base : { ...base, problem };
    return { ...base, ...store.stats() };
  };

  const open = async (): Promise<PersonalStatus> => {
    problem = undefined;
    const settings = readPersonalSettings(options.root);
    if (settings === undefined) {
      await shut();
      problem = 'settings_invalid';
      return status();
    }
    if (!settings.enabled) {
      noted(false);
      await shut();
      return status();
    }
    if (readUsageToken(directory) === undefined) {
      await usage?.close(); // turned off: at once
      usage = undefined;
    }
    // While these checks run, which can take seconds, an open history goes on recording (D-093).
    const fail = async (code: PersonalStatus['problem']) => {
      await shut();
      problem = code;
      return status();
    };
    const present = [SETTINGS_FILE_NAME, PERSONAL_KEY_FILE_NAME, HISTORY_FILE_NAME, USAGE_TOKEN_FILE_NAME].map((name) => join(directory, name)).filter((path) => existsSync(path));
    // Never blocks the reporter while it serves hooks (EXP-4.33).
    const verdict = options.protection.verifyAllAsync === undefined ? options.protection.verifyAll(directory, present) : await options.protection.verifyAllAsync(directory, present);
    if (verdict !== 'ok') return fail('folder_insecure');
    const key = await loadOrCreatePersonalKey(directory, options.protector, (name, content) => options.write(directory, name, content));
    if (key === undefined || key === 'missing') return fail(key === 'missing' ? 'key_missing' : 'key_unavailable');
    const { openPersonalStore } = await import('./personal-store.js');
    if (closed && held.length === 0) return status();
    // Limits or the usage address may have changed. Closing and opening follow each other without a moment for events in between.
    await shut(true);
    store = await openPersonalStore(join(directory, HISTORY_FILE_NAME), key, { retentionDays: settings.retentionDays, maxBytes: settings.maxMegabytes * 1024 * 1024 });
    key.fill(0);
    if (store === undefined) return fail('store_unavailable');
    noted(isRecording(settings));
    for (const add of held.splice(0)) add();
    insights = await import('./personal-insights.js');
    if (viewer === undefined) {
      const { startViewer } = await import('./personal-viewer.js');
      const withArrivals = () => {
        const last = options.lastEvents?.() ?? {};
        const iso = (at: number | undefined) => (at === undefined ? null : new Date(at).toISOString());
        return { ...status(), last_event_at: Object.fromEntries(PROVIDERS.map((provider) => [provider, iso(last[provider])])), dashboard_url: options.dashboardUrl?.() ?? null };
      };
      const saveLink = (link: string) => options.write(directory, VIEWER_FILE_NAME, `${JSON.stringify({ viewer_version: 1, link })}\n`);
      viewer = await startViewer(
        () => store,
        randomBytes(32).toString('hex'),
        withArrivals,
        (paused) => {
          const current = readPersonalSettings(options.root);
          const saved = current !== undefined && current.enabled && options.write(directory, SETTINGS_FILE_NAME, serializeSettings({ ...current, paused }));
          if (saved) noted(!paused);
          return saved;
        },
        options.viewerPort,
        options.notifications,
        { ...options.access, webhooks },
        { onRenew: saveLink },
      );
      if (viewer === undefined || !saveLink(viewer.link)) {
        await shut();
        problem = 'viewer_unavailable';
        return status();
      }
    }
    // Token usage from the agents' own telemetry export (D-061): kept only while recording, like everything else here.
    // Only once `a2a usage enable` made the exporters' secret (D-083).
    const token = readUsageToken(directory);
    if (options.usagePort !== null && options.sessionRef !== undefined && token !== undefined) {
      const refOf = options.sessionRef;
      usage = await startUsageReceiver((records) => {
        if (store === undefined || !isRecording(readPersonalSettings(options.root))) return;
        store.addUsage(
          ...records.flatMap((record) => {
            const sessionRef = refOf(record.provider, record.sessionId);
            // Antigravity's request ID is kept only as a hash with this computer's key (D-089).
            const requestKey = record.provider === 'antigravity' ? refOf('antigravity', record.requestKey) : record.requestKey;
            return sessionRef === undefined || requestKey === undefined ? [] : [{ ...record, sessionRef, requestKey }];
          }),
        );
      }, token, options.usagePort ?? USAGE_PORT);
    }
    purgeTimer = setInterval(() => {
      try {
        store?.purge();
      } catch {
        // Tried again at the next interval.
      }
    }, PURGE_INTERVAL_MS);
    purgeTimer.unref();
    return status();
  };

  const controller: PersonalController = {
    isOpen: () => store !== undefined,
    accepts: () => store !== undefined || pending !== undefined,
    reload() {
      // One reload at a time; a second request waits for the first.
      const tell = () => options.onOpened?.(store !== undefined || readPersonalSettings(options.root)?.enabled === false ? undefined : (problem ?? 'store_unavailable'));
      const next = (pending ?? Promise.resolve(status())).then(open, open).finally(async () => {
        if (closed) return shut(); // A2A ended meanwhile: nothing may stay open
        tell();
        if (pending !== next) return; // another one is waiting
        pending = undefined;
        held.length = 0;
      });
      pending = next;
      return next;
    },
    status,
    content(input) {
      if (hold(() => controller.content(input))) return 'stored';
      if (store === undefined || !isRecording(readPersonalSettings(options.root))) return 'off';
      try {
        if (input.kind === 'closing_prompt') return input.text === null ? 'failed' : store.confirmPrompt({ sessionRef: input.sessionRef, at: input.at, text: input.text, truncated: input.truncated });
        return input.kind === 'prompt'
          ? input.text === null
            ? 'failed'
            : store.addPrompt({ provider: input.provider, sessionRef: input.sessionRef, ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }), at: input.at, text: input.text, truncated: input.truncated, ...(input.turnKey === undefined ? {} : { turnKey: input.turnKey }) })
          : store.addResponse({ provider: input.provider, sessionRef: input.sessionRef, at: input.at, text: input.text, truncated: input.truncated, ...(input.turnKey === undefined ? {} : { turnKey: input.turnKey }) });
      } catch {
        return 'failed';
      }
    },
    event(input) {
      if (hold(() => controller.event(input))) return;
      // Nothing is kept while recording is off or paused, not even metadata (EXP-4.37: counts were kept while paused).
      if (store === undefined || !isRecording(readPersonalSettings(options.root))) return;
      try {
        store.addEvent(input);
      } catch {
        // Metadata for the timeline only; never affects the event.
      }
    },
    notify: (note) => webhooks.notify(note),
    budgetAlerts() {
      try {
        return store === undefined || insights === undefined ? [] : insights.budgetAlerts(store);
      } catch {
        return [];
      }
    },
    deleteAll(everything = false) {
      held.length = 0;
      try {
        if (store !== undefined) {
          store.deleteAll(everything);
          return true;
        }
        rmSync(join(directory, HISTORY_FILE_NAME), { force: true });
        rmSync(join(directory, `${HISTORY_FILE_NAME}-journal`), { force: true });
        rmSync(join(directory, PERSONAL_KEY_FILE_NAME), { force: true });
        return true;
      } catch {
        return false;
      }
    },
    async close() {
      closed = true;
      webhooks.close();
      if (held.length > 0) await pending; // what waits is written first
      await shut();
    },
  };
  return controller;
}
