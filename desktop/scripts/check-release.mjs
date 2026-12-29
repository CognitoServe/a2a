// Looks at what is about to be handed out (docs/PACKAGING.md): only the files the program needs, nothing private and no
// name of the computer it was built on, and says honestly whether it is signed.
//   node check-release.mjs [--require-signed]     exit code 1: do not release
// `--require-signed` is for a release to other people; it fails until there is a certificate (PR-07).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { secretsIn } from '../../scripts/check-repo.mjs';

/** What Windows says about a file's signature: `Valid`, `NotSigned`, ... */
export function signatureOf(file) {
  // Without PowerShell 7's module folder, in which Windows PowerShell finds no working commands.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-AuthenticodeSignature -LiteralPath $env:FILE).Status'], { env: { ...env, FILE: file }, encoding: 'utf8' }).trim();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tauri = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri');
  const runtime = join(tauri, 'runtime');
  const release = join(tauri, 'target', 'release');
  const { version } = JSON.parse(readFileSync(join(tauri, 'tauri.conf.json'), 'utf8'));
  const pin = JSON.parse(readFileSync(join(tauri, '..', 'node-runtime.json'), 'utf8'));
  const problems = [];

  const EXPECTED = [/^(RUNTIME\.json|LICENSE\.txt|THIRD-PARTY-NOTICES\.txt)$/, /^node\/node\.exe$/, /^reporter\/package\.json$/, /^reporter\/dist\/src\/([\w-]+\/)?[\w-]+\.js$/];
  const files = readdirSync(runtime, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  const programs = [join(release, 'A2A.exe'), join(release, 'bundle', 'nsis', `A2A_${version}_x64-setup.exe`)];
  for (const file of files) {
    const name = relative(runtime, file).split(sep).join('/');
    if (!EXPECTED.some((r) => r.test(name))) problems.push(`${name}: not part of the program`);
  }
  const NODE = join(runtime, 'node', 'node.exe');
  if (createHash('sha256').update(readFileSync(NODE)).digest('hex') !== pin.win_x64_node_exe_sha256) problems.push('node.exe is not the pinned one');
  // The user's folder in the ways a program can hold it: as text, as UTF-16, with either slash.
  const homes = [homedir(), homedir().replaceAll('\\', '/'), homedir().replaceAll('\\', '\\\\')];
  for (const file of [...files.filter((f) => f !== NODE), ...programs]) {
    const text = readFileSync(file, 'latin1');
    const wide = Buffer.from(text, 'latin1').toString('utf16le');
    const name = relative(tauri, file);
    if (homes.some((h) => text.includes(h) || wide.includes(h)) || (userInfo().username.length > 3 && text.includes(`Users\\${userInfo().username}`))) problems.push(`${name}: names a folder of this computer`);
    if (file.endsWith('.js') || file.endsWith('.json')) for (const kind of secretsIn(text)) problems.push(`${name}: looks like a ${kind}`);
    if (/\/\/# sourceMappingURL=/.test(text) && file.endsWith('.js')) problems.push(`${name}: has a source map`);
  }
  for (const file of programs) {
    const status = signatureOf(file);
    console.log(`${relative(release, file)}: ${status === 'Valid' ? 'signed' : `NOT SIGNED (${status}); Windows cannot say who made it`}`);
    if (status !== 'Valid' && process.argv.includes('--require-signed')) problems.push(`${relative(release, file)}: not signed`);
  }
  for (const problem of problems) console.error(problem);
  console.log(problems.length === 0 ? `${files.length} bundled files checked: nothing private` : `${problems.length} problem(s)`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
