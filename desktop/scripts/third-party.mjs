// The licence notices of everything the installer carries (docs/PACKAGING.md): the Rust libraries inside A2A.exe, read
// from the exact sources in Cargo.lock, and Node.js, whose own licence file covers what it bundles. The reporter and the
// pages have no libraries. A library without a licence is an error, so nothing is handed out without its notice.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
/** Written for the libraries that name a licence but come without its text. */
const STANDARD = {
  MIT: 'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
  'BSD-3-Clause': 'Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:\n\n1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.\n\n2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.\n\n3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.\n\nTHIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.',
};

/** Every library that is compiled into the program: what the root package needs, without what only the build needs. */
export function libraries(tauri) {
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'], { cwd: tauri, encoding: 'utf8', maxBuffer: 2 ** 28 }));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set([meta.resolve.root]);
  for (const id of seen) for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) seen.add(dep.pkg);
  seen.delete(meta.resolve.root);
  return meta.packages.filter((p) => seen.has(p.id)).sort((a, b) => (`${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1));
}

export function notices(tauri, nodeVersion, nodeLicence) {
  const texts = new Map(); // the same text once, with the libraries it belongs to
  const add = (text, name) => texts.set(text, [...(texts.get(text) ?? []), name]);
  const all = libraries(tauri);
  for (const p of all) {
    const name = `${p.name} ${p.version}`;
    const folder = dirname(p.manifest_path);
    const files = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && LICENCE_FILE.test(e.name)).map((e) => e.name).sort() : [];
    if (files.length > 0) for (const file of files) add(readFileSync(join(folder, file), 'utf8').replace(/\r\n/g, '\n').trim(), name);
    else {
      const standard = Object.keys(STANDARD).find((licence) => (p.license ?? '').split(/[^\w.-]+/).includes(licence));
      if (standard !== undefined) add(`${standard} licence\n\nCopyright (c) ${p.authors.join(', ') || `the authors of ${p.name}`}\n\n${STANDARD[standard]}`, name);
      else if (/\bApache-2\.0\b/.test(p.license ?? '')) add('Apache License 2.0: the text is in LICENSE.txt beside this file.', name);
      // The licence asks to say where the source is: unmodified, at the address in the list and on crates.io.
      else if (/\bMPL-2\.0\b/.test(p.license ?? '')) add('Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/. Used unmodified; the source is at the addresses in the list above and on https://crates.io.', name);
      else throw new Error(`${name}: no licence text (${p.license ?? 'no licence named'})`);
    }
  }
  const line = '='.repeat(100);
  return [
    'A2A contains the software listed here. Each part keeps its own licence. A2A itself: LICENSE.txt (Apache License 2.0).',
    `Node.js ${nodeVersion} (https://nodejs.org), the unmodified official program: its licence is at the end.`,
    'The installer is made with NSIS (https://nsis.sourceforge.io, zlib/libpng licence) and Tauri (MIT or Apache-2.0).',
    'A2A.exe contains the WebView2 loader, Copyright (C) Microsoft Corporation, as part of webview2-com-sys.',
    `\nLibraries inside A2A.exe (${all.length}):\n`,
    ...all.map((p) => `${p.name} ${p.version} | ${p.license ?? 'see its text'} | ${p.repository ?? `https://crates.io/crates/${p.name}`}`),
    ...[...texts].flatMap(([text, names]) => [`\n${line}\n${names.join(', ')}\n${line}\n`, text]),
    `\n${line}\nNode.js ${nodeVersion}\n${line}\n`,
    nodeLicence.replace(/\r\n/g, '\n').trim(),
    '',
  ].join('\n');
}
