// Builds the app under its test identity (tauri.test.conf.json: own process name, settings and registry entries, so an
// installed A2A is not disturbed), quickly: without whole-program optimisation and with its own cache. Not for release.
// Usage: node build-test.mjs [--installer] [--version=<x.y.z>]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { withoutLocalPaths } from './build-release.mjs';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...withoutLocalPaths(process.env), CARGO_TARGET_DIR: join(desktop, 'src-tauri', 'target-test'), CARGO_PROFILE_RELEASE_LTO: 'off', CARGO_PROFILE_RELEASE_CODEGEN_UNITS: '16', CARGO_PROFILE_RELEASE_OPT_LEVEL: '0' };
const version = process.argv.find((a) => a.startsWith('--version='))?.slice(10);
const config = join(desktop, 'src-tauri', 'target-test', 'test.conf.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(join(desktop, 'src-tauri', 'tauri.test.conf.json'), 'utf8')), ...(version ? { version } : {}) }));
const result = spawnSync('npx', ['tauri', 'build', ...(process.argv.includes('--installer') ? [] : ['--no-bundle']), '--config', config], { cwd: desktop, env, stdio: 'inherit', shell: true });
process.exit(result.status ?? 1);
