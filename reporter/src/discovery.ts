/**
 * Agent process discovery (Level 1, D-048). Windows only.
 *
 * Every `intervalMs` (default 60 s) one short PowerShell process asks Windows for the `claude.exe` and `codex.exe`
 * processes, and counts agent processes per provider:
 * - Claude Code: `claude.exe` outside the Claude desktop app's own install folder (`WindowsApps`). The desktop app
 *   runs each of its Claude Code sessions as such a process, and so does the CLI.
 * - Codex: `codex.exe` outside `WindowsApps` (the CLI, and the IDE extension's agent process).
 * - A process whose parent is the same kind of agent process is a helper of that agent and is not counted.
 *
 * Only the two counts leave the PowerShell process; executable paths are compared inside it and never stored,
 * logged or sent, and no command line, window title, process ID or user name is read into this reporter. A Claude
 * Code started through Node.js (`npm` install) runs as `node.exe` and is not counted (its command line would have
 * to be read). Counts are not sessions: the dashboard compares them with monitored sessions per device.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';

export interface AgentCounts {
  readonly claude_code: number;
  readonly codex: number;
}

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$all = @(Get-CimInstance Win32_Process -Filter \"Name='claude.exe' or Name='codex.exe'\" -Property ProcessId,ParentProcessId,Name,ExecutablePath)",
  "$agent = @{}",
  "foreach ($p in $all) { if ([string]$p.ExecutablePath -notlike '*\\WindowsApps\\*') { $agent[$p.ProcessId] = $p.Name.ToLowerInvariant() } }",
  '$c = 0; $o = 0',
  "foreach ($id in $agent.Keys) { $p = $all | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1; if ($agent[$p.ParentProcessId] -eq $agent[$id]) { continue }; if ($agent[$id] -eq 'claude.exe') { $c++ } else { $o++ } }",
  "[Console]::Out.Write(\"$c $o\")",
].join('; ');

const SCAN_TIMEOUT_MS = 15_000;
/** Counts older than this are not reported: the device may be too busy to scan. */
const FRESH_MS = 3 * 60_000;

/** One scan. Resolves to undefined on any failure or unexpected output. Never rejects. */
export function scanAgents(env: NodeJS.ProcessEnv = process.env): Promise<AgentCounts | undefined> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve(undefined);
      return;
    }
    let output = '';
    let child;
    try {
      const shell = join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      child = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(undefined);
      return;
    }
    const timer = setTimeout(() => child.kill(), SCAN_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      if (output.length < 64) output += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const match = /^(\d{1,2}) (\d{1,2})$/.exec(output.trim());
      resolve(code === 0 && match !== null ? { claude_code: Math.min(64, Number(match[1])), codex: Math.min(64, Number(match[2])) } : undefined);
    });
  });
}

export interface Discovery {
  /** The latest counts, if a scan succeeded within the last 3 minutes. */
  latest(): AgentCounts | undefined;
  stop(): void;
}

/** Scans now and then every `intervalMs`, one scan at a time. */
export function startDiscovery(intervalMs = 60_000, scan: () => Promise<AgentCounts | undefined> = scanAgents, now: () => number = Date.now): Discovery {
  let last: { counts: AgentCounts; at: number } | undefined;
  let running = false;
  let stopped = false;
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const counts = await scan();
      if (counts !== undefined) last = { counts, at: now() };
    } catch {
      // A failed scan only means no counts: discovery must never take the reporter down.
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return {
    latest: () => (last !== undefined && now() - last.at <= FRESH_MS ? last.counts : undefined),
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
