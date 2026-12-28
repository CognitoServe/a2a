/**
 * Agent process discovery (Level 1, D-048). Windows only.
 *
 * Every `intervalMs` (default 60 s) one short PowerShell process asks Windows for the `claude.exe`, `codex.exe` and
 * Antigravity processes, and counts agent processes per provider:
 * - Claude Code: `claude.exe` outside the Claude desktop app's own install folder (`WindowsApps`). The desktop app
 *   runs each of its Claude Code sessions as such a process, and so does the CLI.
 * - Codex: `codex.exe` outside `WindowsApps` (the CLI, and the IDE extension's agent process), plus one for the Codex
 *   desktop app while its own `codex.exe` runs (`WindowsApps\OpenAI.Codex_*`): one process serves all of the app's threads,
 *   so threads cannot be counted from processes (EXP-4.34).
 * - Antigravity: one for the desktop app, one for the IDE, and each `agy.exe` (the CLI).
 * - A process whose parent is the same kind of agent process is a helper of that agent and is not counted.
 *
 * Only the counts leave the PowerShell process; executable paths are compared inside it and never stored,
 * logged or sent, and no command line, window title, process ID or user name is read into this reporter. A Claude
 * Code started through Node.js (`npm` install) runs as `node.exe` and is not counted (its command line would have
 * to be read). Counts are not sessions: the dashboard compares them with monitored sessions per device.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { windowsPowerShellEnv } from './key-store-windows.js';

export interface AgentCounts {
  readonly claude_code: number;
  readonly codex: number;
  /** Antigravity programs: the app, the IDE and each `agy` (one app serves every conversation in it). */
  readonly antigravity: number;
}

/** One scan: the counts (sent) and the Claude Code process IDs (never sent, D-051). */
export interface AgentScan extends AgentCounts {
  readonly claudePids: ReadonlySet<number>;
}

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$all = @(Get-CimInstance Win32_Process -Filter \"Name='claude.exe' or Name='codex.exe' or Name='agy.exe' or Name='Antigravity.exe' or Name='Antigravity IDE.exe'\" -Property ProcessId,ParentProcessId,Name,ExecutablePath)",
  "$agent = @{}",
  '$app = 0',
  // The app and the IDE run many processes each; either counts once.
  "$g = @($all | Where-Object { $_.Name -like 'Antigravity*' } | Select-Object -ExpandProperty Name -Unique).Count",
  "foreach ($p in $all) { if ($p.Name -like 'Antigravity*') { continue }; $path = [string]$p.ExecutablePath; if ($path -notlike '*\\WindowsApps\\*') { $agent[$p.ProcessId] = $p.Name.ToLowerInvariant() } elseif ($p.Name -eq 'codex.exe' -and $path -like '*\\WindowsApps\\OpenAI.Codex_*') { $app = 1 } }",
  '$c = 0; $o = $app',
  "foreach ($id in $agent.Keys) { $p = $all | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1; if ($agent[$p.ParentProcessId] -eq $agent[$id]) { continue }; if ($agent[$id] -eq 'claude.exe') { $c++ } elseif ($agent[$id] -eq 'agy.exe') { $g++ } else { $o++ } }",
  // Second line: the IDs of the Claude Code processes, for exit detection inside this reporter only (D-051).
  "$ids = @($agent.Keys | Where-Object { $agent[$_] -eq 'claude.exe' } | Select-Object -First 256) -join ' '",
  "[Console]::Out.Write(\"$c $o $g`n$ids\")",
].join('; ');

const SCAN_TIMEOUT_MS = 15_000;
/** Counts older than this are not reported: the device may be too busy to scan. */
const FRESH_MS = 3 * 60_000;

/** One scan. Resolves to undefined on any failure or unexpected output. Never rejects. */
export function scanAgents(env: NodeJS.ProcessEnv = process.env): Promise<AgentScan | undefined> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve(undefined);
      return;
    }
    let output = '';
    let child;
    try {
      const shell = join(env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      child = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { env: windowsPowerShellEnv(env), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(undefined);
      return;
    }
    const timer = setTimeout(() => child.kill(), SCAN_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      if (output.length < 4_096) output += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const match = /^(\d{1,3}) (\d{1,3}) (\d{1,3})(?:\r?\n([0-9 ]*))?$/.exec(output.trim());
      const pids = new Set((match?.[4] ?? '').split(' ').filter((p) => /^[0-9]{1,10}$/.test(p)).map(Number));
      resolve(code === 0 && match !== null ? { claude_code: Math.min(64, Number(match[1])), codex: Math.min(64, Number(match[2])), antigravity: Math.min(64, Number(match[3])), claudePids: pids } : undefined);
    });
  });
}

export interface Discovery {
  /** The latest counts, if a scan succeeded within the last 3 minutes. */
  latest(): AgentCounts | undefined;
  stop(): void;
}

/** Scans now and then every `intervalMs`, one scan at a time. */
export function startDiscovery(
  intervalMs = 60_000,
  scan: () => Promise<AgentScan | AgentCounts | undefined> = scanAgents,
  now: () => number = Date.now,
  onScan?: (claudePids: ReadonlySet<number> | undefined, counts: AgentCounts | undefined) => void,
): Discovery {
  let last: { counts: AgentCounts; at: number } | undefined;
  let running = false;
  let stopped = false;
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const result = await scan();
      if (result !== undefined) last = { counts: { claude_code: result.claude_code, codex: result.codex, antigravity: result.antigravity }, at: now() };
      onScan?.(result !== undefined && 'claudePids' in result ? result.claudePids : undefined, result);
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
