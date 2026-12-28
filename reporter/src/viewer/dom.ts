/**
 * What every page of the personal viewer shares: elements, the local API, number and time formats, tables and charts.
 * The viewer's scripts are ordinary browser modules, compiled by `tsconfig.viewer.json` and served from this computer
 * only. Content is always added as text (`textContent`), never as HTML.
 */

import { parseMarkdown } from '../personal-markdown.js';

export const token = () => localStorage.getItem('a2a-token') || '';
export const $ = (id: string): any => document.getElementById(id);
export const el = (tag: string, cls?: string | null, text?: string): any => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
export const when = (iso) => iso ? new Date(iso).toLocaleString() : '';
// For the list, where seconds only cost a second line.
export const brief = (iso) => iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
export const clock = (iso) => iso ? new Date(iso).toLocaleTimeString() : '';
export const ago = (iso) => { const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
export const NAME: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
export class Locked extends Error {}
export class Missing extends Error {}
export const api = async (path: string, init: RequestInit = {}): Promise<any> => {
  const r = await fetch(path, { ...init, headers: { Authorization: 'Bearer ' + token(), ...(init.headers || {}) } });
  if (r.status === 401) { localStorage.removeItem('a2a-token'); throw new Locked(); }
  if (r.status === 400) { const why = await r.json().catch(() => null); if (typeof why?.message === 'string') throw new Error(why.message); }
  if (r.status === 404) throw new Missing('Not found.');
  if (r.status === 503) throw new Error('Personal history is off on this computer. Turn it on with: node reporter/dist/src/a2a.js personal on');
  if (!r.ok) throw new Error('Request failed (' + r.status + ').');
  return r.json();
};
export const fail = (e) => {
  if (e instanceof Locked) {
    const box = el('div', 'center');
    box.append(el('h2', null, 'Personal history is locked'), el('p', 'muted', 'Only the person signed in to this computer can open it. In the A2A folder, run:'), el('code', null, 'node reporter/dist/src/a2a.js personal open'), el('p', 'muted small', 'The link changes every time A2A starts. After opening it once, links from the A2A dashboard work in this browser until A2A restarts.'));
    const main = document.querySelector('main') as HTMLElement; main.className = 'locked'; main.replaceChildren(box);
    return;
  }
  $('detail').replaceChildren(el('p', 'cut', e.message));
};

// ---------- Markdown, built with textContent only
export function inlines(parent, parts) {
  for (const p of parts) {
    if (p.t === 'text') parent.append(document.createTextNode(p.text));
    else if (p.t === 'code') parent.append(el('code', null, p.text));
    else if (p.t === 'b') parent.append(el('strong', null, p.text));
    else if (p.t === 'i') parent.append(el('em', null, p.text));
    else if (p.t === 'link' && /^https?:\/\//i.test(p.href)) { const a = el('a', null, p.text); a.href = p.href; a.rel = 'noopener noreferrer'; a.target = '_blank'; a.title = p.href; parent.append(a); }
    else parent.append(document.createTextNode(p.text));
  }
  return parent;
}
export function markdown(text: string) {
  const root = el('div', 'md');
  for (const b of parseMarkdown(text) as any[]) {
    if (b.t === 'code') { if (b.lang) root.append(el('div', 'lang', b.lang)); const pre = el('pre'); pre.append(el('code', null, b.text)); root.append(pre); }
    else if (b.t === 'pre') root.append(el('pre', null, b.text));
    else if (b.t === 'h') root.append(inlines(el('h' + Math.min(6, Math.max(1, b.level))), b.inl));
    else if (b.t === 'p') root.append(inlines(el('p'), b.inl));
    else if (b.t === 'quote') root.append(inlines(el('blockquote'), b.inl));
    else if (b.t === 'hr') root.append(el('hr'));
    else if (b.t === 'ul' || b.t === 'ol') { const list = el(b.t); for (const item of b.items) list.append(inlines(el('li'), item)); root.append(list); }
  }
  return root;
}

export const span = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h'; };
export const fmt = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'k' : String(n);
export const usd = (v) => v === null || v === undefined ? 'not reported' : '$' + v.toFixed(v < 1 ? 4 : 2);
export const tokText = (t) => !t ? 'no usage exported' : fmt(t.total) + ' tokens (input ' + fmt(t.input) + ' · cache read ' + fmt(t.cache_read) + ' · cache write ' + fmt(t.cache_write) + ' · output ' + fmt(t.output) + ')' + (t.incomplete ? ' · ' + t.incomplete + ' with missing numbers' : '');
export const PARTS: [string, string, string][] = [['input', 'Input', 'var(--c1)'], ['cache_read', 'Cache read', 'var(--c2)'], ['cache_write', 'Cache write', 'var(--c3)'], ['output', 'Output', 'var(--c4)']];
export const SVG = 'http://www.w3.org/2000/svg';
export const svgEl = (tag: string, attrs: Record<string, unknown>): any => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
export function split(s) {
  const box = el('div', 'split'); const bar = el('div', 'splitbar'); const legend = el('div', 'legend small');
  for (const [k, label, color] of PARTS) {
    const share = s.total ? s[k] / s.total : 0;
    const seg = el('span'); seg.style.width = (share * 100).toFixed(2) + '%'; seg.style.background = color; seg.title = label + ': ' + fmt(s[k]); bar.append(seg);
    const item = el('span', null, label + ' ' + fmt(s[k]) + ' (' + Math.round(share * 100) + '%)'); item.style.setProperty('--c', color); legend.append(item);
  }
  box.append(bar, legend); return box;
}
// The drawing is as wide as the panel, so wide screens are filled instead of a small centred chart (BUG-03).
export const chartWidth = () => Math.max(320, Math.min(1800, ($('detail').clientWidth || 680) - 70));
// Bars stay slim and centred in their slot, however few there are; a few slots are all labelled, many only at the ends.
export const slots = (n: number, w: number): [number, (i: number) => number] => { const slot = w / Math.max(1, n); const bw = Math.max(1, Math.min(44, slot - 2)); return [bw, (i) => i * slot + (slot - bw) / 2]; };
export function axis(svg, rows, labelOf, w, h) {
  const text = (label, x, anchor) => { const t = svgEl('text', { x, y: h + 15, 'text-anchor': anchor, class: 'axis' }); t.textContent = label; svg.append(t); };
  if (rows.length <= 7) rows.forEach((r, i) => text(labelOf(r), (i + 0.5) * w / rows.length, 'middle'));
  else { text(labelOf(rows[0]), 0, 'start'); text(labelOf(rows[rows.length - 1]), w, 'end'); }
}
export function bars(rows, keyName, labelOf) {
  const max = Math.max(1, ...rows.map((r) => r.total)); const w = chartWidth(), h = 140; const [bw, x] = slots(rows.length, w);
  const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': 'Tokens per ' + keyName });
  rows.forEach((r, i) => {
    let y = h;
    for (const [k, label, color] of PARTS) {
      const bh = (r[k] / max) * h; if (bh <= 0) continue; y -= bh;
      const rect = svgEl('rect', { x: x(i), y, width: bw, height: bh, rx: 2 }); rect.style.fill = color;
      const tip = svgEl('title', {}); tip.textContent = labelOf(r) + ': ' + fmt(r.total) + ' tokens (' + label + ' ' + fmt(r[k]) + ')'; rect.append(tip); svg.append(rect);
    }
  });
  axis(svg, rows, labelOf, w, h);
  return svg;
}
export function table(headers, rows, extra = '') {
  const t = el('table', 'utable ' + extra); const head = el('tr'); for (const h of headers) head.append(el('th', null, h)); t.append(head);
  for (const r of rows) { const tr = el('tr'); for (const c of r.cells) { const td = el('td'); // In a row that opens something, the first cell is a button, so the keyboard reaches it; its click is the row's.
    const into = r.onclick && !tr.childElementCount ? el('button', 'cell') : td; if (into !== td) { into.type = 'button'; td.append(into); }
    into.append(c); tr.append(td); } if (r.onclick) { tr.className = 'click'; tr.onclick = r.onclick; } t.append(tr); }
  return t;
}
/** Requests were made, but none reported its tokens (they failed): unknown, not zero (D-089). */
export const nothingReported = (s) => s.requests > 0 && s.missing_input === s.requests && s.missing_output === s.requests;
export const sumCells = (s) => [...(nothingReported(s) ? ['not reported', '–', '–', '–', '–'] : [fmt(s.total), fmt(s.input), fmt(s.cache_read), fmt(s.cache_write), fmt(s.output)]), String(s.requests)];
export const SUM_HEAD = ['Total', 'Input', 'Cache read', 'Cache write', 'Output', 'Requests'];
export const dur = (msv) => { const m = Math.round(msv / 60000); return m < 60 ? m + ' min' : (m / 60).toFixed(1) + ' h'; };
export function simpleBars(rows, valueOf, labelOf, tipOf) {
  const max = Math.max(1, ...rows.map(valueOf)); const w = chartWidth(), h = 120; const [bw, x] = slots(rows.length, w);
  const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': 'Observed active time per day' });
  rows.forEach((r, i) => { const bh = (valueOf(r) / max) * h; const rect = svgEl('rect', { x: x(i), y: h - bh, width: bw, height: Math.max(0, bh), rx: 2 }); rect.style.fill = 'var(--c2)'; const t = svgEl('title', {}); t.textContent = tipOf(r); rect.append(t); svg.append(rect); });
  axis(svg, rows, labelOf, w, h);
  return svg;
}

/** A JSON request body. */
export const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
export const button = (text: string, onclick: (e: MouseEvent) => unknown, cls?: string) => {
  const b = el('button', cls, text); b.type = 'button';
  b.onclick = (e) => { try { const r = onclick(e); if (r instanceof Promise) r.catch(fail); } catch (error) { fail(error); } };
  return b;
};

// ---------- pages
const PAGES = ['today', 'convos', 'projects', 'library', 'activity', 'usage', 'notify'];
/** Shows a page: marks it in the navigation; only conversations keep the list beside them. */
export function view(id: string) {
  for (const b of PAGES) { const on = b === id; $(b).classList.toggle('on', on); if (on) $(b).setAttribute('aria-current', 'page'); else $(b).removeAttribute('aria-current'); }
  document.querySelector('main')!.classList.toggle('solo', id !== 'convos');
  if (id !== 'convos') $('detail').replaceChildren(el('p', 'muted', 'Loading…'));
  $('detail').scrollTop = 0;
}
/** An empty page with its title; returns the container and a function that adds a titled panel. */
export function page(title: string, ...actions: Node[]) {
  const box = el('div', 'usage'); $('detail').replaceChildren(box);
  const head = el('div', 'bar'); head.append(el('h1', null, title), ...actions); box.append(head);
  const panel = (name: string | null, ...children: (Node | string)[]) => { const s = el('section', 'task'); if (name) s.append(el('h2', null, name)); s.append(...children); box.append(s); return s; };
  return { box, head, panel };
}
/** Label and value pairs. */
export function facts(rows: [string, string | Node | null | undefined][]) {
  const dl = el('dl');
  for (const [k, v] of rows) { if (v === null || v === undefined || v === '') continue; const dd = el('dd'); dd.append(v); dl.append(el('dt', null, k), dd); }
  return dl;
}

/** A dialog that closes with Escape, its Close button or a click beside it. */
export function dialog(title: string, ...children: (Node | string)[]) {
  const d = el('dialog'); d.setAttribute('aria-label', title);
  const head = el('div', 'bar'); head.append(el('h2', null, title), button('Close', () => d.close()));
  d.append(head, ...children);
  d.onclick = (e) => { if (e.target === d) d.close(); };
  d.onclose = () => d.remove();
  document.body.append(d); d.showModal();
  return d;
}
/** A button that copies `text` and says so. */
export const copyButton = (text: () => string, label = 'Copy') => {
  const b = button(label, async () => { await navigator.clipboard.writeText(text()); b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 1500); });
  return b;
};
export async function download(path: string, name: string) {
  const r = await fetch(path, { headers: { Authorization: 'Bearer ' + token() } });
  if (!r.ok) throw new Error('Download failed (' + r.status + ').');
  save(await r.blob(), name);
}
export function save(blob: Blob, name: string) { const url = URL.createObjectURL(blob); const a = el('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); }

/** A labelled control. */
export const field = (label: string, control: any) => { const l = el('label', 'field'); l.append(el('span', null, label), control); return l; };
export const select = (options: [string, string][], value: string) => { const s = el('select'); for (const [v, text] of options) { const o = el('option', null, text); o.value = v; s.append(o); } s.value = value; return s; };
export const checkbox = (label: string, checked = false) => { const l = el('label', 'opt'); const c = el('input'); c.type = 'checkbox'; c.checked = checked; l.append(c, el('span', null, label)); return { row: l, box: c }; };

/** Each agent keeps its chart colour everywhere, whichever others are shown. */
export const AGENT_COLOR: Record<string, string> = { 'claude-code': 'var(--c1)', codex: 'var(--c2)', antigravity: 'var(--c3)' };
/** Bars per day, stacked by agent; the legend names the agents that appear. */
export function agentBars(days: { day: string }[], valuesOf: (day) => Record<string, number>, unit: string, format: (n: number) => string = String) {
  const agents = Object.keys(NAME).filter((a) => days.some((d) => valuesOf(d)[a]));
  const total = (d) => agents.reduce((sum, a) => sum + (valuesOf(d)[a] || 0), 0);
  const max = Math.max(1, ...days.map(total)); const w = chartWidth(), h = 120; const [bw, x] = slots(days.length, w);
  const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': unit + ' per day, by agent' });
  days.forEach((d, i) => {
    let y = h; const v = valuesOf(d);
    for (const a of agents) {
      const bh = ((v[a] || 0) / max) * h; if (bh <= 0) continue; y -= bh;
      const rect = svgEl('rect', { x: x(i), y, width: bw, height: bh, rx: 2 }); rect.style.fill = AGENT_COLOR[a]; svg.append(rect);
    }
    // The whole slot answers to the pointer, so a short bar is as easy to read as a tall one.
    const hit = svgEl('rect', { x: (i * w) / days.length, y: 0, width: w / days.length, height: h, class: 'hit' });
    const tip = svgEl('title', {}); tip.textContent = d.day + ': ' + (agents.filter((a) => v[a]).map((a) => NAME[a] + ' ' + format(v[a])).join(', ') || 'none'); hit.append(tip); svg.append(hit);
  });
  axis(svg, days, (d) => d.day, w, h);
  const legend = el('div', 'legend tight'); for (const a of agents) { const s = el('span', null, NAME[a]); s.style.setProperty('--c', AGENT_COLOR[a]); legend.append(s); }
  const top = days.reduce((a, d) => (total(d) > total(a) ? d : a), days[0]); if (top && total(top)) legend.append(el('em', 'muted', 'Highest: ' + format(total(top)) + ' on ' + top.day));
  const box = el('div'); box.append(legend, svg); return box;
}

export const STATE: Record<string, string> = { working: 'Working', needs_approval: 'Needs approval', your_turn: 'Your turn', failed: 'Failed', ended: 'Ended', quiet: 'Quiet, no final message', empty: 'Nothing recorded' };
