/** Live agents (D-094): every open session, grouped by what it needs. Looking only; nothing here acts on an agent. */

import { api, current, el, NAME, page, select, view } from './dom.js';
import { mark } from './conversations.js';
import { sessionCards, sessionRows } from './overview.js';

const chosen = { provider: '', project: '' };

export async function liveView() {
  mark(null); const here = view('live', liveView);
  await current(here, () => api('/api/live'), (all) => {
    const { box } = page('Live agents');
    const every = Object.values<any[]>(all).flat();
    const pick = (key: 'provider' | 'project', label: string, options: [string, string][]) => {
      const s = select([['', label], ...options], chosen[key]); s.setAttribute('aria-label', label); s.dataset.key = key;
      if (s.selectedIndex < 0) { chosen[key] = ''; s.value = ''; }
      s.onchange = () => { chosen[key] = s.value; draw(); }; return s;
    };
    const filters = el('div', 'inline'); const groups = el('div', 'groups');
    filters.append(pick('provider', 'All agents', Object.entries(NAME)), pick('project', 'All projects', [...new Set<string>(every.map((r) => r.project).filter(Boolean))].sort().map((p) => [p, p])));
    const draw = () => {
      const of = (rows) => rows.filter((r) => (!chosen.provider || r.provider === chosen.provider) && (!chosen.project || r.project === chosen.project));
      const group = (title: string, rows, empty: string, list: (rows) => Node, hint = '') => {
        const s = el('section'); const head = el('div', 'grouphead'); head.append(el('h2', rows.length ? null : 'none', title));
        if (rows.length) { head.append(el('span', 'muted', String(rows.length))); if (hint) head.append(el('span', 'hint', hint)); s.append(head, list(rows)); } else { head.append(el('span', 'faint', empty)); s.append(head); }
        return s;
      };
      const rows = (r) => { const p = el('div', 'task'); p.append(sessionRows(r)); return p; };
      groups.replaceChildren(
        group('Needs your attention', of(all.attention), 'Nothing is waiting for an approval, and nothing has failed.', sessionCards),
        group('Working now', of(all.working), 'No agent is working.', sessionCards),
        group('Your turn', of(all.your_turn), 'No finished session is waiting for you.', rows, 'Finished their last turn, in the last two days'),
        group('Quiet', of(all.quiet), 'No session stopped without a final message.', rows, 'No activity for a while and no final message'),
        group('Recently ended', of(all.ended), 'No session ended in the last 24 hours.', rows, 'Last 24 hours'),
      );
    };
    draw(); box.append(filters, groups);
  });
}
