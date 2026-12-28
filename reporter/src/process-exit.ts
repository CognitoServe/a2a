/**
 * Agent process exit (EXP-4.32, D-051). Claude Code only, Windows only.
 *
 * A Claude Code session closed by killing its window sends no `SessionEnd`, and its reporter keeps sending heartbeats,
 * so A2A showed it as Idle or Working for ever. Claude Code keeps a local registry of its running sessions,
 * `~/.claude/sessions/<pid>.json`, with the process ID and session ID of each (undocumented; observed on 2.1.168 CLI and
 * 2.1.354 desktop). A file can outlive a killed process, so a file alone proves nothing: an exit is reported only when
 * a session that reported through this reporter was seen in the registry with a live `claude.exe` process, and a later
 * scan no longer finds that process.
 *
 * The same registry shows sessions that were already open when monitoring started, whose start no hook reported
 * (`openUnreported`, D-087).
 *
 * Only `pid`, `sessionId` and `startedAt` are read from each file (bounded: 256 files of at most 64 KiB); nothing else in it (folder,
 * names, status) is read into memory beyond the JSON parse, kept or sent. Session IDs and process IDs stay in this
 * process; the event carries the usual pseudonymous session reference. If the registry's format changes, files that do
 * not match are ignored and no exit is reported: the session then behaves as before.
 */

import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_FILES = 256;
const MAX_FILE_BYTES = 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RegistryEntry {
  readonly pid: number;
  readonly sessionId: string;
  /** When the session's process started, if the file says so. */
  readonly startedAt?: number;
}

/** Reads `<dir>/<pid>.json` entries whose `pid` matches the file name. Never throws. */
export function readClaudeRegistry(dir: string = join(homedir(), '.claude', 'sessions')): RegistryEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => /^[0-9]{1,10}\.json$/.test(name)).slice(0, MAX_FILES);
  } catch {
    return [];
  }
  const entries: RegistryEntry[] = [];
  for (const name of names) {
    let fd: number | undefined;
    try {
      fd = openSync(join(dir, name), 'r');
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const buffer = Buffer.alloc(stat.size);
      readSync(fd, buffer, 0, stat.size, 0);
      const parsed: unknown = JSON.parse(buffer.toString('utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
      const pid = (parsed as Record<string, unknown>)['pid'];
      const sessionId = (parsed as Record<string, unknown>)['sessionId'];
      if (typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 && `${pid}.json` === name && typeof sessionId === 'string' && UUID.test(sessionId)) {
        const startedAt = (parsed as Record<string, unknown>)['startedAt'];
        entries.push({ pid, sessionId: sessionId.toLowerCase(), ...(typeof startedAt === 'number' && Number.isSafeInteger(startedAt) && startedAt > 0 ? { startedAt } : {}) });
      }
    } catch {
      // unreadable or not JSON: ignored
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return entries;
}

/** A session younger than this is left to its own hook, which may still be on its way. */
const SETTLE_MS = 60_000;

/** Sessions with a live `claude.exe` that A2A has no event of (`isKnown`), with the time they really started. */
export function openUnreported(registry: readonly RegistryEntry[], livePids: ReadonlySet<number> | undefined, isKnown: (sessionId: string) => boolean, now: number): { readonly sessionId: string; readonly startedAt: number }[] {
  if (livePids === undefined) return [];
  return registry.flatMap(({ pid, sessionId, startedAt }) => (startedAt !== undefined && now - startedAt >= SETTLE_MS && livePids.has(pid) && !isKnown(sessionId) ? [{ sessionId, startedAt }] : []));
}

/**
 * Tracks the sessions this reporter has seen. `scan` gets the registry and the live `claude.exe` process IDs (or
 * undefined when the process list is unavailable, in which case nothing is concluded) and returns the session IDs
 * whose process has exited, each once.
 */
export function createExitTracker(maxSessions = 1_000) {
  const seen = new Set<string>();
  const bound = new Map<string, number>();
  const reported = new Set<string>();
  return {
    /** A hook event of a Claude Code session arrived. */
    saw(sessionId: string): void {
      const id = sessionId.toLowerCase();
      if (seen.has(id)) return;
      if (seen.size >= maxSessions) seen.delete(seen.values().next().value as string);
      seen.add(id);
    },
    /** The session reported its own end: nothing to detect. */
    ended(sessionId: string): void {
      const id = sessionId.toLowerCase();
      seen.delete(id);
      bound.delete(id);
    },
    scan(registry: readonly RegistryEntry[], livePids: ReadonlySet<number> | undefined): string[] {
      if (livePids === undefined) return [];
      const exited: string[] = [];
      for (const [id, pid] of bound) {
        if (!livePids.has(pid)) {
          bound.delete(id);
          reported.add(`${id}:${pid}`);
          exited.push(id);
        }
      }
      for (const { pid, sessionId } of registry) {
        if (seen.has(sessionId) && livePids.has(pid) && !reported.has(`${sessionId}:${pid}`)) bound.set(sessionId, pid);
      }
      return exited;
    },
  };
}

/**
 * Antigravity (D-073): it has no session-end hook and one program serves many conversations, so the only thing that can
 * be observed is that no Antigravity program runs any more. Two scans in a row must agree, because the app replaces its
 * processes when it updates itself.
 */
export function createClosedAppTracker(maxSessions = 500) {
  const open = new Set<string>();
  let empty = 0;
  return {
    saw(sessionId: string): void {
      if (open.size >= maxSessions) open.delete(open.values().next().value as string);
      open.add(sessionId);
      empty = 0;
    },
    /** `running`: Antigravity programs found by a successful scan. Returns the conversations that were open, each once. */
    scan(running: number): string[] {
      empty = running === 0 ? empty + 1 : 0;
      if (empty < 2) return [];
      const closed = [...open];
      open.clear();
      return closed;
    },
  };
}
