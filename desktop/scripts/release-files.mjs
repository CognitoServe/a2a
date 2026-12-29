// Puts what a release consists of into desktop/release/ (docs/RELEASE.md): the installer, its SHA-256, a manifest that says
// what was built from which commit and whether it is signed, and the licence notices. An unsigned installer says so in its name.
//   node release-files.mjs [--require-clean]     --require-clean: refuse unless the working tree is exactly a commit
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { signatureOf } from './check-release.mjs';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const tauri = join(desktop, 'src-tauri');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: desktop, encoding: 'utf8' }).trim();

const { version } = json(join(tauri, 'tauri.conf.json'));
const versions = [json(join(desktop, 'package.json')).version, /^version = "(.+)"$/m.exec(readFileSync(join(tauri, 'Cargo.toml'), 'utf8'))?.[1]];
if (versions.some((v) => v !== version)) throw new Error(`the version differs: tauri.conf.json ${version}, package.json and Cargo.toml ${versions.join(', ')}`);
const built = join(tauri, 'target', 'release', 'bundle', 'nsis', `A2A_${version}_x64-setup.exe`);
if (!existsSync(built)) throw new Error('no installer of this version: run npm run build first');
const clean = git('status', '--porcelain') === '';
if (!clean && process.argv.includes('--require-clean')) throw new Error('the working tree has changes that are in no commit');

const signature = signatureOf(built);
const signed = signature === 'Valid';
const name = `A2A_${version}_x64-setup${signed ? '' : '-UNSIGNED'}.exe`;
const out = join(desktop, 'release');
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(built, join(out, name));
cpSync(join(tauri, 'runtime', 'THIRD-PARTY-NOTICES.txt'), join(out, 'THIRD-PARTY-NOTICES.txt'));
const { node, reporter } = json(join(tauri, 'runtime', 'RUNTIME.json'));
const runtime = join(tauri, 'runtime');
const bundled = readdirSync(runtime, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(runtime, join(e.parentPath, e.name)).replaceAll('\\', '/')).sort();
const manifest = {
  product: 'A2A',
  version,
  platform: 'Windows x64',
  commit: git('rev-parse', 'HEAD'),
  built_from_exactly_this_commit: clean,
  installer: { file: name, bytes: statSync(built).size, sha256: sha(built), signed, signature },
  program: { file: 'A2A.exe', sha256: sha(join(tauri, 'target', 'release', 'A2A.exe')) },
  // The same for every build of a commit; the installer around them is not quite (docs/PACKAGING.md, "Reproducible").
  bundled_files: { count: bundled.length, sha256: createHash('sha256').update(bundled.map((f) => `${sha(join(runtime, f))}  ${f}\n`).join('')).digest('hex') },
  contains: { node: { version: node.version, sha256: node.sha256 }, reporter: { version: reporter.version, a2a_js_sha256: reporter.a2a_js_sha256 } },
};
writeFileSync(join(out, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const files = [name, 'release-manifest.json', 'THIRD-PARTY-NOTICES.txt'];
writeFileSync(join(out, 'SHA256SUMS.txt'), files.map((f) => `${sha(join(out, f))}  ${f}\n`).join(''));
console.log(`desktop/release: ${name}, ${(manifest.installer.bytes / 1e6).toFixed(1)} MB, ${signed ? 'signed' : 'NOT SIGNED'}, commit ${manifest.commit.slice(0, 7)}${clean ? '' : ' WITH CHANGES that are in no commit'}`);
console.log(manifest.installer.sha256);
