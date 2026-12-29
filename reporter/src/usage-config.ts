/**
 * `a2a usage enable|disable` (D-061): points the agents' own OpenTelemetry log export at A2A's local receiver.
 *
 * Claude Code: an `env` block in the user's `~/.claude/settings.json` (Claude Code ignores these variables in project
 * settings). Codex: an `[otel]` table in `~/.codex/config.toml`, between A2A's marker lines. Prompt and tool details
 * stay off (their defaults; Codex's `log_user_prompt = false` is written explicitly). Nothing is changed when the
 * person already exports telemetry elsewhere: A2A would otherwise take it over. Antigravity (D-089): six variables of the
 * Windows user, the only place it reads them from (`user-environment.ts`). The address holds the receiver's secret
 * (D-083), so reports never show it.
 */

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { claudeConfigDir, codexConfigDir, replaceSettings } from './hook-install.js';
import { USAGE_PORT } from './personal-usage.js';
import { userEnvironment } from './user-environment.js';

const endpoint = (token: string) => `http://127.0.0.1:${USAGE_PORT}/${token}/v1/logs`;
/** Any address `usage enable` ever wrote: with another secret, or none (before D-083). */
const OUR_ENDPOINT = new RegExp(`^http://127\\.0\\.0\\.1:${USAGE_PORT}(/[0-9a-f]{64})?/v1/logs$`);
const ENDPOINT_NAME = 'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT';

export const claudeEnv = (token: string): Readonly<Record<string, string>> => ({
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
  [ENDPOINT_NAME]: endpoint(token),
});

const BEGIN = '# >>> A2A token usage (a2a usage enable): exports usage numbers to A2A on this computer only';
const END = '# <<< A2A token usage';
export const codexBlock = (token: string) => `${BEGIN}\n[otel]\nexporter = { otlp-http = { endpoint = "${endpoint(token)}", protocol = "json" } }\nlog_user_prompt = false\n${END}\n`;

export interface UsageConfigReport {
  readonly file: string;
  /** `outdated`: A2A's own settings, but not with the current secret; nothing arrives until they are enabled again. */
  readonly state: 'enabled' | 'disabled' | 'outdated' | 'conflict' | 'unreadable' | 'unsupported';
  readonly detail?: string;
}

function replaceFile(file: string, before: string | undefined, text: string): void {
  // Someone (the agent itself) may have changed the file since it was read: then leave it alone.
  const now = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (now !== before) throw new Error(`${file} changed while A2A was updating it; left unchanged, run again`);
  // As for the hooks: a link stays a link, whoever made it knows why.
  if (now !== undefined && !lstatSync(file).isFile()) throw new Error(`${file} is not a regular file; left unchanged`);
  replaceSettings(file, text);
}

/** Claude Code's user settings: state, and the change when `apply` is set. */
export function claudeUsage(action: 'status' | 'enable' | 'disable', apply: boolean, token = '', env: NodeJS.ProcessEnv = process.env): UsageConfigReport {
  const file = join(claudeConfigDir(env), 'settings.json');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  let settings: Record<string, unknown> = {};
  if (before !== undefined) {
    try {
      const parsed: unknown = JSON.parse(before.replace(/^\uFEFF/, ''));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { file, state: 'unreadable', detail: 'not a JSON object' };
      settings = parsed as Record<string, unknown>;
    } catch {
      return { file, state: 'unreadable', detail: 'not valid JSON' };
    }
  }
  const current = settings['env'] !== null && typeof settings['env'] === 'object' && !Array.isArray(settings['env']) ? (settings['env'] as Record<string, unknown>) : {};
  const wanted = claudeEnv(token);
  const isOurs = (k: string) => (k === ENDPOINT_NAME ? OUR_ENDPOINT.test(String(current[k])) : current[k] === wanted[k]);
  const ours = Object.keys(wanted).every(isOurs);
  const now = !ours ? 'disabled' : current[ENDPOINT_NAME] === wanted[ENDPOINT_NAME] ? 'enabled' : 'outdated';
  const foreign = Object.keys(current).filter((k) => (k.startsWith('OTEL_') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY') && !isOurs(k));
  if (action === 'status') return { file, state: ours ? now : foreign.length > 0 ? 'conflict' : 'disabled', ...(foreign.length > 0 ? { detail: `already sets ${foreign.join(', ')}` } : {}) };
  if (action === 'enable') {
    if (foreign.length > 0) return { file, state: 'conflict', detail: `already sets ${foreign.join(', ')}; telemetry goes elsewhere, left unchanged` };
    if (now !== 'enabled' && apply) replaceFile(file, before, `${JSON.stringify({ ...settings, env: { ...current, ...wanted } }, null, 2)}\n`);
    return { file, state: apply ? 'enabled' : now };
  }
  const left = Object.fromEntries(Object.entries(current).filter(([k]) => !(k in wanted) || !isOurs(k)));
  if (Object.keys(left).length !== Object.keys(current).length && apply) {
    const { env: _unused, ...rest } = settings;
    replaceFile(file, before, `${JSON.stringify(Object.keys(left).length === 0 ? rest : { ...rest, env: left }, null, 2)}\n`);
    return { file, state: 'disabled' };
  }
  return { file, state: apply ? 'disabled' : now };
}

/** Codex's `config.toml`: state, and the change when `apply` is set. */
export function codexUsage(action: 'status' | 'enable' | 'disable', apply: boolean, token = '', env: NodeJS.ProcessEnv = process.env): UsageConfigReport {
  const file = join(codexConfigDir(env), 'config.toml');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const text = before ?? '';
  const start = text.indexOf(BEGIN);
  const end = start < 0 ? -1 : text.indexOf(END, start);
  const ours = start >= 0 && end > start;
  const block = codexBlock(token);
  const now = !ours ? 'disabled' : `${text.slice(start, end + END.length)}\n` === block ? 'enabled' : 'outdated';
  const outside = ours ? text.slice(0, start) + text.slice(end + END.length) : text;
  const foreign = /^\s*\[otel[\].]|^\s*otel\s*[.=]/m.test(outside);
  if (action === 'status') return { file, state: ours ? now : foreign ? 'conflict' : 'disabled', ...(foreign ? { detail: 'already has an [otel] section' } : {}) };
  if (action === 'enable') {
    if (foreign) return { file, state: 'conflict', detail: 'already has an [otel] section; telemetry goes elsewhere, left unchanged' };
    if (now !== 'enabled' && apply) replaceFile(file, before, ours ? text.slice(0, start) + block.trimEnd() + text.slice(end + END.length) : `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n${block}`);
    return { file, state: apply ? 'enabled' : now };
  }
  if (ours && apply) {
    const after = (text.slice(0, start).replace(/\n+$/, '\n') + text.slice(end + END.length).replace(/^\r?\n/, '')).replace(/^\n$/, '');
    replaceFile(file, before, after);
    return { file, state: 'disabled' };
  }
  return { file, state: apply ? 'disabled' : now };
}

const PREFIX = 'ANTIGRAVITY_OTEL_';
const ANTIGRAVITY_ENDPOINT_NAME = `${PREFIX}EXPORTER_OTLP_ENDPOINT`;
const OUR_ANTIGRAVITY_ENDPOINT = new RegExp(`^http://127\\.0\\.0\\.1:${USAGE_PORT}/[0-9a-f]{64}$`);

/** Antigravity's own names (not documented by Google; observed in 2.42.0 and 1.6.4, EXP-4.72). It adds `/v1/logs` itself. */
export const antigravityEnv = (token: string): Readonly<Record<string, string>> => ({
  [`${PREFIX}ENABLED`]: 'true',
  [`${PREFIX}LOGS_EXPORTER`]: 'otlp',
  [`${PREFIX}TRACES_EXPORTER`]: 'none',
  [`${PREFIX}EXPORTER_OTLP_PROTOCOL`]: 'http/json',
  [`${PREFIX}EXPORTER_OTLP_COMPRESSION`]: 'none',
  [ANTIGRAVITY_ENDPOINT_NAME]: `http://127.0.0.1:${USAGE_PORT}/${token}`,
});

/** Antigravity's variables of the Windows user: state, and the change when `apply` is set. */
export function antigravityUsage(action: 'status' | 'enable' | 'disable', apply: boolean, token = '', env: NodeJS.ProcessEnv = process.env): UsageConfigReport {
  const environment = userEnvironment(env);
  if (environment === undefined) return { file: 'user environment variables', state: 'unsupported', detail: 'A2A sets it up on Windows only' };
  const file = environment.name;
  let current: ReturnType<typeof environment.read>;
  try {
    current = environment.read(PREFIX);
  } catch (error) {
    return { file, state: 'unreadable', detail: error instanceof Error ? error.message : 'failed' };
  }
  const { user, machine } = current;
  const wanted = antigravityEnv(token);
  // Without A2A's own address, the other values are somebody else's, even where they are the same.
  const present = OUR_ANTIGRAVITY_ENDPOINT.test(user[ANTIGRAVITY_ENDPOINT_NAME] ?? '');
  const isOurs = (name: string) => present && (name === ANTIGRAVITY_ENDPOINT_NAME || user[name] === wanted[name]);
  const complete = Object.keys(wanted).every(isOurs);
  const now = !present ? 'disabled' : complete && user[ANTIGRAVITY_ENDPOINT_NAME] === wanted[ANTIGRAVITY_ENDPOINT_NAME] ? 'enabled' : 'outdated';
  const foreign = [...Object.keys(user).filter((name) => !isOurs(name)), ...Object.keys(machine).map((name) => `${name} (for every user)`)];
  if (action === 'status') return foreign.length > 0 ? { file, state: 'conflict', detail: `already sets ${foreign.join(', ')}` } : { file, state: now };
  if (action === 'enable') {
    if (foreign.length > 0) return { file, state: 'conflict', detail: `already sets ${foreign.join(', ')}; telemetry goes elsewhere, left unchanged` };
    if (now !== 'enabled' && apply) environment.change(wanted, user);
    return { file, state: apply ? 'enabled' : now };
  }
  const mine = Object.keys(wanted).filter((name) => user[name] !== undefined && isOurs(name));
  if (mine.length > 0 && apply) environment.change(Object.fromEntries(mine.map((name) => [name, null])), user);
  return { file, state: apply ? 'disabled' : now };
}

export type UsageAgent = 'claude-code' | 'codex' | 'antigravity';
/** Each agent's telemetry settings, in the order they are shown. */
export const USAGE_AGENTS: Readonly<Record<UsageAgent, typeof claudeUsage>> = { 'claude-code': claudeUsage, codex: codexUsage, antigravity: antigravityUsage };
