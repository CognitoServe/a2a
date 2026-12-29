// Stages the runtime the installer ships (D-067): the official Node.js executable pinned in node-runtime.json, the
// compiled reporter (no tests) and its package.json. Node.js is downloaded once from nodejs.org into .node-cache/ and
// refused unless its SHA-256 matches the pin and its publisher's signature is valid. Sizes and hashes are recorded in
// runtime/RUNTIME.json. Output: src-tauri/runtime/ (gitignored).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { notices } from './third-party.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const out = join(here, '..', 'src-tauri', 'runtime');
const reporterDist = join(repo, 'reporter', 'dist', 'src');
if (!existsSync(join(reporterDist, 'a2a.js'))) throw new Error('build the reporter first: cd reporter && npm run build');
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const pin = JSON.parse(readFileSync(join(here, '..', 'node-runtime.json'), 'utf8'));
if (!/^v24\.\d+\.\d+$/.test(pin.version)) throw new Error('node-runtime.json must pin a Node.js 24 version');
const nodeExe = join(here, '..', '.node-cache', pin.version, 'node.exe');
if (!existsSync(nodeExe)) {
  const answer = await fetch(`https://nodejs.org/dist/${pin.version}/win-x64/node.exe`);
  if (!answer.ok) throw new Error(`downloading Node.js ${pin.version} failed: HTTP ${answer.status}`);
  mkdirSync(dirname(nodeExe), { recursive: true });
  writeFileSync(nodeExe, Buffer.from(await answer.arrayBuffer()));
}
if (sha(nodeExe) !== pin.win_x64_node_exe_sha256) throw new Error(`${nodeExe} does not match the pinned SHA-256; delete it and retry`);
// Started from PowerShell 7, Windows PowerShell would look for its commands in version 7's modules and not find them.
const windowsPowerShell = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
const signature = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${nodeExe.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`], { env: windowsPowerShell, encoding: 'utf8' }).trim();
if (!signature.startsWith('Valid|') || !signature.includes('OpenJS Foundation')) throw new Error(`node.exe is not validly signed by the OpenJS Foundation: ${signature}`);

// Its licence, with those of everything Node.js bundles: from the same release, and pinned like the program.
const nodeLicence = join(here, '..', '.node-cache', pin.version, 'LICENSE');
if (!existsSync(nodeLicence)) {
  const answer = await fetch(`https://raw.githubusercontent.com/nodejs/node/${pin.version}/LICENSE`);
  if (!answer.ok) throw new Error(`downloading the licence of Node.js ${pin.version} failed: HTTP ${answer.status}`);
  writeFileSync(nodeLicence, Buffer.from(await answer.arrayBuffer()));
}
if (sha(nodeLicence) !== pin.license_sha256) throw new Error(`${nodeLicence} does not match the pinned SHA-256; delete it and retry`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'node'), { recursive: true });
cpSync(nodeExe, join(out, 'node', 'node.exe'));
// The installed layout keeps reporter\dist\src so hook commands stay recognisable as A2A's (hook-install ANY_A2A).
cpSync(reporterDist, join(out, 'reporter', 'dist', 'src'), { recursive: true });
const pkg = JSON.parse(readFileSync(join(repo, 'reporter', 'package.json'), 'utf8'));
writeFileSync(join(out, 'reporter', 'package.json'), `${JSON.stringify({ name: pkg.name, version: pkg.version, private: true, type: pkg.type, license: pkg.license }, null, 2)}\n`);
cpSync(join(repo, 'LICENSE'), join(out, 'LICENSE.txt'));
writeFileSync(join(out, 'THIRD-PARTY-NOTICES.txt'), notices(join(here, '..', 'src-tauri'), pin.version, readFileSync(nodeLicence, 'utf8')));
const manifest = {
  node: { version: pin.version, signer: signature.split('|')[1], bytes: statSync(join(out, 'node', 'node.exe')).size, sha256: sha(join(out, 'node', 'node.exe')) },
  reporter: { version: pkg.version, a2a_js_sha256: sha(join(out, 'reporter', 'dist', 'src', 'a2a.js')) },
};
writeFileSync(join(out, 'RUNTIME.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`staged Node.js ${pin.version} (${manifest.node.signer}) and reporter ${pkg.version} into src-tauri/runtime`);
