/**
 * Claude Code hooks for the local stack (D-032, D-035). To report to a team server use the reporter's `a2a.js` instead.
 *
 *   node server/dist/server/scripts/hooks.js status  [<project folder>]
 *   node server/dist/server/scripts/hooks.js install   (<project folder> | --user) [--yes]
 *   node server/dist/server/scripts/hooks.js uninstall (<project folder> | --user) [--yes]
 *
 * - A project install writes that project's `.claude/settings.local.json` (monitoring in that project only). `--user`
 *   writes the user settings: every Claude Code session of this user is then monitored. It is never implied.
 * - Without `--yes` nothing is written: the command says what it would change. Rules: `reporter/src/hook-install.ts`.
 * The hooks report to the persistent local stack (`dev-stack.js --persist`); while it is stopped they exit silently.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { changeHooks, claudeConfigDir, compareVersions, describeEnrollment, describeFile, hookSet, MIN_VERSION, providerVersion, type Target } from '../../reporter/src/hook-install.js';
import { pipePathFor } from '../../reporter/src/ipc.js';
import { HOOK } from './dev-stack.js';
import { defaultLocalRoot, reporterRoot } from './local-store.js';

export function status(project: string | undefined, dataDir: string, configDir: string, version: string | undefined): string[] {
  const set = hookSet('claude-code', dataDir, HOOK);
  const lines: string[] = [];
  lines.push(
    version === undefined
      ? 'Claude Code CLI: not found on PATH (the desktop app bundles its own)'
      : `Claude Code CLI: ${version}${compareVersions(version, MIN_VERSION['claude-code']) < 0 ? ` (older than ${MIN_VERSION['claude-code']}: not supported)` : ''}`,
  );
  const launcher = existsSync(process.execPath) && existsSync(HOOK);
  lines.push(`Hook launcher: ${launcher ? 'present' : `missing (${existsSync(HOOK) ? 'Node.js' : 'reporter build'}): installed hooks would fail`}`);
  lines.push(`Local stack: ${existsSync(pipePathFor(dataDir)) ? 'running' : 'not running (hooks exit silently; nothing is recorded)'}`);
  lines.push(`Team server: ${describeEnrollment(dataDir)}`);
  lines.push(`User settings ${join(configDir, 'settings.json')}: ${describeFile(join(configDir, 'settings.json'), set)}`);
  lines.push(`User local settings ${join(configDir, 'settings.local.json')}: ${describeFile(join(configDir, 'settings.local.json'), set)}`);
  if (project !== undefined) {
    const claude = join(resolve(project), '.claude');
    lines.push(`Project settings ${join(claude, 'settings.json')}: ${describeFile(join(claude, 'settings.json'), set)}`);
    lines.push(`Project local settings ${join(claude, 'settings.local.json')}: ${describeFile(join(claude, 'settings.local.json'), set)}`);
  }
  return lines;
}

const USAGE = 'usage: hooks.js status [<project folder>] | hooks.js <install|uninstall> (<project folder> | --user) [--yes]';

function main(): void {
  const [action, ...rest] = process.argv.slice(2);
  const dataDir = reporterRoot(defaultLocalRoot());
  const configDir = claudeConfigDir();
  if (action === 'status') {
    if (rest.length > 1 || rest.some((a) => a.startsWith('--'))) throw new Error(USAGE);
    for (const line of status(rest[0], dataDir, configDir, providerVersion('claude-code'))) process.stdout.write(`${line}\n`);
    return;
  }
  const flags = rest.filter((a) => a.startsWith('--'));
  const paths = rest.filter((a) => !a.startsWith('--'));
  const user = flags.includes('--user');
  if ((action !== 'install' && action !== 'uninstall') || flags.some((f) => f !== '--yes' && f !== '--user') || paths.length !== (user ? 0 : 1)) {
    throw new Error(USAGE);
  }
  const target: Target = user ? { kind: 'user' } : { kind: 'project', project: paths[0] as string };
  const write = flags.includes('--yes');
  const report = changeHooks(action, target, { set: hookSet('claude-code', dataDir, HOOK), configDir, write, version: action === 'install' ? providerVersion('claude-code') : undefined });
  const scope = user ? 'every Claude Code session of this user (terminal and desktop app)' : 'sessions working in this project';
  if (!report.changed) process.stdout.write(`Nothing to ${action}: ${report.file}\n`);
  else if (!report.written) {
    process.stdout.write(`Would ${action} the A2A hooks (${report.events.length} events) in ${report.file}\n`);
    if (action === 'install') process.stdout.write(`Monitored afterwards: ${scope}.\n`);
    process.stdout.write('Nothing was written. Run again with --yes to do it.\n');
  } else {
    process.stdout.write(`${action === 'install' ? 'Installed' : 'Removed'} the A2A hooks (${report.events.length} events) in ${report.file}\n`);
    if (action === 'install') process.stdout.write(`Monitored now: ${scope}. New sessions pick this up; running sessions keep their settings.\n`);
  }
  for (const note of report.notes) process.stdout.write(`Note: ${note}\n`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`a2a-hooks: ${error instanceof Error ? error.message : 'failed'}\n`);
    process.exitCode = 1;
  }
}
