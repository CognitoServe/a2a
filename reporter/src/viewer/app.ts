/**
 * The entry of A2A's one dashboard (D-094): takes the run's token out of the address, wires the navigation and opens the
 * first page. Addresses: `#<token>` unlocks this origin; `#session=<ref>&turn=<n>` opens a conversation (notifications do).
 */

import { $, api, fail, Gone, Locked, Missing, PAGE_IDS, refreshPage, reloadPage } from './dom.js';
import { activityView } from './activity.js';
import { current, missing, openAt, refresh, refreshList, showFiltered, status } from './conversations.js';
import { devicesView } from './devices.js';
import { githubView } from './github.js';
import { addTab, budgetsView, compareView, patternsView } from './insights.js';
import { editItem, libraryView } from './library.js';
import { liveView } from './live.js';
import { notificationsView } from './notifications.js';
import { overviewView, setUnread } from './overview.js';
import { openPalette, type Command } from './palette.js';
import { parallelView } from './parallel.js';
import { projectsView, projectView } from './projects.js';
import { openReport } from './reports.js';
import { settingsView } from './settings.js';
import { usageView } from './usage.js';

const TOKEN = /^[0-9a-f]{64}$/;
const SESSION = /^session=([0-9a-f]{64})(?:&turn=(\d{1,9}))?$/;

/** Acts on the address and clears it, so that neither a token nor a session stays in the browser's history. */
function fromAddress(): { ref: string; turn: number | null } | null {
  const hash = location.hash.slice(1); if (!hash) return null;
  history.replaceState(null, '', location.pathname);
  if (TOKEN.test(hash)) { localStorage.setItem('a2a-token', hash); return null; }
  const m = SESSION.exec(hash);
  return m ? { ref: m[1], turn: m[2] ? Number(m[2]) : null } : null;
}

const openWanted = ({ ref, turn }: { ref: string; turn: number | null }) => openAt(ref, turn).catch((e) => (e instanceof Missing ? missing() : fail(e)));
const conversationsView = () => (current ? openAt(current.ref) : showFiltered({}));

addTab('usage', 'Tokens', () => usageView()); addTab('compare', 'Compare', () => compareView()); addTab('budgets', 'Budgets', budgetsView); addTab('patterns', 'Recurring failures', patternsView);

const pages: Record<string, () => Promise<unknown>> = { overview: overviewView, live: liveView, usage: () => usageView(), parallel: () => parallelView(), convos: conversationsView, projects: projectsView, activity: () => activityView(), library: libraryView, devices: devicesView, settings: settingsView };
for (const id of PAGE_IDS) { const b = document.getElementById('nav-' + id); if (b) b.onclick = () => pages[id]().catch(fail); }
$('notify').onclick = () => notificationsView().catch(fail);
$('refresh').onclick = async () => {
  const b = $('refresh'); if (b.getAttribute('aria-busy') === 'true') return;
  b.setAttribute('aria-busy', 'true'); // turns while it loads, half a second at least, so that a quick answer is seen too
  await Promise.all([Promise.all([reloadPage(), status(), unread()]).catch(fail), new Promise((done) => { setTimeout(done, 500); })]);
  b.removeAttribute('aria-busy');
};

const commands: Command[] = [
  { label: 'Overview', run: overviewView },
  { label: 'Live agents', run: liveView },
  { label: 'Parallel activity', run: () => parallelView() },
  { label: 'Conversations', run: () => showFiltered({}) },
  { label: 'Projects and folders', run: projectsView },
  { label: 'Devices and connections', run: devicesView },
  { label: 'Settings', run: settingsView },
  { label: 'Library', run: libraryView },
  { label: 'New library item', run: () => editItem({}, () => libraryView()) },
  { label: 'GitHub', run: () => githubView() },
  { label: 'Daily report', run: () => openReport() },
  { label: 'Weekly report', run: () => openReport({ period: 'week' }) },
  { label: 'Activity history', run: () => activityView() },
  { label: 'Token usage', run: () => usageView() },
  { label: 'Compare agents, models and sessions', run: () => compareView() },
  { label: 'Budgets', run: budgetsView },
  { label: 'Recurring failures', run: patternsView },
  { label: 'Notifications and their settings', run: notificationsView },
  { label: 'Refresh this page', run: () => $('refresh').click() },
  { label: 'Pause or resume recording', run: () => $('toggle').click() },
];
const palette = () => openPalette(commands, projectView);
$('palette').onclick = palette;
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); } });
window.addEventListener('hashchange', () => { const wanted = fromAddress(); if (wanted) void openWanted(wanted); else location.reload(); });

const wanted = fromAddress();
// The page a person was on opens again when A2A restarted underneath it; a new window begins with the overview.
const first = pages[sessionStorage.getItem('a2a-page') ?? ''] ?? overviewView;
refresh().then(() => (wanted ? openWanted(wanted) : first())).catch(fail);

const unread = () => api('/api/unread').then((r) => setUnread(r.unread)).catch(() => {});
const idle = () => !document.hidden && !document.querySelector('dialog[open], main.locked');
/** A2A ended or its key changed: the app opens the page again. Anything else waits for the next try. */
const lost = (e) => { if (e instanceof Gone || e instanceof Locked) fail(e); };
setInterval(() => { if (idle()) refreshPage?.().catch(lost); }, 5_000);
setInterval(() => {
  if (!idle()) return;
  status().then(refreshList).catch(lost);
  void unread();
}, 10_000);
