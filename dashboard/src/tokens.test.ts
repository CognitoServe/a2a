/** The design system's own rules (D-072): one vocabulary, readable text, and the same values in the personal viewer. */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/index.css', 'utf8');
const viewer = readFileSync('../reporter/src/personal-viewer-assets.ts', 'utf8');
const app = readFileSync('../desktop/ui/style.css', 'utf8');
const token = (name: string) => new RegExp(`--color-${name}: ([^;]+);`).exec(css)?.[1] ?? '';

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));

const SURFACES = ['canvas', 'surface', 'raised', 'control'];
const TEXT = ['ink', 'body', 'muted', 'faint'];
const STATES = ['approval', 'failed', 'lost', 'turn', 'idle', 'working', 'ended'];

describe('design tokens', () => {
  it('keeps every text and state colour readable on every surface (WCAG AA, 4.5:1)', () => {
    for (const text of [...TEXT, ...STATES]) for (const surface of SURFACES) expect(contrast(token(text), token(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  });

  it('uses only tokens: no palette colours, default text sizes or colour literals in components', () => {
    const sources = files('src').filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));
    expect(sources.length).toBeGreaterThan(15);
    for (const file of sources) {
      const source = readFileSync(file, 'utf8');
      expect(source.match(/\b(?:zinc|slate|gray|neutral|red|amber|emerald|green|sky|blue|cyan|teal|violet|orange)-\d{2,3}\b/g), file).toBeNull();
      expect(source.match(/\btext-(?:xs|sm|lg|[2-9]?xl)\b|text-\[|#[0-9a-f]{6}\b/g), file).toBeNull();
    }
  });

  it('gives the personal history viewer and the desktop app the same colours', () => {
    for (const name of [...SURFACES, ...TEXT, ...STATES]) for (const other of [viewer, app]) expect(other, name).toContain(`--${name}:${token(name)}`);
  });
});
