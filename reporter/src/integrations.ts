/**
 * Which agents this device's reporter is connected to (D-056): whether A2A's hooks are installed for every session of
 * this user (or, for Codex, for every user of the computer), and the agents' installed versions. Sent with heartbeats
 * so the dashboard's Settings can show each agent's connection; only these fixed values leave the device: no path, no
 * file content, no user name.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { antigravityConfigDir, antigravityVersion } from './antigravity-app.js';
import { managedProgramDir } from './codex-managed.js';
import { claudeConfigDir, codexConfigDir, codexManagedDir, describeFile, hookSet, targetFile } from './hook-install.js';

export type HookState = 'installed' | 'managed' | 'none';

export interface Integrations {
  readonly claude_code: { readonly hooks: 'installed' | 'none'; readonly version: string | null };
  readonly codex: { readonly hooks: HookState; readonly version: string | null };
  readonly antigravity: { readonly hooks: 'installed' | 'none'; readonly version: string | null };
}

const HOOK = fileURLToPath(new URL('./hook.js', import.meta.url));
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

/** Hook installation for this reporter's data folder, read from the agents' settings files. Never throws. */
export function hookStates(root: string, env: NodeJS.ProcessEnv = process.env): { claude_code: 'installed' | 'none'; codex: HookState; antigravity: 'installed' | 'none' } {
  const installed = (file: string, set: ReturnType<typeof hookSet>) => {
    try {
      const state = describeFile(file, set);
      return state.startsWith('installed') && !state.includes('turned off');
    } catch {
      return false;
    }
  };
  const claude = installed(targetFile({ kind: 'user' }, claudeConfigDir(env), 'claude-code'), hookSet('claude-code', root, HOOK));
  const managed = installed(targetFile({ kind: 'managed' }, codexManagedDir(env), 'codex'), hookSet('codex', undefined, join(managedProgramDir(env), 'dist', 'src', 'hook.js')));
  const codex = managed ? 'managed' : installed(targetFile({ kind: 'user' }, codexConfigDir(env), 'codex'), hookSet('codex', root, HOOK)) ? 'installed' : 'none';
  const antigravity = installed(targetFile({ kind: 'user' }, antigravityConfigDir(env), 'antigravity'), hookSet('antigravity', root, HOOK));
  return { claude_code: claude ? 'installed' : 'none', codex, antigravity: antigravity ? 'installed' : 'none' };
}

/** `<cli> --version` without blocking (the reporter serves hooks meanwhile); `null` if not found. Never rejects. */
export function cliVersion(command: 'claude' | 'codex'): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      // A fixed command line (`command` is one of two literals); the shell finds .cmd launchers on PATH.
      const child = spawn(`${command} --version`, { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, DISABLE_AUTOUPDATER: '1' } });
      let out = '';
      const timer = setTimeout(() => child.kill(), 20_000);
      child.stdout.on('data', (chunk: Buffer) => {
        if (out.length < 200) out += chunk.toString('utf8');
      });
      child.on('error', () => resolve(null));
      child.on('close', () => {
        clearTimeout(timer);
        const version = /(?:^|\s)(\d+\.\d+\.\d+)/.exec(out)?.[1];
        resolve(version !== undefined && VERSION.test(version) ? version : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Current integrations; versions are refreshed at most hourly in the background. `undefined` until the first version
 * check has finished, so the dashboard never reads a missing version as a missing agent.
 */
export function createIntegrationWatch(root: string): { latest(): Integrations | undefined; stop(): void } {
  const versions: { claude_code: string | null; codex: string | null; antigravity: string | null } = { claude_code: null, codex: null, antigravity: null };
  let checked = false;
  const refresh = async () => {
    versions.claude_code = await cliVersion('claude');
    versions.codex = await cliVersion('codex');
    versions.antigravity = await antigravityVersion();
    checked = true;
  };
  void refresh();
  const timer = setInterval(() => void refresh(), 60 * 60 * 1000);
  timer.unref();
  return {
    latest() {
      if (!checked) return undefined;
      const hooks = hookStates(root);
      return { claude_code: { hooks: hooks.claude_code, version: versions.claude_code }, codex: { hooks: hooks.codex, version: versions.codex }, antigravity: { hooks: hooks.antigravity, version: versions.antigravity } };
    },
    stop: () => clearInterval(timer),
  };
}
