#!/usr/bin/env node
/**
 * A2A development knowledge graph (docs/GRAPHIFY.md). Development only: nothing in the reporter, server, dashboard or
 * their Docker images uses it. No dependencies beyond Node.js and the project-local Graphify (`.graphify/venv`).
 *
 *   node .claude/skills/a2a-graph/graph.mjs status            freshness; exit 0 fresh, 1 stale, 2 missing or broken
 *   node .claude/skills/a2a-graph/graph.mjs build             full rebuild from the allowlisted files
 *   node .claude/skills/a2a-graph/graph.mjs update            incremental refresh (only when something changed)
 *   node .claude/skills/a2a-graph/graph.mjs manifest          the allowlisted files that the graph indexes
 *   node .claude/skills/a2a-graph/graph.mjs q <graphify args> a Graphify query on this graph, e.g. q def startReporter
 *
 * Privacy: Graphify reads only a mirror (`.graphify/src`) holding the allowlisted source files below, never the
 * repository itself, so secrets, environment files, certificates, databases, logs, queues, personal history,
 * transcripts and build output cannot be indexed. Extraction is code-only (local tree-sitter); every LLM backend is
 * disabled and model API keys are removed from Graphify's environment; its query log is disabled.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const ROOT = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim() || process.cwd();
const HOME = join(ROOT, '.graphify');
const MIRROR = join(HOME, 'src');
const GRAPH = join(MIRROR, 'graphify-out', 'graph.json');
const STATE = join(HOME, 'state.json');
const EXE = join(HOME, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'graphify.exe' : 'graphify');
const PINNED = '0.9.132';

/** Source folders the graph covers, and the file types read there. Everything else is excluded. */
const ALLOW = ['reporter/src/', 'reporter/test/', 'server/src/', 'server/test/', 'server/migrations/', 'server/scripts/', 'dashboard/src/', 'dashboard/proxy/'];
const TYPES = /\.(ts|tsx|mts|js|mjs|sql)$/;
/** Never indexed, even inside an allowed folder. */
const DENY = /(^|\/)(node_modules|dist|graphify-out|\.git|live|fixtures?)\/|(^|\/)\.env|\.(pem|key|crt|cer|p12|pfx|db|sqlite|log|dump|jsonl)$/i;

const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();

/** Allowlisted files that exist now: tracked, plus untracked ones that .gitignore does not exclude. */
function allowedFiles() {
  return git('ls-files', '--cached', '--others', '--exclude-standard')
    .split('\n')
    .filter((file) => ALLOW.some((prefix) => file.startsWith(prefix)) && TYPES.test(file) && !DENY.test(file) && existsSync(join(ROOT, file)))
    .sort();
}

const hashOf = (file) => createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex');
const fingerprint = (files) => Object.fromEntries(files.map((file) => [file, hashOf(file)]));

/** The installed version, from the package's metadata folder (starting Python for `--version` costs ~1 s). */
function graphifyVersion() {
  if (!existsSync(EXE)) return undefined;
  for (const packages of [join(HOME, 'venv', 'Lib', 'site-packages'), ...(existsSync(join(HOME, 'venv', 'lib')) ? readdirSync(join(HOME, 'venv', 'lib')).map((python) => join(HOME, 'venv', 'lib', python, 'site-packages')) : [])]) {
    const found = existsSync(packages) ? readdirSync(packages).map((name) => /^graphifyy-(\d+\.\d+\.\d+)\.dist-info$/.exec(name)?.[1]).find(Boolean) : undefined;
    if (found !== undefined) return found;
  }
  return /(\d+\.\d+\.\d+)/.exec(spawnSync(EXE, ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[1];
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    return undefined;
  }
}

/** What differs between the state of the last build and the files now. */
function compare(state, now) {
  const before = state?.files ?? {};
  const added = Object.keys(now).filter((file) => !(file in before));
  const deleted = Object.keys(before).filter((file) => !(file in now));
  const changed = Object.keys(now).filter((file) => file in before && before[file] !== now[file]);
  return { added, deleted, changed };
}

/** The graph file parses and holds nodes. */
function graphHealth() {
  if (!existsSync(GRAPH)) return { ok: false, reason: 'no graph (run build)' };
  try {
    const graph = JSON.parse(readFileSync(GRAPH, 'utf8'));
    const nodes = graph.nodes?.length ?? 0;
    const edges = (graph.links ?? graph.edges)?.length ?? 0;
    return nodes > 0 ? { ok: true, nodes, edges } : { ok: false, reason: 'graph has no nodes (run build)' };
  } catch {
    return { ok: false, reason: 'graph file is corrupt (run build)' };
  }
}

/** Copies changed allowlisted files into the mirror and removes the ones that are gone. */
function sync(files) {
  mkdirSync(MIRROR, { recursive: true });
  const wanted = new Set(files);
  for (const file of files) {
    const target = join(MIRROR, file);
    if (existsSync(target) && statSync(target).size === statSync(join(ROOT, file)).size && readFileSync(target).equals(readFileSync(join(ROOT, file)))) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === 'graphify-out') continue;
      if (entry.isDirectory()) walk(path);
      else if (!wanted.has(relative(MIRROR, path).split(sep).join('/'))) rmSync(path);
    }
  };
  walk(MIRROR);
}

/** Graphify's environment: no LLM backend, no model API keys, no query log, no git-hook side effects. */
function env() {
  const clean = { ...process.env, GRAPHIFY_BACKEND: 'none', GRAPHIFY_QUERY_LOG_DISABLE: '1', GRAPHIFY_SKIP_HOOK: '1', PYTHONUTF8: '1' };
  for (const name of Object.keys(clean)) {
    if (/^(ANTHROPIC|OPENAI|GEMINI|GOOGLE|DEEPSEEK|MOONSHOT|KIMI|OLLAMA|AWS|AZURE|MINIMAX)_/i.test(name)) delete clean[name];
  }
  return clean;
}

function graphify(args, options = {}) {
  return spawnSync(EXE, args, { cwd: MIRROR, env: env(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
}

function saveState(files) {
  writeFileSync(STATE, `${JSON.stringify({ graphify_version: graphifyVersion(), head: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), built_at: new Date().toISOString(), files: fingerprint(files) }, null, 1)}\n`);
}

function requireGraphify() {
  const version = graphifyVersion();
  if (version === undefined) {
    console.log(`Graphify is not installed. Install (project-local): python -m venv .graphify/venv && .graphify/venv/Scripts/python -m pip install "graphifyy==${PINNED}"`);
    process.exit(2);
  }
  return version;
}

function status(quiet = false) {
  const version = graphifyVersion();
  const health = graphHealth();
  const state = readState();
  const files = allowedFiles();
  const diff = compare(state, fingerprint(files));
  const head = git('rev-parse', 'HEAD');
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const problems = [];
  if (version === undefined) problems.push('Graphify not installed');
  else if (state !== undefined && state.graphify_version !== version) problems.push(`Graphify ${version}, graph built with ${state.graphify_version} (run build)`);
  if (!health.ok) problems.push(health.reason);
  if (state === undefined) problems.push('no build state (run build)');
  const changes = diff.added.length + diff.deleted.length + diff.changed.length;
  const say = quiet ? () => {} : console.log;
  say(`Graphify: ${version ?? 'not installed'} (pinned ${PINNED})`);
  if (health.ok) say(`Graph: ${health.nodes} nodes, ${health.edges} edges, ${files.length} allowlisted files`);
  if (state !== undefined) say(`Built: ${state.built_at} at ${state.branch} ${String(state.head).slice(0, 10)}; now ${branch} ${head.slice(0, 10)}`);
  if (changes > 0) {
    say(`Changed since the build: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.deleted.length} deleted`);
    for (const file of [...diff.added, ...diff.changed, ...diff.deleted].slice(0, 8)) say(`  ${file}`);
  }
  for (const problem of problems) say(`Problem: ${problem}`);
  const verdict = problems.length > 0 ? 2 : changes > 0 ? 1 : 0;
  say(verdict === 0 ? 'Fresh.' : verdict === 1 ? 'Stale: run update, or read the changed files directly.' : 'Not usable: run build, or explore the source directly.');
  say('Limits: code only (TypeScript, JavaScript; SQL is not parsed); docs are not indexed; relationships are static and may miss dynamic calls.');
  return verdict;
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'status') process.exit(status());
else if (command === 'manifest') {
  const files = allowedFiles();
  const counts = {};
  for (const file of files) counts[ALLOW.find((prefix) => file.startsWith(prefix))] = (counts[ALLOW.find((prefix) => file.startsWith(prefix))] ?? 0) + 1;
  for (const [prefix, count] of Object.entries(counts)) console.log(`${String(count).padStart(5)}  ${prefix}`);
  console.log(`${String(files.length).padStart(5)}  total`);
  if (rest[0] === '--list') for (const file of files) console.log(file);
} else if (command === 'build' || command === 'update') {
  requireGraphify();
  const files = allowedFiles();
  const state = readState();
  const diff = compare(state, fingerprint(files));
  const full = command === 'build' || !graphHealth().ok || state === undefined || state.graphify_version !== graphifyVersion();
  if (!full && diff.added.length + diff.deleted.length + diff.changed.length === 0) {
    console.log('Fresh: nothing to update.');
    process.exit(0);
  }
  const started = Date.now();
  sync(files);
  const args = full ? ['extract', '.', '--code-only', ...(command === 'build' ? ['--force'] : [])] : ['update', '.', ...(diff.deleted.length > 0 ? ['--force'] : [])];
  const result = graphify(args, { stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) {
    console.log(`Graphify ${args[0]} failed (exit ${result.status}).\n${(result.stderr || result.stdout || '').split('\n').slice(-12).join('\n')}`);
    process.exit(1);
  }
  saveState(files);
  const health = graphHealth();
  console.log(`${full ? 'Built' : 'Updated'} in ${((Date.now() - started) / 1000).toFixed(1)} s: ${health.nodes} nodes, ${health.edges} edges from ${files.length} files.`);
} else if (command === 'q') {
  requireGraphify();
  const fresh = status(true);
  if (fresh === 2) {
    console.log('No usable graph: run build, or explore the source directly.');
    process.exit(2);
  }
  if (fresh === 1) console.error('[a2a-graph] the graph is stale: results may miss recent changes (run update).');
  const result = graphify([...rest, '--graph', GRAPH], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
} else {
  console.log('Usage: node .claude/skills/a2a-graph/graph.mjs status | build | update | manifest [--list] | q <graphify args>');
  process.exit(command === undefined ? 0 : 2);
}
