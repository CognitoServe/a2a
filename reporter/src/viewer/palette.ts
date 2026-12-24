/** The command palette (D-075): every page and action, and one search over the person's own data. Ctrl K. */

import { ago, api, el, fail, NAME, plural } from './dom.js';
import { openAt } from './conversations.js';
import { githubView, KIND_ONE } from './github.js';
import { kindName, openItem } from './library.js';

export interface Command { readonly label: string; readonly hint?: string; readonly run: () => unknown }

export function openPalette(commands: readonly Command[], projectView: ((name: string) => unknown) | null) {
  if (document.querySelector('dialog.palette')) return;
  const d = el('dialog', 'palette'); d.setAttribute('aria-label', 'Search and commands');
  const input = el('input'); input.type = 'search'; input.placeholder = 'Search everything, or go to a page'; input.autocomplete = 'off';
  for (const [k, v] of Object.entries({ role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-label': 'Search everything, or type a command' })) input.setAttribute(k, v);
  const list = el('ul'); list.id = 'palette-list'; list.setAttribute('role', 'listbox');
  d.append(input, list, el('p', 'muted small', 'Arrow keys to choose, Enter to open, Escape to close. Search stays on this computer.'));
  let options: { li: any; run: () => unknown }[] = []; let at = 0; let asked = 0; let timer: ReturnType<typeof setTimeout>;

  const choose = (i: number) => {
    at = options.length ? (i + options.length) % options.length : 0;
    options.forEach((o, n) => o.li.setAttribute('aria-selected', String(n === at)));
    const li = options[at]?.li; if (li) { input.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  };
  const go = (o) => { d.close(); try { const r = o.run(); if (r instanceof Promise) r.catch(fail); } catch (e) { fail(e); } };
  const draw = (groups: [string, Command[]][]) => {
    options = []; list.replaceChildren();
    for (const [name, items] of groups) {
      if (!items.length) continue;
      const head = el('li', 'group', name); head.setAttribute('role', 'presentation'); list.append(head);
      for (const c of items) {
        const li = el('li'); li.id = 'palette-' + options.length; li.setAttribute('role', 'option');
        li.append(el('span', 't', c.label)); if (c.hint) li.append(el('span', 'muted small', c.hint));
        const o = { li, run: c.run }; li.onclick = () => go(o); const n = options.length; li.onmousemove = () => { if (at !== n) choose(n); };
        options.push(o); list.append(li);
      }
    }
    if (!options.length) list.append(el('li', 'group', 'Nothing found. Search finds whole words.'));
    choose(0);
  };
  const update = async () => {
    const q = input.value.trim(); const mine = ++asked;
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = commands.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)));
    if (!q) { draw([['Go to', matching]]); return; }
    const r = await api('/api/everything?q=' + encodeURIComponent(q));
    if (mine !== asked || !d.open) return; // a newer search has been started
    draw([
      ['Go to', matching],
      ['Projects', projectView ? r.projects.map((p) => ({ label: p, run: () => projectView(p) })) : []],
      ['Library', r.library.map((i) => ({ label: i.title, hint: [kindName(i.kind), i.project].filter(Boolean).join(' · '), run: () => openItem(i.id) }))],
      ['GitHub', r.github.map((i) => ({ label: i.title, hint: KIND_ONE[i.kind] + (i.kind === 'commit' || i.kind === 'run' ? '' : ' #' + i.ref) + ' · ' + i.repo, run: () => githubView(i.repo, i.kind) }))],
      ['Conversations', r.conversations.map((c) => ({ label: c.title || 'Untitled', hint: [NAME[c.provider], c.project, plural(c.turns, 'turn'), ago(c.last_at)].filter(Boolean).join(' · '), run: () => openAt(c.session_ref, c.seq) }))],
    ]);
  };
  input.oninput = () => { clearTimeout(timer); timer = setTimeout(() => update().catch((e) => { d.close(); fail(e); }), 140); };
  d.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); choose(at + 1); } else if (e.key === 'ArrowUp') { e.preventDefault(); choose(at - 1); } else if (e.key === 'Enter' && options[at]) { e.preventDefault(); go(options[at]); }
  };
  d.onclick = (e) => { if (e.target === d) d.close(); };
  d.onclose = () => d.remove();
  document.body.append(d); d.showModal(); update().catch(fail); input.focus();
}
