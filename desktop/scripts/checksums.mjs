// Writes SHA256SUMS.txt beside the built installer(s): the release checksums to publish with them (D-067).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'target', 'release', 'bundle', 'nsis');
const files = readdirSync(dir).filter((f) => f.endsWith('.exe'));
if (files.length === 0) throw new Error('no installer found: run npm run build first');
const lines = files.map((f) => `${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}  ${f}`);
writeFileSync(join(dir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
for (const f of files) console.log(`${f}  ${(statSync(join(dir, f)).size / 1048576).toFixed(1)} MB`);
console.log(lines.join('\n'));
