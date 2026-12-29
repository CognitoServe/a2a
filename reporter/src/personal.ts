/**
 * Personal history in the reporter (Level 2, D-053): opens the encrypted store and the local viewer only while the
 * person's settings say it is on, and takes in prompts and final messages handed over by the hooks. Nothing here
 * reaches the event queue, the sender or the server.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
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
/** Enough for several busy agents while Windows takes its time with the key, or a disk is full; more is not worth the memory. */
const MAX_HELD_TEXTS = 200;
const MAX_HELD = 2_000;
const RETRY_MS = 1_000;
/** Longest time that writing what waited holds up the hooks. */
const FLUSH_MS = 50;
const WAITING_FILE_NAME = 'waiting';
/** Writing fails for this long before it is said: a file that something else reads for a moment is no failure. */
const TELL_AFTER_MS = 5_000;
/** SQLite's codes for a file that cannot be written now: busy, locked, out of memory, read-only, I/O error, damaged, full, cannot open, not a database. */
const STORAGE_ERRORS: readonly number[] = [5, 6, 7, 8, 10, 11, 13, 14, 26];
const isStorageError = (error: unknown): boolean => STORAGE_ERRORS.includes(Number((error as { errcode?: unknown } | null)?.errcode) & 0xff);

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
  /** Why it is on but nothing is kept; a fixed code. With `write_failed` it is open, but its file cannot be written. */
  readonly problem?: 'write_failed' | 'settings_invalid' | 'folder_insecure' | 'key_missing' | 'key_unavailable' | 'store_unavailable' | 'viewer_unavailable';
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
  /** `held`: waits in memory until it can be written; if that never happens it is counted as lost. */
  content(input: ContentInput): 'stored' | 'duplicate' | 'held' | 'off' | 'failed';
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
  /** After each try to open the history, and when writing it fails or works again: why nothing is recorded although it should be, or `undefined` (D-092, D-095). */
  readonly onOpened?: (problem: string | undefined) => void;
  /** Prompts or replies that could not be kept (D-095). */
  readonly onLost?: (texts: number) => void;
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
  /**
   * What arrives while the history opens (about a second, longer on a busy computer; D-093) or cannot be written (D-095)
   * waits here, in its order and in memory only. A failed write left nothing behind, so trying it again never stores it twice.
   */
  const held: { readonly write: (to: PersonalStore) => unknown; readonly text: boolean }[] = [];
  let retry: NodeJS.Timeout | undefined;
  let failingSince: number | undefined;
  const lose = (texts: number) => {
    if (texts > 0) options.onLost?.(texts);
  };
  const texts = () => held.reduce((n, item) => n + (item.text ? 1 : 0), 0);
  /** How many texts wait, on disk: if this process is ended meanwhile, the next one counts them as lost. A number, no text. */
  let marked = 0;
  const mark = () => {
    const n = texts();
    if (n === marked) return;
    marked = n;
    if (n === 0) rmSync(join(directory, WAITING_FILE_NAME), { force: true });
    else options.write(directory, WAITING_FILE_NAME, `${n}\n`);
  };
  /** Counts what an earlier run left waiting. Only once this is the running reporter. */
  let countedEarlier = false;
  const countEarlier = () => {
    if (countedEarlier) return;
    countedEarlier = true;
    try {
      const n = Number(readFileSync(join(directory, WAITING_FILE_NAME), 'utf8'));
      if (marked === 0) rmSync(join(directory, WAITING_FILE_NAME), { force: true });
      if (Number.isInteger(n) && n > 0) lose(Math.min(n, MAX_HELD_TEXTS));
    } catch {
      // Nothing was waiting.
    }
  };
  const drop = () => {
    lose(texts());
    held.length = 0;
    mark();
  };
  const failing = () => {
    failingSince ??= Date.now();
    if (problem === 'write_failed' || Date.now() - failingSince < TELL_AFTER_MS) return;
    problem = 'write_failed';
    options.onOpened?.(problem);
  };
  /** Writes what waits, oldest first; `all`: without letting anything else in between. */
  const flush = (all = false) => {
    clearTimeout(retry);
    retry = undefined;
    const started = performance.now();
    let refused = false;
    while (store !== undefined && held[0] !== undefined && !refused && (all || performance.now() - started < FLUSH_MS)) {
      const { write, text } = held[0];
      try {
        write(store);
      } catch (error) {
        refused = isStorageError(error);
        if (!refused && text) lose(1); // this one can never be written
      }
      if (!refused) held.shift();
    }
    mark();
    if (refused) failing();
    else if (held.length === 0 && store !== undefined) {
      failingSince = undefined;
      if (problem === 'write_failed') {
        problem = undefined;
        options.onOpened?.(undefined);
      }
    }
    if (store !== undefined && held.length > 0 && !closed) {
      retry = setTimeout(flush, refused ? RETRY_MS : 0);
      retry.unref();
    }
  };
  /** Writes now, or as soon as it is possible. */
  const keep = (text: boolean, write: (to: PersonalStore) => unknown): unknown => {
    if ((store === undefined && pending === undefined) || !isRecording(readPersonalSettings(options.root))) return 'off';
    if (store !== undefined && held.length === 0) {
      try {
        return write(store);
      } catch (error) {
        if (!isStorageError(error)) {
          if (text) lose(1);
          return 'failed';
        }
        failing();
      }
    }
    if (held.length >= MAX_HELD || (text && texts() >= MAX_HELD_TEXTS)) {
      if (text) lose(1);
      return 'failed';
    }
    held.push({ write, text });
    mark();
    if (store !== undefined && retry === undefined) {
      retry = setTimeout(flush, RETRY_MS);
      retry.unref();
    }
    return 'held';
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
    const base = { enabled: settings.enabled, open: store !== undefined, recording: store !== undefined && isRecording(settings) && problem === undefined, retention_days: settings.retentionDays, max_megabytes: settings.maxMegabytes, ...(store === undefined ? {} : { usage_port: usage?.port ?? null }) };
    const known = problem === undefined ? base : { ...base, problem };
    try {
      return store === undefined ? known : { ...known, ...store.stats() };
    } catch {
      return known; // the file cannot even be read now
    }
  };

  const open = async (): Promise<PersonalStatus> => {
    countEarlier();
    problem = undefined;
    const settings = readPersonalSettings(options.root);
    if (settings === undefined) {
      await shut();
      problem = 'settings_invalid';
      return status();
    }
    if (!settings.enabled) {
      flush(true);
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
    flush(closed);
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
        const rows = records.flatMap((record) => {
          const sessionRef = refOf(record.provider, record.sessionId);
          // Antigravity's request ID is kept only as a hash with this computer's key (D-089).
          const requestKey = record.provider === 'antigravity' ? refOf('antigravity', record.requestKey) : record.requestKey;
          return sessionRef === undefined || requestKey === undefined ? [] : [{ ...record, sessionRef, requestKey }];
        });
        keep(false, (to) => to.addUsage(...rows));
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
        if (store === undefined) drop();
      });
      pending = next;
      return next;
    },
    status,
    content(input) {
      const { provider, sessionRef, sessionId, kind, turnKey, at, text, truncated } = input;
      if (text === null && kind !== 'response') return 'failed';
      const turn = turnKey === undefined ? {} : { turnKey };
      return keep(text !== null, (to) =>
        kind === 'response'
          ? to.addResponse({ provider, sessionRef, at, text, truncated, ...turn })
          : kind === 'closing_prompt'
            ? to.confirmPrompt({ sessionRef, at, text: text as string, truncated })
            : to.addPrompt({ provider, sessionRef, ...(sessionId === undefined ? {} : { sessionId }), at, text: text as string, truncated, ...turn }),
      ) as ReturnType<PersonalController['content']>;
    },
    event(input) {
      // Nothing is kept while recording is off or paused, not even metadata (EXP-4.37: counts were kept while paused).
      keep(false, (to) => to.addEvent(input));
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
      mark();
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
      flush(true);
      drop();
      await shut();
    },
  };
  return controller;
}
