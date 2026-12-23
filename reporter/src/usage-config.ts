/**
 * `a2a usage enable|disable` (D-061): points the agents' own OpenTelemetry log export at A2A's local receiver.
 *
 * Claude Code: an `env` block in the user's `~/.claude/settings.json` (Claude Code ignores these variables in project
 * settings). Codex: an `[otel]` table in `~/.codex/config.toml`, between A2A's marker lines. Prompt and tool details
 * stay off (their defaults; Codex's `log_user_prompt = false` is written explicitly). Nothing is changed when the
 * person already exports telemetry elsewhere: A2A would otherwise take it over.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { claudeConfigDir, codexConfigDir } from './hook-install.js';
import { USAGE_PORT } from './personal-usage.js';

const ENDPOINT = `http://127.0.0.1:${USAGE_PORT}/v1/logs`;

export const CLAUDE_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: ENDPOINT,
};

const BEGIN = '# >>> A2A token usage (a2a usage enable): exports usage numbers to A2A on this computer only';
const END = '# <<< A2A token usage';
export const CODEX_BLOCK = `${BEGIN}\n[otel]\nexporter = { otlp-http = { endpoint = "${ENDPOINT}", protocol = "json" } }\nlog_user_prompt = false\n${END}\n`;

export interface UsageConfigReport {
  readonly file: string;
  readonly state: 'enabled' | 'disabled' | 'conflict' | 'unreadable';
  readonly detail?: string;
}

function replaceFile(file: string, before: string | undefined, text: string): void {
  // Someone (the agent itself) may have changed the file since it was read: then leave it alone.
  const now = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (now !== before) throw new Error(`${file} changed while A2A was updating it; left unchanged, run again`);
  const staging = `${file}.a2a-${process.pid}.tmp`;
  writeFileSync(staging, text, { flag: 'wx' });
  renameSync(staging, file);
}

/** Claude Code's user settings: state, and the change when `apply` is set. */
export function claudeUsage(action: 'status' | 'enable' | 'disable', apply: boolean, env: NodeJS.ProcessEnv = process.env): UsageConfigReport {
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
  const ours = Object.entries(CLAUDE_ENV).every(([k, v]) => current[k] === v);
  const foreign = Object.keys(current).filter((k) => (k.startsWith('OTEL_') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY') && current[k] !== CLAUDE_ENV[k]);
  if (action === 'status') return { file, state: ours ? 'enabled' : foreign.length > 0 ? 'conflict' : 'disabled', ...(foreign.length > 0 ? { detail: `already sets ${foreign.join(', ')}` } : {}) };
  if (action === 'enable') {
    if (foreign.length > 0) return { file, state: 'conflict', detail: `already sets ${foreign.join(', ')}; telemetry goes elsewhere, left unchanged` };
    if (!ours && apply) replaceFile(file, before, `${JSON.stringify({ ...settings, env: { ...current, ...CLAUDE_ENV } }, null, 2)}\n`);
    return { file, state: ours || apply ? 'enabled' : 'disabled' };
  }
  const left = Object.fromEntries(Object.entries(current).filter(([k, v]) => CLAUDE_ENV[k] !== v));
  if (Object.keys(left).length !== Object.keys(current).length && apply) {
    const { env: _unused, ...rest } = settings;
    replaceFile(file, before, `${JSON.stringify(Object.keys(left).length === 0 ? rest : { ...rest, env: left }, null, 2)}\n`);
    return { file, state: 'disabled' };
  }
  return { file, state: ours && !apply ? 'enabled' : 'disabled' };
}

/** Codex's `config.toml`: state, and the change when `apply` is set. */
export function codexUsage(action: 'status' | 'enable' | 'disable', apply: boolean, env: NodeJS.ProcessEnv = process.env): UsageConfigReport {
  const file = join(codexConfigDir(env), 'config.toml');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const text = before ?? '';
  const start = text.indexOf(BEGIN);
  const end = start < 0 ? -1 : text.indexOf(END, start);
  const ours = start >= 0 && end > start;
  const outside = ours ? text.slice(0, start) + text.slice(end + END.length) : text;
  const foreign = /^\s*\[otel[\].]|^\s*otel\s*[.=]/m.test(outside);
  if (action === 'status') return { file, state: ours ? 'enabled' : foreign ? 'conflict' : 'disabled', ...(foreign ? { detail: 'already has an [otel] section' } : {}) };
  if (action === 'enable') {
    if (foreign) return { file, state: 'conflict', detail: 'already has an [otel] section; telemetry goes elsewhere, left unchanged' };
    if (!ours && apply) replaceFile(file, before, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n${CODEX_BLOCK}`);
    return { file, state: ours || apply ? 'enabled' : 'disabled' };
  }
  if (ours && apply) {
    const after = (text.slice(0, start).replace(/\n+$/, '\n') + text.slice(end + END.length).replace(/^\r?\n/, '')).replace(/^\n$/, '');
    replaceFile(file, before, after);
    return { file, state: 'disabled' };
  }
  return { file, state: ours && !apply ? 'enabled' : 'disabled' };
}
