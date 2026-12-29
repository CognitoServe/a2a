/**
 * What every page of the dashboard shares: elements, the local API, number and time formats, tables and charts.
 * The viewer's scripts are ordinary browser modules, compiled by `tsconfig.viewer.json` and served from this computer
 * only. Content is always added as text (`textContent`), never as HTML.
 */

import { parseMarkdown } from '../personal-markdown.js';
import { inApp, reconnect } from './native.js';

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
/** A2A does not answer: it was stopped, or is just starting again. */
export class Gone extends Error {}
export const api = async (path: string, init: RequestInit = {}, tries = 10): Promise<any> => {
  const r = await fetch(path, { ...init, headers: { Authorization: 'Bearer ' + token(), ...(init.headers || {}) } }).catch(() => { throw new Gone('A2A is not answering. It may be starting, or monitoring is stopped.'); });
  if (r.status === 401) { localStorage.removeItem('a2a-token'); throw new Locked(); }
  if (r.status === 400) { const why = await r.json().catch(() => null); if (typeof why?.message === 'string') throw new Error(why.message); }
  if (r.status === 404) throw new Missing('Not found.');
  if (r.status === 503 && tries > 0) { await new Promise((again) => { setTimeout(again, 300); }); return api(path, init, tries - 1); } // the history is just being opened again
  if (r.status === 503) throw new Error('Your history is turned off on this computer. Turn it on in the A2A app.');
  if (!r.ok) throw new Error('Request failed (' + r.status + ').');
  return r.json();
};
/** Shows what went wrong. In the app, a page whose key is old opens itself again, unless the person locked it. */
export const fail = (e, onPurpose = false) => {
  if (inApp && !onPurpose && (e instanceof Locked || e instanceof Gone)) { $('detail').replaceChildren(el('p', 'muted', 'Connecting to A2A…')); void reconnect(); return; }
  if (e instanceof Locked) {
    const box = el('div', 'center');
    box.append(el('h2', null, 'A2A is locked'), el('p', 'muted', inApp ? 'Your history stays on this computer and keeps recording.' : 'Only the person signed in to this computer can open it. Open the A2A app from the Start menu, or its icon beside the clock.'));
    if (inApp) box.append(button('Open again', () => reconnect(), 'primary'));
    const main = document.querySelector('main') as HTMLElement; main.className = 'locked'; main.replaceChildren(box); refreshPage = null; showAgain = null;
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
/** More pieces than this and a page takes seconds to draw: such a text is shown as it is (FA-05). */
const MAX_PIECES = 10_000;
export function markdown(text: string) {
  const root = el('div', 'md');
  const blocks = parseMarkdown(text) as any[];
  if (blocks.reduce((n, b) => n + 1 + (b.inl?.length ?? 0) + (b.items ?? []).reduce((m, i) => m + 1 + i.length, 0), 0) > MAX_PIECES) { root.append(el('pre', null, text)); return root; }
  for (const b of blocks) {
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
export const SVG = 'http://www.w3.org/2000/svg';
export const svgEl = (tag: string, attrs: Record<string, unknown>): any => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
// The drawing is as wide as the panel, so wide screens are filled instead of a small centred chart (BUG-03).
export const chartWidth = () => Math.max(320, Math.min(1800, ($('detail').clientWidth || 680) - 70));
// Bars stay slim and centred in their slot, however few there are; a few slots are all labelled, many only at the ends.
export const slots = (n: number, w: number): [number, (i: number) => number] => { const slot = w / Math.max(1, n); const bw = Math.max(1, Math.min(44, slot - 2)); return [bw, (i) => i * slot + (slot - bw) / 2]; };
export function axis(svg, rows, labelOf, w, h) {
  const text = (label, x, anchor) => { const t = svgEl('text', { x, y: h + 15, 'text-anchor': anchor, class: 'axis' }); t.textContent = label; svg.append(t); };
  if (rows.length <= 7) rows.forEach((r, i) => text(labelOf(r), (i + 0.5) * w / rows.length, 'middle'));
  else { text(labelOf(rows[0]), 0, 'start'); text(labelOf(rows[rows.length - 1]), w, 'end'); }
}
export function table(headers, rows, extra = '') {
  const t = el('table', 'utable ' + extra); const head = el('tr'); for (const h of headers) head.append(el('th', null, h)); t.append(head);
  for (const r of rows) { const tr = el('tr'); for (const c of r.cells) { const td = el('td'); // In a row that opens something, the first cell is a button, so the keyboard reaches it; its click is the row's.
    const into = r.onclick && !tr.childElementCount ? el('button', 'cell') : td; if (into !== td) { into.type = 'button'; td.append(into); }
    into.append(c); tr.append(td); } if (r.onclick) { tr.className = 'click'; tr.onclick = r.onclick; } t.append(tr); }
  return t;
}
export const dayKey = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
export const dayName = (key: string, long = false) => new Date(key + 'T00:00:00').toLocaleDateString([], long ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' });
export const todayKey = () => dayKey(new Date());
export const dur = (msv) => { const m = Math.round(msv / 60000); return m < 60 ? m + ' min' : (m / 60).toFixed(1) + ' h'; };

/** A JSON request body. */
export const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
export const button = (text: string, onclick: (e: MouseEvent) => unknown, cls?: string) => {
  const b = el('button', cls, text); b.type = 'button';
  b.onclick = (e) => { try { const r = onclick(e); if (r instanceof Promise) r.catch(fail); } catch (error) { fail(error); } };
  return b;
};

// ---------- pages
/** The sidebar's pages, and the notifications behind the bell: title and one line about it. */
const PAGES: Record<string, [string, string]> = {
  overview: ['Overview', 'What your agents are doing, and what happened today.'],
  live: ['Live agents', 'Every open agent, grouped by what it needs. A2A only looks; it never acts on an agent.'],
  usage: ['Token usage', 'Tokens and estimated API cost, as the agents report them.'],
  parallel: ['Parallel activity', 'When several agents worked at the same time.'],
  convos: ['Conversations', 'Your prompts and the agents’ final answers, encrypted on this computer.'],
  projects: ['Projects', 'Each project across all agents.'],
  activity: ['Activity history', 'Where time went, and what the agents did.'],
  library: ['Library', 'Prompts, commands and solutions you saved.'],
  devices: ['Devices and connections', 'The agents on this computer, and the services you connected.'],
  settings: ['Settings', 'Monitoring, recording, notifications and privacy.'],
  notify: ['Notifications', 'What A2A told you about your agents.'],
};
export const PAGE_IDS = Object.keys(PAGES);
let shown = ''; let visit = 0; let showAgain: (() => Promise<unknown>) | null = null;
/** Text fields a person has typed in; those still on the page and not empty would be lost by showing it again. */
const typed = new Set<HTMLInputElement | HTMLTextAreaElement>();
$('detail').addEventListener('input', (e) => { if (e.target.matches('textarea, input:is(:not([type]), [type=text], [type=password], [type=number], [type=url])')) typed.add(e.target); });
/** Asks again for the page that is shown; none for pages that a person works in. */
export let refreshPage: (() => Promise<void>) | null = null;
/** Lets the shown page ask again every few seconds. */
export const keepCurrent = (again: () => Promise<void>) => { refreshPage = again; };
/** The refresh button: the same page again with the same filters, at the same place, with what is known now. */
export async function reloadPage() {
  if (!showAgain || ([...typed].some((t) => t.isConnected && t.value) && !confirm('Refresh this page? What you typed on it is lost.'))) return;
  const top = $('detail').scrollTop; const mine = visit + 1;
  await showAgain();
  if (visit <= mine) $('detail').scrollTop = top; // unless the person went to another page meanwhile
}
/**
 * Shows a page: its title above, its mark in the navigation; only conversations keep the list beside them. `again` shows it as it is
 * now, filters included. The answer tells whether the person is still there.
 */
export function view(id: string, again: () => Promise<unknown>): () => boolean {
  showAgain = again; typed.clear();
  for (const b of PAGE_IDS) { const on = b === id; const e = document.getElementById('nav-' + b); if (!e) continue; e.classList.toggle('on', on); if (on) e.setAttribute('aria-current', 'page'); else e.removeAttribute('aria-current'); }
  $('title').textContent = PAGES[id][0]; $('intro').textContent = PAGES[id][1];
  document.querySelector('main')!.classList.toggle('solo', id !== 'convos');
  if (id !== 'convos') $('detail').replaceChildren(el('p', 'muted', 'Loading…'));
  $('detail').scrollTop = 0; refreshPage = null; shown = id; const mine = ++visit;
  sessionStorage.setItem('a2a-page', id);
  return () => mine === visit;
}
/** An empty page; its title only when it is not the section's own. Returns the container and a function that adds a titled panel. */
export function page(title: string, ...actions: Node[]) {
  const box = el('div', 'usage'); $('detail').replaceChildren(box);
  const head = el('div', 'bar'); if (title !== PAGES[shown]?.[0]) head.append(el('h2', 'title', title)); head.append(...actions); if (head.childElementCount) box.append(head);
  const panel = (name: string | null, ...children: (Node | string)[]) => { const s = el('section', 'task'); if (name) s.append(el('h2', null, name)); s.append(...children); box.append(s); return s; };
  return { box, head, panel };
}
/** Draws a page and keeps it current while it is shown: again only when the answer changed, or the minute ("2 min ago"). */
export async function current(here: () => boolean, load: () => Promise<any>, draw: (answer: any) => void) {
  let last = ''; let stamp = '';
  const run = async () => {
    // Nothing written since, and the minute is the same: nothing to work out again.
    const heard = (await api('/api/status')).changes + ':' + Math.floor(Date.now() / 60_000); if (heard === stamp) return;
    const answer = await load(); if (!here()) return; stamp = heard;
    const now = JSON.stringify(answer, (key, value) => (key === 'generated_at' ? undefined : value)) + Math.floor(Date.now() / 60_000); if (now === last) return;
    const d = $('detail'); const top = d.scrollTop; const key = (document.activeElement as HTMLElement | null)?.dataset?.key; const first = last === ''; last = now;
    draw(answer);
    if (!first) { d.scrollTop = top; if (key) (d.querySelector('[data-key="' + CSS.escape(key) + '"]') as HTMLElement | null)?.focus({ preventScroll: true }); }
  };
  await run(); if (here()) refreshPage = run;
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
/** One part of each bar: its key in the values, its name and its colour. */
export type BarPart = readonly [key: string, name: string, color: string];
/** Bars per day (or `each`), stacked; the legend names the parts that appear. `what` says it all to a screen reader. */
export function stackedBars(days: { day: string }[], valuesOf: (day) => Record<string, number>, parts: readonly BarPart[], what: string, format: (n: number) => string = String, none = 'none') {
  const shown = parts.filter(([k]) => days.some((d) => valuesOf(d)[k]));
  const total = (d) => shown.reduce((sum, [k]) => sum + (valuesOf(d)[k] || 0), 0);
  const max = Math.max(1, ...days.map(total)); const w = chartWidth(), h = 120; const [bw, x] = slots(days.length, w);
  const svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + (h + 18), class: 'chart', role: 'img', 'aria-label': what });
  days.forEach((d, i) => {
    let y = h; const v = valuesOf(d);
    for (const [k, , color] of shown) {
      const bh = ((v[k] || 0) / max) * h; if (bh <= 0) continue; y -= bh;
      const rect = svgEl('rect', { x: x(i), y, width: bw, height: bh, rx: 2 }); rect.style.fill = color; svg.append(rect);
    }
    // The whole slot answers to the pointer, so a short bar is as easy to read as a tall one.
    const hit = svgEl('rect', { x: (i * w) / days.length, y: 0, width: w / days.length, height: h, class: 'hit' });
    const tip = svgEl('title', {}); tip.textContent = d.day + ': ' + (shown.filter(([k]) => v[k]).map(([k, name]) => name + ' ' + format(v[k] as number)).join(', ') || none); hit.append(tip); svg.append(hit);
  });
  axis(svg, days, (d) => d.day, w, h);
  const legend = el('div', 'legend tight'); for (const [, name, color] of shown) { const s = el('span', null, name); s.style.setProperty('--c', color); legend.append(s); }
  const box = el('div'); box.append(legend, svg);
  return { box, legend, total };
}
/** Bars per day (or `each`), stacked by agent. */
export function agentBars(days: { day: string }[], valuesOf: (day) => Record<string, number>, unit: string, format: (n: number) => string = String, each = 'day', none = 'none') {
  const { box, legend, total } = stackedBars(days, valuesOf, Object.keys(NAME).map((a) => [a, NAME[a] as string, AGENT_COLOR[a] as string] as const), unit + ' per ' + each + ', by agent', format, none);
  const top = days.reduce((a, d) => (total(d) > total(a) ? d : a), days[0]); if (top && total(top)) legend.append(el('em', 'muted', 'Highest: ' + format(total(top)) + ', ' + top.day));
  return box;
}

export const STATE: Record<string, string> = { working: 'Working', needs_approval: 'Needs approval', your_turn: 'Your turn', failed: 'Failed', ended: 'Ended', quiet: 'Quiet, no final message', empty: 'Nothing recorded' };
