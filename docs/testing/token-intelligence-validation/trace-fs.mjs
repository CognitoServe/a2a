// Preloaded with --import: writes down the path of every file this Node.js process opens, reads, copies or lists.
import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const out = process.env.A2A_TRACE; const append = fs.appendFileSync; let busy = false;
const note = (p) => { if (busy || out === undefined || typeof p === 'number') return; busy = true; try { append(out, String(p) + '\n'); } catch { /* never disturbs the program */ } busy = false; };
for (const [o, names] of [[fs, ['openSync', 'open', 'readFileSync', 'readFile', 'createReadStream', 'copyFileSync', 'copyFile', 'cpSync', 'opendirSync', 'readdirSync', 'statSync', 'lstatSync']], [fs.promises, ['open', 'readFile', 'copyFile', 'opendir', 'readdir', 'stat', 'lstat']]]) for (const n of names) { const f = o[n]; o[n] = function (p, ...rest) { note(p); return f.call(this, p, ...rest); }; }
syncBuiltinESMExports();
