// Stages the runtime the installer ships (D-067): the official Node.js executable that runs this build, the compiled
// reporter (no tests) and its package.json. Refuses a Node.js that is not version 24 or not validly signed by its
// publisher, and records sizes and SHA-256 in runtime/RUNTIME.json. Output: src-tauri/runtime/ (gitignored).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const out = join(here, '..', 'src-tauri', 'runtime');
const reporterDist = join(repo, 'reporter', 'dist', 'src');
if (!existsSync(join(reporterDist, 'a2a.js'))) throw new Error('build the reporter first: cd reporter && npm run build');
if (process.versions.node.split('.')[0] !== '24') throw new Error(`Node.js 24 is required to stage the runtime (this is ${process.versions.node})`);
const signature = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${process.execPath.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`], { encoding: 'utf8' }).trim();
if (!signature.startsWith('Valid|')) throw new Error(`node.exe is not validly signed: ${signature}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'node'), { recursive: true });
cpSync(process.execPath, join(out, 'node', 'node.exe'));
// The installed layout keeps reporter\dist\src so hook commands stay recognisable as A2A's (hook-install ANY_A2A).
cpSync(reporterDist, join(out, 'reporter', 'dist', 'src'), { recursive: true });
const pkg = JSON.parse(readFileSync(join(repo, 'reporter', 'package.json'), 'utf8'));
writeFileSync(join(out, 'reporter', 'package.json'), `${JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: pkg.type, license: pkg.license }, null, 2)}\n`);
writeFileSync(join(out, 'node', 'NOTICE.txt'), `Node.js ${process.version} (https://nodejs.org), unmodified official Windows x64 executable.\r\nLicensed under the MIT License with third-party components: https://github.com/nodejs/node/blob/${process.version}/LICENSE\r\n`);
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const manifest = {
  node: { version: process.version, signer: signature.split('|')[1], bytes: statSync(join(out, 'node', 'node.exe')).size, sha256: sha(join(out, 'node', 'node.exe')) },
  reporter: { version: pkg.version, a2a_js_sha256: sha(join(out, 'reporter', 'dist', 'src', 'a2a.js')) },
  staged_at: new Date().toISOString(),
};
writeFileSync(join(out, 'RUNTIME.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`staged Node.js ${process.version} (${manifest.node.signer}) and reporter ${pkg.version} into src-tauri/runtime`);
