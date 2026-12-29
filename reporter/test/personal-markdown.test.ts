/** The viewer's Markdown reader (D-057): structure only, HTML stays text, only http(s) links keep a target. */

import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';

import { parseMarkdown, type Block } from '../src/personal-markdown.js';
import { VIEWER_ASSETS, VIEWER_SCRIPTS, viewerScript } from '../src/personal-viewer-assets.js';
import { startViewer } from '../src/personal-viewer.js';

const texts = (blocks: Block[]) => JSON.stringify(blocks);

describe('personal history Markdown', () => {
  it('reads headings, paragraphs, lists, quotes, code fences and inline marks', () => {
    const blocks = parseMarkdown('## Plan\nFirst **bold** and `code` and *it*.\n\n- a\n- b\n\n1. one\n2. two\n\n> note\n\n```ts\nconst x = 1;\n\n```\n---');
    assert.deepEqual(blocks.map((b) => b.t), ['h', 'p', 'ul', 'ol', 'quote', 'code', 'hr']);
    assert.deepEqual(blocks[5], { t: 'code', lang: 'ts', text: 'const x = 1;\n' });
    assert.deepEqual((blocks[1] as { inl: { t: string }[] }).inl.map((i) => i.t), ['text', 'b', 'text', 'code', 'text', 'i', 'text']);
  });

  it('never produces markup: HTML, script and unsafe links stay text', () => {
    const hostile = '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[click](javascript:alert(1)) [d](data:text/html,x) [rel](/api/export) [ok](https://example.com/a)';
    const blocks = parseMarkdown(hostile);
    const links = blocks.flatMap((b) => ('inl' in b ? b.inl : [])).filter((i) => i.t === 'link');
    assert.deepEqual(links, [{ t: 'link', text: 'ok', href: 'https://example.com/a' }]);
    assert.ok(texts(blocks).includes('<script>alert(1)</script>'), 'kept as plain text');
  });

  it('ends on every input, including an unclosed fence and very long text', () => {
    assert.equal(parseMarkdown('```\nopen').length, 1);
    for (const odd of ['#######', '|', '>', '- ', '1.', '***', '_', '`', '\n\n\n', '#x', '~~~']) assert.ok(Array.isArray(parseMarkdown(odd)));
    const started = Date.now();
    parseMarkdown(`${'word *a* `b` [c](https://d.e) '.repeat(20_000)}\n`.repeat(5));
    assert.ok(Date.now() - started < 3000);
  });

  it('the viewer page script parses and builds text with textContent only', () => {
    const js = VIEWER_SCRIPTS.map((path) => viewerScript(path) ?? '').join('\n');
    // Every module imports only modules that are served, so the page never loads half of itself.
    for (const path of VIEWER_SCRIPTS) {
      const body = viewerScript(path);
      assert.ok(body !== undefined && body !== '', path);
      for (const [, from] of body.matchAll(/^(?:import|export) (?:.* from )?'([^']+)'/gm)) assert.ok(VIEWER_SCRIPTS.includes(new URL(from as string, `http://viewer${path}`).pathname), `${path} imports ${from}`);
    }
    assert.ok((VIEWER_ASSETS['/']?.body ?? '').includes('<script type="module" src="/viewer/app.js">') && VIEWER_SCRIPTS.includes('/viewer/app.js'));
    for (const path of ['/viewer/../reporter.js', '/viewer/unknown.js', '/personal-store.js', '/viewer/']) assert.equal(viewerScript(path), undefined, path);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(js));
    // BUG-02: the list shows the state badge once, not the badge and the same words again.
    assert.ok(!js.includes("st.append(el('span', 'attn'"));
    // BUG-03: charts are drawn as wide as their panel, not at a fixed 640 units that leave wide screens half empty.
    assert.ok(!/const w = 640/.test(js) && js.includes('chartWidth()'));
  });

  it('the viewer page has every element its script looks up, and only colours its styles define (D-072)', () => {
    const [html, css] = ['/', '/app.css'].map((path) => VIEWER_ASSETS[path]?.body ?? '') as [string, string];
    const js = VIEWER_SCRIPTS.map((path) => viewerScript(path) ?? '').join('\n');
    for (const [, id] of js.matchAll(/\$\('([a-z-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), `missing element ${id}`);
    const defined = new Set([...css.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
    for (const [, name] of (css + js).matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(name === '--c' || defined.has(name), `undefined ${name}`);
    assert.ok(css.includes('url(/chevron.svg)') && VIEWER_ASSETS['/chevron.svg'] !== undefined);
    // Locked, the page has nothing to go to.
    assert.ok(css.includes('body:has(main.locked) :is(nav'));
  });

  it('the viewer uses its fixed port when free and another free port when it is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = (blocker.address() as { port: number }).port;
    const viewer = await startViewer(() => undefined, 'f'.repeat(64), () => ({}), () => false, taken);
    assert.ok(viewer !== undefined);
    assert.notEqual(new URL(viewer.link).port, String(taken));
    await viewer.close();
    blocker.close();
    const free = await startViewer(() => undefined, 'f'.repeat(64), () => ({}), () => false, taken);
    assert.equal(new URL(free?.link ?? '').port, String(taken));
    // BUG-04: the browser's icon request gets an empty answer, not a 404 console error.
    const icon = await fetch(new URL('/favicon.ico', free?.link ?? ''));
    assert.equal(icon.status, 204);
    assert.equal((await fetch(new URL('/nothing', free?.link ?? ''))).status, 404);
    await free?.close();
  });
});
