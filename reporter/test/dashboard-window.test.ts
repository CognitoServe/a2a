/** The one window (D-094): the ten pages, no team in them, and what the dashboard's page may ask of the app. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const REPO = join(import.meta.dirname, '..', '..', '..');
const read = (...path: string[]) => readFileSync(join(REPO, ...path), 'utf8');
const html = read('reporter', 'src', 'personal-viewer-assets.ts');
const viewer = readdirSync(join(REPO, 'reporter', 'src', 'viewer')).map((f) => ({ f, text: read('reporter', 'src', 'viewer', f) }));

describe('the dashboard in the A2A window', () => {
  it('has the ten pages, each with an entry in the sidebar and in the page map', () => {
    const app = viewer.find((v) => v.f === 'app.ts')?.text ?? '';
    for (const id of ['overview', 'live', 'usage', 'parallel', 'convos', 'projects', 'activity', 'library', 'devices', 'settings']) {
      assert.match(html, new RegExp(`'${id}'`), id);
      assert.match(app, new RegExp(`\\b${id}:`), id);
    }
  });

  it('opens no other window or tab, and names no team', () => {
    for (const { f, text } of viewer) {
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /window\.open|\bjoin my team\b|invitation|workspace switch/i, f);
    }
  });

  it('may ask the app only for fixed actions: no team sign-in, no permission of Tauri itself', () => {
    const dashboard = JSON.parse(read('desktop', 'src-tauri', 'capabilities', 'dashboard.json')) as { local: boolean; windows: string[]; remote: { urls: string[] }; permissions: string[] };
    assert.deepEqual([dashboard.local, dashboard.windows, dashboard.remote.urls], [false, ['main'], ['http://127.0.0.1:*']]);
    assert.deepEqual([...dashboard.permissions].sort(), ['allow-action', 'allow-details', 'allow-exit-app', 'allow-open-dashboard', 'allow-open-home', 'allow-set-autostart', 'allow-state']);
    const own = JSON.parse(read('desktop', 'src-tauri', 'capabilities', 'default.json')) as { remote?: unknown };
    assert.equal(own.remote, undefined, 'the start page is a file of the app');
    assert.deepEqual(readdirSync(join(REPO, 'desktop', 'src-tauri', 'capabilities')).sort(), ['dashboard.json', 'default.json']);
    const native = viewer.find((v) => v.f === 'native.ts')?.text ?? '';
    for (const command of ['link', 'cancel_link', 'open_team_dashboard']) assert.ok(!viewer.some((v) => new RegExp(`(ask|invoke)\\(\\s*'${command}'`).test(v.text)), command);
    assert.match(native, /open_dashboard/);
  });
});
