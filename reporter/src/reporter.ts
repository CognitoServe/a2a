/**
 * Persistent local reporter process (Stage 1.5.1; delivery to the server added in Stage 2.3).
 *
 * At start-up, in this order, failing closed at every step: load the session key once; open the durable queue
 * once; open the owner-only reporter directory and its counters; listen on the root's named pipe (a second
 * reporter for the same root gets `already_running`); restrict the pipe's DACL to the current user and verify
 * it; write a fresh per-run IPC secret; only then accept requests (see `ipc.ts` for the protocol).
 *
 * Each request carries only `hook_event_name` and `session_id` (with the optional provider, labels and activity
 * category). They are normalized and validated by the
 * existing modules, and the event is persisted in the queue. Rejections are counted per fixed reason (R8);
 * counters are bounded integers, never input, and are saved to `counters.json` at most once per
 * `countersFlushMs` and at shutdown. Nothing is logged; results carry fixed codes only.
 *
 * With `delivery` configured, a background sender (`sender.ts`) delivers queued events to the server once the
 * reporter is ready, and is woken after each newly queued event. Its statistics (counts only) are saved to
 * `delivery.json` in the reporter directory at most once per `countersFlushMs` and at shutdown; they cover
 * the current run only.
 */

import { randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  type Stats,
} from 'node:fs';
import net from 'node:net';
import { isAbsolute, join } from 'node:path';

import { openEventQueue, type EventQueue, type QueueErrorCode } from './event-queue.js';
import {
  COUNTERS_FILE_NAME,
  IPC_VERSION,
  REJECTION_REASONS,
  type Counters,
  type RejectionReason,
  REPORTER_DIRECTORY_NAME,
  SECRET_BYTES,
  SECRET_FILE_NAME,
  CONTENT_FRAME_BYTES,
  createLineReader,
  encodeFrame,
  isHex64,
  pipeNameFor,
  pipePathFor,
  proofFor,
  proofMatches,
} from './ipc.js';
import { defaultKeyStoreRoot, loadOrCreateSessionKey, protectionFor, type KeyStoreErrorCode } from './key-store.js';
import type { StorageProtection } from './key-store-windows.js';
import { parseHookInput } from './input.js';
import { normalizeClaudeCodeHookInput } from './providers/claude-code-hook.js';
import {
  authorizationFor,
  discardNextCredential,
  newReporterSecret,
  promoteNextCredential,
  readCredentials,
  ROTATE_AFTER_MS,
  tlsTarget,
  writeNextCredential,
  type Credential,
} from './credential.js';
import { scanAgents, startDiscovery } from './discovery.js';
import { createClosedAppTracker, createExitTracker, openUnreported, readClaudeRegistry } from './process-exit.js';
import { createIntegrationWatch, hookStates } from './integrations.js';
import { createLive, LIVE_FILE_NAME } from './live.js';
import { createNotifier, moveNotifyFiles, NOTIFY_FILE, NOTIFY_HISTORY_FILE, parseNotifySettings, readNotifySettings, type HistoryEntry, type Notifier } from './notify.js';
import { deriveSessionRef } from './session-ref.js';
import { createSender, isValidToken, parseServerUrl, post, type Connection, type DeliveryStats, type Sender } from './sender.js';
import { ACTIVITY_EVENT_TYPES, PROVIDERS, type Provider } from './event.js';
import { createSubagentLinks, createTurnTracker, INVOCATION, isModelName, SUBAGENT } from './providers/antigravity.js';
import { isOtherProvider } from './reporter-client.js';
import { changeLabel, LABELS_FILE_NAME, readLabels, serializeLabels } from './labels.js';
import { localOnlyReader } from './local-only.js';
import { createPersonalController, type PersonalController } from './personal.js';
import { dpapiProtector, type KeyProtector } from './personal-key.js';
import { MAX_TEXT_BYTES, readPersonalSettings } from './personal-settings.js';
import { readGaps, startHealth } from './health.js';
import { keptEvents, MAX_SPOOL_AGE_MS, noteLostTexts, remove as removeKept, SPOOL_DIRECTORY, STOPPED_FILE_NAME, trimFailures } from './spool.js';
import { isActivity, isBranchName, isEventId, isRepositoryLabel, validateEvent } from './validate.js';

export { REJECTION_REASONS, type Counters, type RejectionReason } from './ipc.js';

export type ReporterErrorCode =
  | 'unsupported_platform'
  | 'invalid_location'
  | 'invalid_argument'
  | 'key_store_failed'
  | 'queue_failed'
  | 'storage_failed'
  | 'already_running'
  | 'ipc_failed'
  | 'ipc_insecure'
  | 'internal_error';

export type StartFailure = {
  readonly ok: false;
  readonly error: { readonly code: ReporterErrorCode; readonly cause?: KeyStoreErrorCode | QueueErrorCode };
};

export interface ReporterOptions {
  readonly root?: string;
  /** Count agent processes and send the counts with heartbeats (Level 1, D-048). */
  readonly discoverAgents?: boolean;
  readonly platform?: NodeJS.Platform;
  /** Passed to the queue (`maxEvents`). */
  readonly maxEvents?: number;
  readonly maxConnections?: number;
  /** A connection must complete its request within this time. */
  readonly requestTimeoutMs?: number;
  readonly countersFlushMs?: number;
  /**
   * Deliver queued events to the server: with the development token (Stage 2.3), or in team mode with the
   * enrolled credential saved in the reporter directory (D-037 step 7d). Without it, events only accumulate.
   */
  readonly delivery?: DeliveryOptions | TeamDeliveryOptions;
  /** Called when `a2a.js stop` asks for a graceful stop (same proof as every request, D-039). Without it such requests are refused. */
  readonly onStopRequest?: () => void;
  /** Protects the personal history key (Level 2); Windows DPAPI unless replaced in tests. */
  readonly personalKeyProtector?: KeyProtector;
  /** The personal history viewer's port (default `VIEWER_PORT`; 0: any free port, for tests). */
  readonly personalViewerPort?: number;
  /** The token-usage receiver's port (D-061); null for none (tests). */
  readonly personalUsagePort?: number | null;
  /** Shows a desktop notification. Only the reporter program gives one, so that no test shows anything on the person's screen. */
  readonly showNotification?: (xml: string) => Promise<boolean>;
}

export interface DeliveryOptions {
  /** `http://` with a loopback host only (`parseServerUrl`). */
  readonly serverUrl: string;
  /** The server's development token. Kept in memory only. */
  readonly token: string;
  readonly batchSize?: number;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
}

/** Team mode: send with the credential saved by `enroll-main.js` (`credential.ts`); idle until there is one. */
export interface TeamDeliveryOptions {
  readonly team: true;
  readonly batchSize?: number;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
  /** Rotate a secret older than this (default 30 days). */
  readonly rotateAfterMs?: number;
  /** How often to check whether rotation is due (default 1 hour). */
  readonly rotationCheckMs?: number;
}

/** Team mode credential state, saved in `delivery.json`: never the credential itself. */
export type CredentialState = 'not_enrolled' | 'enrolled' | 'refused';

export const DELIVERY_FILE_NAME = 'delivery.json';
/** References of the Claude Code sessions A2A has events of, so that an open one without any is noticed (D-087). */
export const KNOWN_SESSIONS_FILE_NAME = 'known-sessions.json';
const MAX_KNOWN_SESSIONS = 1_000;
/** Random installation UUID sent with heartbeats and batches (D-033); created once, kept across restarts. */
export const REPORTER_ID_FILE_NAME = 'reporter-id';
const DELIVERY_VERSION = 1;

export interface Reporter {
  readonly pipePath: string;
  counters(): Counters;
  /** Delivery statistics of this run, or `undefined` when delivery is not configured. */
  deliveryStats(): DeliveryStats | undefined;
  /**
   * Stops delivery (a running request gets up to 1 s), stops accepting connections, lets open ones finish
   * (up to 1 s), saves counters and delivery statistics, removes the secret.
   */
  close(): Promise<void>;
}

export const DEFAULT_MAX_CONNECTIONS = 64;
export const DEFAULT_REQUEST_TIMEOUT_MS = 2_000;
export const DEFAULT_COUNTERS_FLUSH_MS = 1_000;
const SHUTDOWN_GRACE_MS = 1_000;
const MAX_COUNTERS_FILE_BYTES = 4_096;
const COUNTERS_VERSION = 1;
const STAGING_PREFIX = '.reporter.staging-';

const HELLO_KEYS = ['v', 'type', 'nonce'] as const;
const EVENT_KEYS = ['v', 'type', 'proof', 'hook_event_name', 'session_id'] as const;
const STATUS_KEYS = ['v', 'type', 'proof'] as const;
/** A prompt or final message for personal history (Level 2, D-053); `provider` and `turn` are optional. */
const CONTENT_KEYS = ['v', 'type', 'proof', 'hook_event_name', 'session_id', 'at', 'text_b64', 'truncated'] as const;
const PERSONAL_KEYS = ['v', 'type', 'proof', 'action'] as const;
/** An event may also name its provider (Codex, checkpoint 6) and carry labels (D-040). */
const REQUEST_KEYS = [...EVENT_KEYS, 'provider', 'repository', 'branch', 'activity', 'model', 'event_id', 'child_id', 'turn', 'at', 'text_b64', 'truncated', 'action'] as const;
/** An event a hook kept for later (`spool.ts`). */
const KEPT_KEYS = ['v', 'event_id', 'at', 'hook_event_name', 'session_id', 'provider', 'repository', 'branch', 'activity', 'model'] as const;
const DRAIN_SLICE = 20;
const DRAIN_POLL_MS = 5_000;
/** An event kept for longer than this is history: it raises no notification and changes nothing that shows the present. */
const LATE_MS = 2 * 60_000;
/** Event IDs remembered to recognise a repeat of an event whose answer the hook never got. */
const REMEMBERED_IDS = 4_096;
/** When all connections are taken, one this old that still has not made its request gives way (a hook needs milliseconds). */
const IDLE_MS = 250;
const CONTENT_EVENTS: Readonly<Record<string, 'prompt' | 'response'>> = { UserPromptSubmit: 'prompt', Stop: 'response' };
const TURN_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const BASE64_TEXT = /^[A-Za-z0-9+/]*={0,2}$/;
/** A hook's own observation time is used if it is this close to the reporter's clock. */
const MAX_CONTENT_SKEW_MS = 10 * 60 * 1000;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** Starts the reporter. Never throws; nothing is left listening if it fails. */
export async function startReporter(options: ReporterOptions = {}): Promise<{ readonly ok: true; readonly reporter: Reporter } | StartFailure> {
  let service: ReturnType<typeof createService> | undefined;
  try {
    const platform = options.platform ?? process.platform;
    const protection = protectionFor(platform);
    if (protection === undefined) {
      return fail('unsupported_platform');
    }
    const root = options.root ?? defaultKeyStoreRoot();
    if (root === undefined || !isAbsolute(root)) {
      return fail('invalid_location');
    }
    const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const countersFlushMs = options.countersFlushMs ?? DEFAULT_COUNTERS_FLUSH_MS;
    if (
      // The start-up DACL check itself needs two connections.
      !isIntegerIn(maxConnections, 4, 1_024) ||
      !isIntegerIn(requestTimeoutMs, 10, 60_000) ||
      !isIntegerIn(countersFlushMs, 10, 60_000)
    ) {
      return fail('invalid_argument');
    }
    const team = options.delivery !== undefined && 'team' in options.delivery ? options.delivery : undefined;
    const delivery = options.delivery !== undefined && !('team' in options.delivery) ? options.delivery : undefined;
    const target = delivery === undefined ? undefined : parseServerUrl(delivery.serverUrl);
    if (delivery !== undefined && (target === undefined || !isValidToken(delivery.token))) {
      return fail('invalid_argument');
    }

    const keyResult = loadOrCreateSessionKey({ root, platform });
    if (!keyResult.ok) {
      return fail('key_store_failed', keyResult.error.code);
    }
    const queueResult = openEventQueue(
      options.maxEvents === undefined ? { root, platform } : { root, platform, maxEvents: options.maxEvents },
    );
    if (!queueResult.ok) {
      return fail(queueResult.error.code === 'invalid_argument' ? 'invalid_argument' : 'queue_failed', queueResult.error.code);
    }

    const directory = join(root, REPORTER_DIRECTORY_NAME);
    const countersPath = join(directory, COUNTERS_FILE_NAME);
    const secretPath = join(directory, SECRET_FILE_NAME);
    if (!openReporterDirectory(root, directory, protection)) {
      return fail('storage_failed');
    }

    const pipeName = pipeNameFor(root);
    const secret = randomBytes(SECRET_BYTES);
    let sender: Sender | undefined;
    // Sessions whose agent process exits without reporting an end (D-051); with discovery only.
    const exits = options.discoverAgents === true ? createExitTracker() : undefined;
    const known = readKnownSessions(directory);
    let knownChanged = false;
    const know = (sessionRef: string) => {
      if (known.has(sessionRef)) return;
      known.add(sessionRef);
      if (known.size > MAX_KNOWN_SESSIONS) known.delete(known.values().next().value as string);
      knownChanged = true;
    };
    const saveKnown = () => {
      if (knownChanged) knownChanged = !writeAtomically(directory, KNOWN_SESSIONS_FILE_NAME, `${JSON.stringify([...known])}\n`);
    };
    const localOnly = localOnlyReader(directory);
    const antigravityOpen = createClosedAppTracker();
    const subagents = createSubagentLinks();
    // Desktop notifications (D-062): off until the person turns them on; settings re-read at each notification.
    const notifier = createNotifier({
      settings: () => readNotifySettings(root),
      show: options.showNotification ?? (async () => false),
      // No link: a click would open a browser tab, and the dashboard lives in the A2A window (D-094).
      forward: (note) => personal.notify(note),
      history: {
        read: () => {
          try {
            const parsed: unknown = JSON.parse(readFileSync(join(directory, NOTIFY_HISTORY_FILE), 'utf8'));
            return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
          } catch {
            return [];
          }
        },
        write: (entries) => void writeAtomically(directory, NOTIFY_HISTORY_FILE, `${JSON.stringify(entries)}\n`),
      },
    });
    // For the desktop app's tray (D-075).
    const live = createLive((board) => void writeAtomically(directory, LIVE_FILE_NAME, `${JSON.stringify(board)}\n`));
    const notifyTimer = setInterval(() => {
      notifier.tick();
      live.tick();
      const stats = sender?.stats();
      if (stats !== undefined) notifier.delivery(stats.consecutive_failures, true);
    }, 60_000);
    notifyTimer.unref();
    // Budgets (D-079): summed over at most a month of the person's own history, so less often.
    const budgetTimer = setInterval(() => {
      for (const alert of personal.budgetAlerts()) notifier.budget(alert);
    }, 5 * 60_000);
    budgetTimer.unref();
    // Personal history (Level 2): opened below only if the person turned it on.
    const lastEvents: Partial<Record<Provider, number>> = readLastEvents(directory);
    const personal = createPersonalController({
      root,
      protection,
      protector: options.personalKeyProtector ?? dpapiProtector,
      write: writeAtomically,
      lastEvents: () => readLastEvents(directory),
      onOpened: (problem) => {
        health.history(problem);
        notifier.recording(problem === undefined);
      },
      onLost: (texts) => noteLostTexts(directory, texts),
      notifications: {
        read: () => readNotifySettings(root),
        save: (value) => {
          const parsed = parseNotifySettings(value);
          return parsed !== undefined && writeAtomically(directory, NOTIFY_FILE, `${JSON.stringify(parsed, null, 2)}\n`);
        },
        history: () => notifier.history(),
      },
      access: {
        gaps: () => readGaps(directory),
        labels: {
          list: () => readLabels(root),
          change: (folder, to) => {
            const labels = readLabels(root);
            if (labels === undefined) throw new Error('the labels file cannot be read; it was left unchanged');
            if (!writeAtomically(directory, LABELS_FILE_NAME, serializeLabels(changeLabel(labels, folder, to)))) throw new Error('the labels could not be stored');
          },
          shared: () => !localOnlyReader(directory)() && (delivery !== undefined || (team !== undefined && readCredentials(directory).current !== undefined)),
        },
      },
      // Usage telemetry names provider session IDs; the same key as the hooks gives the same conversation (D-061).
      sessionRef: (provider, sessionId) => {
        const derived = deriveSessionRef(keyResult.key, provider, provider === 'antigravity' ? subagents.rootOf(sessionId) : sessionId);
        return derived.ok ? derived.sessionRef : undefined;
      },
      ...(options.personalUsagePort === undefined ? {} : { usagePort: options.personalUsagePort }),
      // The team dashboard's address for the viewer's link back: the configured server, or the enrolled one.
      dashboardUrl: () => {
        const url = delivery?.serverUrl ?? (team === undefined ? undefined : readCredentials(directory).current?.server_url);
        try {
          return url === undefined ? undefined : `${new URL(url).origin}/`;
        } catch {
          return undefined;
        }
      },
      ...(options.personalViewerPort === undefined ? {} : { viewerPort: options.personalViewerPort }),
    });
    service = createService({
      personal,
      subagents,
      notifier: {
        ...notifier,
        event: (input) => {
          notifier.event(input);
          live.event(input.provider, input.sessionRef, input.type, input.project);
        },
      },
      key: keyResult.key,
      queue: queueResult.queue,
      localOnly,
      secret,
      maxConnections,
      requestTimeoutMs,
      countersFlushMs,
      saveCounters: (counters) => writeAtomically(directory, COUNTERS_FILE_NAME, serializeCounters(counters)),
      removeSecret: () => removeFile(secretPath),
      onEnqueued: () => sender?.notify(),
      onStop: options.onStopRequest,
      onProviderEvent: (provider) => {
        // When each provider's hooks last delivered (EXP-4.34): `a2a.js status` tells hooks that never run (untrusted
        // Codex hooks) from quiet ones. Written at most once a minute per provider.
        const now = Date.now();
        if (now - (lastEvents[provider] ?? 0) < 60_000) return;
        lastEvents[provider] = now;
        writeAtomically(directory, LAST_EVENTS_FILE_NAME, `${JSON.stringify(Object.fromEntries(Object.entries(lastEvents).map(([k, v]) => [k, new Date(v).toISOString()])))}\n`);
      },
      onStored: (provider, sessionRef) => {
        if (exits !== undefined && provider === 'claude-code') know(sessionRef);
      },
      onSessionEvent: (provider, sessionId, eventType) => {
        if (provider === 'antigravity') antigravityOpen.saw(sessionId);
        if (exits === undefined || provider !== 'claude-code') return;
        if (eventType === 'session_end') exits.ended(sessionId);
        else exits.saw(sessionId);
      },
    });

    // Holding the pipe makes this the only reporter for the root, so its files can be written from here on.
    const listened = await service.listen(pipePathFor(root));
    if (listened !== 'ok') {
      return fail(listened === 'EADDRINUSE' ? 'already_running' : 'ipc_failed');
    }
    // Restrict the pipe first: the default DACL applies only for the time PowerShell takes to start (F2).
    if (!(await protection.restrictPipe(pipeName))) {
      await service.close();
      return fail('ipc_insecure');
    }
    removeFile(secretPath); // a crashed run's secret; clients get `unavailable` until the new one exists
    const loaded = loadCounters(countersPath);
    const reporterIdPath = join(directory, REPORTER_ID_FILE_NAME);
    const reporterId = loadOrCreateReporterId(directory);
    if (
      loaded === undefined ||
      reporterId === undefined ||
      !writeAtomically(directory, COUNTERS_FILE_NAME, serializeCounters(loaded)) ||
      // The directory and its contents must be owner-only before the secret is written into it.
      protection.verifyAll(directory, [countersPath, reporterIdPath]) !== 'ok'
    ) {
      await service.close();
      return fail('storage_failed');
    }
    if (
      !writeAtomically(directory, SECRET_FILE_NAME, `${secret.toString('hex')}\n`) ||
      protection.verifyAll(directory, [countersPath, reporterIdPath, secretPath]) !== 'ok'
    ) {
      await service.close();
      return fail('storage_failed');
    }
    service.markReady(loaded);
    try {
      rmSync(join(directory, STOPPED_FILE_NAME), { force: true }); // however it was started, monitoring is on again (D-085)
      mkdirSync(join(directory, SPOOL_DIRECTORY), { recursive: true }); // inherits this folder's owner-only access
    } catch {
      // Without it hooks record a lost event instead of keeping it.
    }
    moveNotifyFiles(root);
    trimFailures(directory);
    const health = startHealth(directory, (name, content) => writeAtomically(directory, name, content));
    let drainTimer: NodeJS.Timeout | undefined;
    const ready = service;
    let ended = false;
    let drained = false;
    const drain = () => {
      if (ended) return;
      const items = keptEvents(directory, DRAIN_SLICE);
      let retry = false;
      for (const { path, content } of items) {
        retry = content !== undefined && ready.recover(content) === 'later';
        if (retry) break; // no room for it now: it stays where it is
        removeKept(path);
      }
      drained ||= items.length === 0;
      // In small slices, so that live hooks are answered in between.
      drainTimer = setTimeout(drain, items.length === DRAIN_SLICE && !retry ? 20 : DRAIN_POLL_MS);
      drainTimer.unref();
    };
    const historyOpened = readPersonalSettings(root)?.enabled === false ? Promise.resolve() : personal.reload(); // also with unreadable settings: it says so
    // The history first (Windows unlocks its key): otherwise its part of a kept event would be missing.
    void historyOpened.then(drain, drain);
    live.tick(); // replaces what an earlier run left

    let saveTimer: NodeJS.Timeout | undefined;
    // Agent process counts for heartbeats (D-048), only when asked for (the long-running reporter, never tests by default).
    const discovery =
      options.discoverAgents === true && (delivery !== undefined || team !== undefined)
        ? startDiscovery(60_000, scanAgents, Date.now, (pids, counts) => {
            const left = [
              ...(exits?.scan(readClaudeRegistry(), pids) ?? []).map((id) => ['claude-code', id] as const),
              ...(counts === undefined ? [] : antigravityOpen.scan(counts.antigravity)).map((id) => ['antigravity', id] as const),
            ];
            for (const [provider, sessionId] of left) {
              const ref = deriveSessionRef(keyResult.key, provider, sessionId);
              if (!ref.ok) continue;
              live.event(provider, ref.sessionRef, 'agent_exit', undefined);
              const event = validateEvent({ schema_version: 1, event_id: randomUUID(), provider, session_ref: ref.sessionRef, event_type: 'agent_exit', observed_at: new Date().toISOString() });
              if (event.ok && queueResult.queue.enqueue(event.event).ok) sender?.notify();
            }
            // Claude Code sessions that were open before A2A could see them (D-087): their start, at the time it happened. Not
            // before the events the hooks kept are in, and only while A2A's hooks are installed for every session of this user.
            const refOf = (sessionId: string) => {
              const ref = deriveSessionRef(keyResult.key, 'claude-code', sessionId);
              return ref.ok ? ref.sessionRef : undefined;
            };
            const open = drained && !localOnly() ? openUnreported(readClaudeRegistry(), pids, (id) => known.has(refOf(id) ?? ''), Date.now()) : [];
            if (open.length > 0 && hookStates(root).claude_code === 'installed') {
              for (const { sessionId, startedAt } of open) {
                const event = validateEvent({ schema_version: 1, event_id: randomUUID(), provider: 'claude-code', session_ref: refOf(sessionId), event_type: 'session_start', observed_at: new Date(startedAt).toISOString() });
                if (!event.ok || !queueResult.queue.enqueue(event.event).ok) continue;
                know(event.event.session_ref);
                exits?.saw(sessionId);
                sender?.notify();
              }
            }
            saveKnown();
          })
        : undefined;
    // Which agents are connected, for the dashboard's Settings (D-056); with discovery only (the long-running reporter).
    const integrations = discovery === undefined ? undefined : createIntegrationWatch(root);
    const credentials = team === undefined ? undefined : teamCredentials(directory, team);
    const saveDelivery = () => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (sender !== undefined) {
        const credential = credentials === undefined ? {} : { credential: credentials.state() };
        writeAtomically(directory, DELIVERY_FILE_NAME, `${JSON.stringify({ delivery_version: DELIVERY_VERSION, ...credential, ...sender.stats() })}\n`);
      }
    };
    if (delivery !== undefined && target !== undefined) {
      try {
        sender = createSender({
          queue: queueResult.queue,
          target,
          token: delivery.token,
          reporterId,
          ...(discovery === undefined ? {} : { processes: () => discovery?.latest(), integrations: () => integrations?.latest() }),
          ...pick(delivery, ['batchSize', 'requestTimeoutMs', 'pollIntervalMs', 'baseDelayMs', 'maxDelayMs', 'heartbeatIntervalMs']),
          onStats: () => {
            saveTimer ??= setTimeout(saveDelivery, countersFlushMs);
          },
        });
      } catch {
        await service.close();
        return fail('invalid_argument');
      }
      saveDelivery();
      sender.start();
    }
    if (team !== undefined && credentials !== undefined) {
      try {
        sender = createSender({
          queue: queueResult.queue,
          connection: credentials.connection,
          onAuthorization: (verdict, connection) => {
            credentials.verdict(verdict, connection.token);
            saveTimer ??= setTimeout(saveDelivery, countersFlushMs);
          },
          reporterId,
          ...(discovery === undefined ? {} : { processes: () => discovery?.latest(), integrations: () => integrations?.latest() }),
          ...pick(team, ['batchSize', 'requestTimeoutMs', 'pollIntervalMs', 'baseDelayMs', 'maxDelayMs', 'heartbeatIntervalMs']),
          onStats: () => {
            saveTimer ??= setTimeout(saveDelivery, countersFlushMs);
          },
        });
      } catch {
        await service.close();
        return fail('invalid_argument');
      }
      saveDelivery();
      sender.start();
      credentials.startRotation();
    }
    const running = service;
    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        clearInterval(notifyTimer);
        clearInterval(budgetTimer);
        ended = true;
        clearTimeout(drainTimer);
        saveKnown();
        health.stop();
        live.stop();
        removeFile(join(directory, LIVE_FILE_NAME));
        discovery?.stop();
        integrations?.stop();
        await credentials?.stop();
        await sender?.stop();
        await running.close();
        await personal.close();
        saveDelivery();
      })().catch(() => undefined);
      return closing;
    };
    return {
      ok: true,
      reporter: { pipePath: pipePathFor(root), counters: service.counters, deliveryStats: () => sender?.stats(), close },
    };
  } catch {
    await service?.close();
    return fail('internal_error');
  }
}

/** Never throws: without the file every open session counts as new, which only repeats its start. */
function readKnownSessions(directory: string): Set<string> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(directory, KNOWN_SESSIONS_FILE_NAME), 'utf8'));
    return new Set(Array.isArray(value) ? value.filter((ref) => typeof ref === 'string').slice(-MAX_KNOWN_SESSIONS) : []);
  } catch {
    return new Set();
  }
}

/**
 * The team-mode credential as the sender uses it (D-037 step 7d): `credential`, or the pending
 * `credential.next` when the current one is refused or missing (promoted once the server accepts it), and a
 * rotation every `rotateAfterMs` with a secret written to `credential.next` before the server is asked.
 */
function teamCredentials(directory: string, options: TeamDeliveryOptions) {
  const rotateAfterMs = options.rotateAfterMs ?? ROTATE_AFTER_MS;
  const rotationCheckMs = options.rotationCheckMs ?? 60 * 60 * 1000;
  let useNext = false;
  let state: CredentialState = 'not_enrolled';
  /** The credential the server accepted last. */
  let accepted: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let rotating: Promise<void> | undefined;
  const stopper = new AbortController();

  async function rotate(): Promise<void> {
    const { current, next } = readCredentials(directory);
    if (current === undefined || state !== 'enrolled') return;
    if (next === undefined && Date.now() - Date.parse(current.saved_at) < rotateAfterMs) return;
    const pendingRotation = next !== undefined && next.reporter_id === current.reporter_id && next.server_url === current.server_url;
    if (next !== undefined && !pendingRotation) return; // an enrollment elsewhere is in progress: leave it alone
    // A pending secret from an interrupted rotation is offered again (the server accepts the same one twice).
    const fresh: Credential = pendingRotation ? next : { ...current, secret: newReporterSecret(), saved_at: new Date().toISOString() };
    if (fresh !== next && !writeNextCredential(directory, fresh)) return;
    const tls = tlsTarget(current);
    const response = await post({ address: tls.host, port: tls.port, tls: { ca: tls.ca } }, authorizationFor(current), '/v1/reporter/rotate', Buffer.from(JSON.stringify({ secret: fresh.secret }), 'utf8'), 10_000, stopper.signal);
    if (response.ok && response.status === 200) promoteNextCredential(directory);
    else if (response.ok && response.status === 400) discardNextCredential(directory);
    // Otherwise the next secret stays pending: tried when the current one is refused, offered again next time.
  }

  return {
    state: () => state,
    connection(): Connection | undefined {
      const { current, next } = readCredentials(directory);
      const chosen = (useNext && next !== undefined) || current === undefined ? next : current;
      if (chosen === undefined) {
        state = 'not_enrolled';
        return undefined;
      }
      const tls = tlsTarget(chosen);
      const token = authorizationFor(chosen);
      return { target: { address: tls.host, port: tls.port, tls: { ca: tls.ca } }, token, deliverFrom: chosen.deliver_from ?? undefined, confirmed: token === accepted };
    },
    /** The server's verdict on the credential sent as `token`. */
    verdict(verdict: 'accepted' | 'unauthorized', token: string) {
      const { current, next } = readCredentials(directory);
      const wasNext = next !== undefined && token === authorizationFor(next) && (current === undefined || token !== authorizationFor(current));
      if (verdict === 'accepted') {
        accepted = token;
        if (wasNext) promoteNextCredential(directory);
        if (wasNext || (current !== undefined && token === authorizationFor(current))) useNext = false;
        state = 'enrolled';
      } else {
        accepted = undefined;
        state = 'refused';
        // Try the other secret next time, if there is one (an interrupted enrollment or rotation).
        useNext = !wasNext && next !== undefined;
      }
    },
    startRotation() {
      const tick = () => {
        rotating = rotate()
          .catch(() => {})
          .then(() => {
            rotating = undefined;
            if (!stopper.signal.aborted) timer = setTimeout(tick, rotationCheckMs);
          });
      };
      timer = setTimeout(tick, Math.min(rotationCheckMs, 60_000));
    },
    async stop() {
      clearTimeout(timer);
      stopper.abort();
      await rotating;
    },
  };
}

interface ServiceOptions {
  readonly key: KeyObject;
  readonly queue: EventQueue;
  readonly secret: Buffer;
  readonly maxConnections: number;
  readonly requestTimeoutMs: number;
  readonly countersFlushMs: number;
  readonly saveCounters: (counters: Counters) => boolean;
  readonly removeSecret: () => void;
  /** Called after a new event was stored in the queue. */
  readonly onEnqueued: () => void;
  /** Local-only use (D-066): events are accepted but not kept for delivery to a server. */
  readonly localOnly?: () => boolean;
  /** A hook event of this provider was stored. */
  readonly onProviderEvent?: (provider: Provider) => void;
  /** A hook event of this session was stored (exit tracking, D-051). The session ID never leaves this process. */
  readonly onSessionEvent?: (provider: Provider, sessionId: string, eventType: string) => void;
  /** An event of this session is stored, also one that was kept for later. */
  readonly onStored?: (provider: Provider, sessionRef: string) => void;
  /** Antigravity's subagents and their main conversations (D-089). */
  readonly subagents?: ReturnType<typeof createSubagentLinks>;
  /** A client that holds the run's secret asked this process to stop; without it such requests are refused. */
  readonly onStop?: (() => void) | undefined;
  /** Personal history (Level 2); content requests are refused while it is not open. */
  readonly personal?: PersonalController | undefined;
  /** Desktop notifications (D-062); fed each stored event after the hook has its answer. */
  readonly notifier?: Notifier | undefined;
}

function createService(options: ServiceOptions) {
  const initial = emptyCounters(0);
  const counts = { ...initial, rejected: { ...initial.rejected } as Record<RejectionReason, number> };
  let state: 'starting' | 'ready' | 'closing' = 'starting';
  let flushTimer: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  const sockets = new Set<net.Socket>();
  /** Connections that have not made their request yet, oldest first. */
  const open = new Map<net.Socket, { readonly since: number; spoke: boolean }>();
  const seenIds = new Set<string>();
  const turns = createTurnTracker();
  const providerOf = (request: Readonly<Record<string, unknown>>): Provider => (isOtherProvider(request['provider']) ? request['provider'] : 'claude-code');

  const snapshot = (): Counters => ({ ...counts, rejected: { ...counts.rejected } });
  const flush = () => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    options.saveCounters(snapshot()); // a failed save is retried with the next change or at shutdown
  };
  const changed = () => {
    flushTimer ??= setTimeout(flush, options.countersFlushMs);
  };
  const increment = (name: 'accepted' | 'duplicate' | RejectionReason) => {
    if (name === 'accepted' || name === 'duplicate') {
      counts[name] = saturatingIncrement(counts[name]);
    } else {
      counts.rejected[name] = saturatingIncrement(counts.rejected[name]);
    }
    changed();
  };

  const server = net.createServer({ allowHalfOpen: false });
  server.on('connection', (socket) => {
    // Connections that say nothing must not keep hooks out (PR-13).
    if (open.size >= options.maxConnections) {
      if (state === 'ready') increment('connection_limit');
      const idle = [...open].find(([, c]) => !c.spoke) ?? [...open].find(([, c]) => Date.now() - c.since > IDLE_MS);
      (idle?.[0] ?? socket).destroy();
      if (idle === undefined) return;
      open.delete(idle[0]);
    }
    open.set(socket, { since: Date.now(), spoke: false });
    handleConnection(socket);
  });
  server.on('error', () => {
    // Listening errors are reported by `listen`; later server errors leave existing state untouched.
  });

  /**
   * Validates one event's fields and stores it; the reason if it is refused. `after` is the work that must not delay the
   * hook's answer (review F-2). A `late` event happened while the reporter was away (D-085): it takes its place in the
   * history at its own time, and changes nothing that is about now.
   */
  function accept(request: Readonly<Record<string, unknown>>, at: Date, late: boolean): RejectionReason | { readonly duplicate: boolean; readonly after?: () => void } {
    const { repository, branch, activity, model, event_id: eventId, child_id: childId } = request;
    const provider = providerOf(request);
    if (childId !== undefined || request['hook_event_name'] === SUBAGENT) {
      // Not an event: only which conversation a subagent's token usage belongs to (D-089).
      const linked = provider === 'antigravity' && request['hook_event_name'] === SUBAGENT && options.subagents?.link(childId, request['session_id']) === true;
      return linked ? { duplicate: true } : 'invalid_metadata';
    }
    const sessionId = typeof request['session_id'] === 'string' ? request['session_id'].toLowerCase() : '';
    if (
      (model !== undefined && (provider !== 'antigravity' || !isModelName(model))) ||
      (repository !== undefined && !isRepositoryLabel(repository)) ||
      (branch !== undefined && !isBranchName(branch)) ||
      (activity !== undefined && !isActivity(activity)) ||
      (eventId !== undefined && !isEventId(eventId))
    ) {
      return 'invalid_metadata';
    }
    if (eventId !== undefined && seenIds.has(eventId)) {
      increment('duplicate');
      return { duplicate: true };
    }
    const labels = { ...(repository === undefined ? {} : { repository }), ...(branch === undefined ? {} : { branch }) };
    let hookEvent = request['hook_event_name'];
    if (provider === 'antigravity' && hookEvent === INVOCATION) {
      // A model call within a turn is not an event; one after the turn ended opens the next turn (D-073).
      if (!turns.opensTurn(sessionId)) return { duplicate: true };
      hookEvent = 'UserPromptSubmit';
    }
    const normalized = normalizeClaudeCodeHookInput(JSON.stringify({ hook_event_name: hookEvent, session_id: request['session_id'] }), options.key, at, provider, labels);
    if (!normalized.ok) {
      const code = normalized.error.code;
      return code === 'unsupported_event' ? 'unsupported_event' : code === 'invalid_key' || code === 'internal_error' ? 'internal_error' : 'invalid_metadata';
    }
    // The category the hook derived (D-045) is kept on tool and permission events only, and validated again.
    const event = validateEvent({ ...normalized.event, ...(eventId === undefined ? {} : { event_id: eventId }), ...(activity !== undefined && ACTIVITY_EVENT_TYPES.includes(normalized.event.event_type) ? { activity } : {}) });
    if (!event.ok) return 'invalid_metadata';
    // Local-only use keeps nothing for a server, so the queue never fills and stops personal history (D-066).
    const stored = options.localOnly?.() === true ? { ok: true as const, duplicate: false } : options.queue.enqueue(event.event);
    if (!stored.ok) {
      const code = stored.error.code;
      return code === 'queue_full' || code === 'write_failed' ? code : 'internal_error';
    }
    if (eventId !== undefined) {
      seenIds.add(eventId);
      if (seenIds.size > REMEMBERED_IDS) seenIds.delete(seenIds.values().next().value as string);
    }
    increment(stored.duplicate ? 'duplicate' : 'accepted');
    if (provider === 'antigravity') turns.saw(sessionId, hookEvent as string);
    const { session_ref: sessionRef, event_type: type, observed_at: observed, repository: project, branch: onBranch } = event.event;
    options.onStored?.(provider, sessionRef);
    if (!late) {
      options.onProviderEvent?.(provider);
      options.onSessionEvent?.(provider, sessionId, type);
    }
    return {
      duplicate: stored.duplicate,
      after: () => {
        if (stored.duplicate) return;
        options.onEnqueued();
        if (!late) options.notifier?.event({ provider, sessionRef, type, project });
        if (options.personal?.accepts() === true) {
          options.personal.event({ provider, sessionRef, at: observed, type, ...(model === undefined ? {} : { model: model as string }), ...(activity === undefined ? {} : { activity: activity as string }), ...(project === undefined ? {} : { project }), ...(onBranch === undefined ? {} : { branch: onBranch }) });
        }
      },
    };
  }

  function handleConnection(socket: net.Socket): void {
    sockets.add(socket);
    // Connections made before the reporter is ready (e.g. the DACL check's own) are never counted.
    const counted = state === 'ready';
    let stage: 'hello' | 'request' | 'done' = 'hello';
    let clientNonce = '';
    let serverNonce = '';
    let received = false;
    const reader = createLineReader();
    const timer = setTimeout(() => reject('timeout'), options.requestTimeoutMs);

    const finish = (frame: object) => {
      stage = 'done';
      open.delete(socket);
      clearTimeout(timer);
      const bytes = encodeFrame(frame);
      if (bytes === undefined) {
        socket.end();
      } else {
        socket.end(bytes);
      }
      setTimeout(() => socket.destroy(), SHUTDOWN_GRACE_MS).unref();
    };
    const reject = (reason: RejectionReason) => {
      if (stage === 'done') {
        return;
      }
      if (counted) {
        increment(reason);
      }
      finish({ v: IPC_VERSION, type: 'result', ok: false, code: reason });
    };

    socket.on('error', () => {
      // A client that disappears is handled by 'close'.
    });
    socket.on('close', () => {
      clearTimeout(timer);
      sockets.delete(socket);
      open.delete(socket);
      // A connection that never sent a byte carried no event (the start-up DACL check's own connections are
      // delivered late, after `spawnSync` returns), so only partial requests are counted.
      if (stage !== 'done' && counted && received) {
        increment('incomplete_request');
      }
      stage = 'done';
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        if (stage === 'done') {
          return;
        }
        received = true;
        const mine = open.get(socket);
        if (mine !== undefined) mine.spoke = true;
        const lines = reader.push(chunk);
        if (lines === 'oversized') {
          reject('oversized_request');
          return;
        }
        for (const line of lines) {
          if (stage === 'hello') {
            const hello = parseFrame(line, HELLO_KEYS);
            if (hello === undefined || hello['type'] !== 'hello' || !isHex64(hello['nonce'])) {
              reject('malformed_request');
              return;
            }
            if (state !== 'ready' || !counted) {
              reject('unavailable');
              return;
            }
            clientNonce = hello['nonce'];
            serverNonce = randomBytes(32).toString('hex');
            const challenge = encodeFrame({
              v: IPC_VERSION,
              type: 'challenge',
              nonce: serverNonce,
              proof: proofFor(options.secret, 'server', clientNonce, serverNonce),
            });
            if (challenge === undefined) {
              reject('internal_error');
              return;
            }
            stage = 'request';
            if (options.personal?.accepts() === true) reader.setLimit(CONTENT_FRAME_BYTES);
            socket.write(challenge);
          } else if (stage === 'request') {
            handleRequest(line);
            return;
          } else {
            return;
          }
        }
      } catch {
        reject('internal_error');
      }
    });

    function handleRequest(line: Buffer): void {
      const request = parseFrame(line, REQUEST_KEYS);
      const keys =
        request?.['type'] === 'content'
          ? request['provider'] === undefined || isOtherProvider(request['provider'])
            ? [...CONTENT_KEYS, ...(['provider', 'turn'] as const).filter((key) => request[key] !== undefined)]
            : undefined
          : request?.['type'] === 'personal'
            ? PERSONAL_KEYS
            : request?.['type'] === 'event'
          ? (request['provider'] === undefined || isOtherProvider(request['provider'])) && (request['branch'] === undefined || request['repository'] !== undefined)
            ? [...EVENT_KEYS, ...(['provider', 'repository', 'branch', 'activity', 'model', 'event_id', 'child_id'] as const).filter((key) => request[key] !== undefined)]
            : undefined
          : request?.['type'] === 'status' || (request?.['type'] === 'stop' && options.onStop !== undefined)
            ? STATUS_KEYS
            : undefined;
      if (
        request === undefined ||
        keys === undefined ||
        Object.keys(request).length !== keys.length ||
        !keys.every((key) => Object.hasOwn(request, key))
      ) {
        reject('malformed_request');
        return;
      }
      if (!proofMatches(request['proof'], proofFor(options.secret, 'client', clientNonce, serverNonce))) {
        reject('unauthorized');
        return;
      }
      if (state !== 'ready') {
        reject('unavailable');
        return;
      }
      if (request['type'] === 'status') {
        const queueStatus = options.queue.status();
        finish({
          v: IPC_VERSION,
          type: 'status',
          counters: snapshot(),
          queued: queueStatus.ok ? queueStatus.queued : -1,
        });
        return;
      }
      if (request['type'] === 'content') {
        handleContent(request);
        return;
      }
      if (request['type'] === 'personal') {
        handlePersonal(request['action']);
        return;
      }
      if (request['type'] === 'stop') {
        finish({ v: IPC_VERSION, type: 'result', ok: true });
        setImmediate(() => options.onStop?.());
        return;
      }
      const taken = accept(request, new Date(), false);
      if (typeof taken === 'string') return reject(taken);
      finish({ v: IPC_VERSION, type: 'result', ok: true, duplicate: taken.duplicate });
      taken.after?.();
    }

    /** Personal history requests are answered without touching the Level 1 counters. */
    function answer(frame: Record<string, unknown>): void {
      finish({ v: IPC_VERSION, ...frame });
    }

    function handleContent(request: Record<string, unknown>): void {
      const personal = options.personal;
      if (personal === undefined || !personal.accepts()) return answer({ type: 'result', ok: false, code: 'unavailable' });
      const { hook_event_name: hookEventName, session_id: sessionId, turn, at, text_b64: encoded, truncated } = request;
      const kind = typeof hookEventName === 'string' ? CONTENT_EVENTS[hookEventName] : undefined;
      const now = new Date();
      const observed = typeof at === 'string' && ISO_TIME.test(at) ? Date.parse(at) : Number.NaN;
      let text: string | null = null;
      if (typeof encoded === 'string' && BASE64_TEXT.test(encoded) && encoded.length <= Math.ceil(MAX_TEXT_BYTES / 3) * 4) {
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(encoded, 'base64'));
        } catch {
          return answer({ type: 'result', ok: false, code: 'invalid_metadata' });
        }
      } else if (encoded !== null) {
        return answer({ type: 'result', ok: false, code: 'invalid_metadata' });
      }
      if (kind === undefined || typeof truncated !== 'boolean' || (turn !== undefined && (typeof turn !== 'string' || !TURN_KEY.test(turn))) || (kind === 'prompt' && text === null)) {
        return answer({ type: 'result', ok: false, code: 'invalid_metadata' });
      }
      // The session reference comes from the same normalizer as events', given only the two fields it reads.
      const provider = providerOf(request);
      // Antigravity's hooks carry no final message (D-073): what its turn end hands over is the turn's own prompt (EXP-4.58).
      const closing = provider === 'antigravity' && kind === 'response';
      if (closing && text === null) return answer({ type: 'result', ok: false, code: 'invalid_metadata' });
      const normalized = normalizeClaudeCodeHookInput(JSON.stringify({ hook_event_name: hookEventName, session_id: sessionId }), options.key, now, provider);
      if (!normalized.ok) return answer({ type: 'result', ok: false, code: 'invalid_metadata' });
      const result = personal.content({
        provider,
        sessionRef: normalized.event.session_ref,
        sessionId: String(sessionId).toLowerCase(),
        kind: closing ? 'closing_prompt' : kind,
        at: Number.isFinite(observed) && Math.abs(observed - now.getTime()) <= MAX_CONTENT_SKEW_MS ? new Date(observed).toISOString() : now.toISOString(),
        text,
        truncated,
        ...(typeof turn === 'string' ? { turnKey: turn } : {}),
      });
      if (result === 'stored' || result === 'duplicate' || result === 'held') answer({ type: 'result', ok: true, duplicate: result === 'duplicate', ...(result === 'held' ? { held: true } : {}) });
      else answer({ type: 'result', ok: false, code: result === 'off' ? 'unavailable' : 'internal_error' });
    }

    function handlePersonal(action: unknown): void {
      const personal = options.personal;
      if (personal === undefined || (action !== 'status' && action !== 'reload' && action !== 'delete_all' && action !== 'delete_everything')) return answer({ type: 'result', ok: false, code: 'malformed_request' });
      if (action === 'reload') void personal.reload(); // can take seconds (DPAPI); the caller asks for the status
      const deleted = action === 'delete_all' || action === 'delete_everything' ? personal.deleteAll(action === 'delete_everything') : true;
      answer({ type: 'personal', ok: deleted, opening: action === 'reload', ...personal.status() });
    }
  }

  return {
    /** Retries `EADDRINUSE` for up to ~1 s: a pipe name stays taken briefly after its server has closed. */
    async listen(path: string): Promise<string> {
      for (let attempt = 0; ; attempt += 1) {
        const result = await new Promise<string>((resolve) => {
          const onError = (error: unknown) => resolve(String((error as { code?: unknown } | null)?.code ?? 'error'));
          server.once('error', onError);
          server.listen(path, () => {
            server.off('error', onError);
            resolve('ok');
          });
        });
        if (result !== 'EADDRINUSE' || attempt >= 9) {
          return result;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    /**
     * Requests are served from here on. Every connection made before (possibly under the default DACL) is
     * closed, so no handle opened before the protection was verified outlives start-up; none is counted.
     */
    markReady(saved: Counters) {
      Object.assign(counts, { accepted: saved.accepted, duplicate: saved.duplicate, resets: saved.resets });
      Object.assign(counts.rejected, saved.rejected);
      for (const socket of sockets) {
        socket.destroy();
      }
      state = 'ready';
    },
    counters: snapshot,
    /** Takes in an event a hook kept while the reporter was away; `later` if there is no room for it now. */
    recover(content: Buffer): 'done' | 'later' {
      const parsed = parseHookInput(content, KEPT_KEYS);
      const kept = parsed.ok ? (parsed.value as Record<string, unknown>) : {};
      const now = Date.now();
      const at = typeof kept['at'] === 'string' && ISO_TIME.test(kept['at']) ? Date.parse(kept['at']) : Number.NaN;
      if (kept['v'] !== 1 || !isEventId(kept['event_id']) || Number.isNaN(at) || now - at > MAX_SPOOL_AGE_MS || !Object.keys(kept).every((key) => (KEPT_KEYS as readonly string[]).includes(key))) {
        increment('invalid_metadata');
        return 'done';
      }
      const result = accept(kept, new Date(Math.min(at, now)), now - at > LATE_MS);
      if (result === 'queue_full' || result === 'write_failed') return 'later';
      if (typeof result === 'string') increment(result);
      else result.after?.();
      return 'done';
    },
    close(): Promise<void> {
      closing ??= (async () => {
        // Counters are saved only by a reporter that loaded them; a failed start never overwrites them.
        const save = state === 'ready';
        state = 'closing';
        options.removeSecret();
        await new Promise<void>((resolve) => {
          const deadline = setTimeout(() => {
            for (const socket of sockets) {
              socket.destroy();
            }
          }, SHUTDOWN_GRACE_MS);
          server.close(() => {
            clearTimeout(deadline);
            resolve();
          });
          if (!server.listening) {
            clearTimeout(deadline);
            resolve();
          }
        });
        if (save) {
          flush();
        } else if (flushTimer !== undefined) {
          clearTimeout(flushTimer);
        }
      })().catch(() => undefined);
      return closing;
    },
  };
}

/** Parses one frame: bounded JSON object, no duplicate known keys, only known keys, version 1. */
function parseFrame(line: Buffer, keys: readonly string[]): Record<string, unknown> | undefined {
  const parsed = parseHookInput(line, keys);
  if (!parsed.ok) {
    return undefined;
  }
  const frame = parsed.value as Record<string, unknown>;
  const names = Object.keys(frame);
  if (!names.every((name) => keys.includes(name)) || frame['v'] !== IPC_VERSION) {
    return undefined;
  }
  if (keys === HELLO_KEYS && !HELLO_KEYS.every((key) => Object.hasOwn(frame, key))) {
    return undefined;
  }
  return frame;
}

function emptyCounters(resets: number): Counters {
  return {
    accepted: 0,
    duplicate: 0,
    resets,
    rejected: Object.fromEntries(REJECTION_REASONS.map((reason) => [reason, 0])) as Record<RejectionReason, number>,
  };
}

function serializeCounters(counters: Counters): string {
  return `${JSON.stringify({ counters_version: COUNTERS_VERSION, ...counters })}\n`;
}

/** Loads saved counters; zero counters (with `resets` + 1) if the file is not valid; `undefined` if unreadable. */
export function loadCounters(path: string): Counters | undefined {
  let content: Buffer;
  try {
    const fd = openSync(path, 'r');
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.size > MAX_COUNTERS_FILE_BYTES) {
        return emptyCounters(1);
      }
      content = Buffer.alloc(stats.size);
      const length = stats.size === 0 ? 0 : readSync(fd, content, 0, stats.size, 0);
      content = content.subarray(0, length);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? emptyCounters(0) : undefined;
  }
  return parseCounters(content) ?? emptyCounters(1);
}

function parseCounters(content: Buffer): Counters | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const expected = ['counters_version', 'accepted', 'duplicate', 'resets', 'rejected'];
  if (Object.keys(record).length !== expected.length || !expected.every((key) => Object.hasOwn(record, key))) {
    return undefined;
  }
  const rejected = record['rejected'];
  if (
    record['counters_version'] !== COUNTERS_VERSION ||
    !isCount(record['accepted']) ||
    !isCount(record['duplicate']) ||
    !isCount(record['resets']) ||
    typeof rejected !== 'object' ||
    rejected === null ||
    Array.isArray(rejected) ||
    Object.keys(rejected).length !== REJECTION_REASONS.length ||
    !REJECTION_REASONS.every((reason) => Object.hasOwn(rejected, reason) && isCount((rejected as Record<string, unknown>)[reason]))
  ) {
    return undefined;
  }
  return {
    accepted: record['accepted'],
    duplicate: record['duplicate'],
    resets: record['resets'],
    rejected: Object.fromEntries(
      REJECTION_REASONS.map((reason) => [reason, (rejected as Record<string, number>)[reason]]),
    ) as Record<RejectionReason, number>,
  };
}

/** Creates `<root>/reporter` atomically (restricted staging directory renamed into place) if it is missing. */
export function openReporterDirectory(root: string, directory: string, protection: StorageProtection): boolean {
  const existing = lstatOrMissing(directory);
  if (existing === 'missing') {
    const staging = join(root, `${STAGING_PREFIX}${randomUUID()}`);
    try {
      mkdirSync(root, { recursive: true }); // enrolling can come before the first reporter run
      mkdirSync(staging);
    } catch {
      return false;
    }
    try {
      if (!protection.restrictDirectory(staging)) {
        return false;
      }
      try {
        renameSync(staging, directory);
      } catch {
        // Another reporter created it first (Windows reports EPERM); it is verified below.
      }
    } finally {
      try {
        rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Never used again.
      }
    }
  }
  const stats = lstatOrMissing(directory);
  return stats !== 'missing' && stats !== 'inaccessible' && stats.isDirectory() && !stats.isSymbolicLink();
}

const REPORTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Reads the installation's reporter ID, creating it if it is missing or malformed. `undefined` if it cannot be written. */
export function loadOrCreateReporterId(directory: string): string | undefined {
  try {
    const text = readFileSync(join(directory, REPORTER_ID_FILE_NAME), 'utf8').trim();
    if (REPORTER_ID.test(text)) {
      return text;
    }
  } catch {
    // missing or unreadable: create a new one
  }
  const id = randomUUID();
  return writeAtomically(directory, REPORTER_ID_FILE_NAME, `${id}\n`) ? id : undefined;
}

/** Writes `content` to `<directory>/<name>` by exclusive temporary file, fsync and rename. */
export const LAST_EVENTS_FILE_NAME = 'last-events.json';

/** When each provider's hooks last delivered an event to this reporter; empty if unknown. Never throws. */
export function readLastEvents(directory: string): Partial<Record<Provider, number>> {
  try {
    const value = JSON.parse(readFileSync(join(directory, LAST_EVENTS_FILE_NAME), 'utf8')) as Record<string, unknown>;
    const result: Partial<Record<Provider, number>> = {};
    for (const provider of PROVIDERS) {
      const at = typeof value[provider] === 'string' ? Date.parse(value[provider]) : Number.NaN;
      if (Number.isFinite(at)) result[provider] = at;
    }
    return result;
  } catch {
    return {};
  }
}

export function writeAtomically(directory: string, name: string, content: string): boolean {
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    const bytes = Buffer.from(content, 'utf8');
    const fd = openSync(temporary, 'wx');
    try {
      let written = 0;
      while (written < bytes.length) {
        written += writeSync(fd, bytes, written, bytes.length - written);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temporary, join(directory, name));
        return true;
      } catch (error) {
        const code = codeOfError(error);
        if (attempt >= 4 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
          return false;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } catch {
    return false;
  } finally {
    removeFile(temporary);
  }
}

export function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Missing or already removed.
  }
}

function lstatOrMissing(path: string): Stats | 'missing' | 'inaccessible' {
  try {
    return lstatSync(path);
  } catch (error) {
    return codeOfError(error) === 'ENOENT' ? 'missing' : 'inaccessible';
  }
}

/** The defined values of `keys` in `source` (optional properties stay absent rather than `undefined`). */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const result: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result;
}

function saturatingIncrement(value: number): number {
  return value < Number.MAX_SAFE_INTEGER ? value + 1 : value;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function codeOfError(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

function fail(code: ReporterErrorCode, cause?: KeyStoreErrorCode | QueueErrorCode): StartFailure {
  return { ok: false, error: cause === undefined ? { code } : { code, cause } };
}
