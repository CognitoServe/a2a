/** GitHub, read-only (D-078): the connection, the chosen repositories, and which sessions may belong to what. */

import { $, ago, api, button, el, facts, field, json, NAME, page, plural, select, view, when } from './dom.js';
import { mark, openAt } from './conversations.js';

const KIND: Record<string, string> = { pull: 'Pull requests', issue: 'Issues', commit: 'Commits', run: 'CI runs' };
export const KIND_ONE: Record<string, string> = { pull: 'Pull request', issue: 'Issue', commit: 'Commit', run: 'CI run' };
const STATE_TEXT: Record<string, [string, string]> = { open: ['Open', 'busy'], draft: ['Draft', ''], merged: ['Merged', 'good'], closed: ['Closed', ''], success: ['Passed', 'good'], failure: ['Failed', 'bad'], timed_out: ['Timed out', 'bad'], startup_failure: ['Failed', 'bad'], cancelled: ['Cancelled', ''], skipped: ['Skipped', ''], in_progress: ['Running', 'busy'], queued: ['Queued', 'busy'], action_required: ['Needs action', 'bad'], neutral: ['Neutral', ''] };
const BASIS: Record<string, string> = { branch: 'same branch', mention: 'its number is in the session’s name', time: 'made while the session was active' };
const OUTCOME: Record<string, string> = { not_permitted: 'the token has no permission to read these', not_found: 'not found, or not readable without a token', limited: 'GitHub’s hourly limit is used up', unreachable: 'GitHub could not be reached', token_refused: 'GitHub refused the token; it may have expired' };

/** Items with their sessions. "Confirmed" is only ever the person's own answer; the rest says it is a guess, and why. */
export function githubItems(data, again: () => Promise<unknown>) {
  const box = el('div'); const session = new Map<string, any>(data.sessions.map((s) => [s.session_ref, s]));
  for (const i of data.items) {
    const item = el('div', 'gh'); const [state, tone] = STATE_TEXT[i.state] || [i.state || KIND_ONE[i.kind], ''];
    const a = el('a', null, i.title); if (i.url.startsWith('https://github.com/')) { a.href = i.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    item.append(el('span', 'tag ' + tone, state), a, el('span', 'muted small', [KIND_ONE[i.kind] + (i.kind === 'commit' ? ' ' + i.ref.slice(0, 7) : i.kind === 'run' ? '' : ' #' + i.ref), i.repo, i.author, i.branch, ago(i.updated_at)].filter(Boolean).join(' · ')));
    // Confirmed first; a long list of guesses says little, so only a few are shown.
    const linked = data.associations.filter((x) => x.repo === i.repo && x.kind === i.kind && x.ref === i.ref).sort((a, b) => Number(b.confirmed) - Number(a.confirmed));
    const confirmed = linked.filter((x) => x.confirmed).length, shown = linked.slice(0, Math.max(3, confirmed));
    for (const s of shown) {
      const of = session.get(s.session_ref); if (!of) continue;
      const line = el('div', 'assoc'); const answer = (verdict: string | null) => async () => { await api('/api/github-link', json('PUT', { session_ref: s.session_ref, repo: i.repo, kind: i.kind, ref: i.ref, verdict })); const at = $('detail').scrollTop; await again(); $('detail').scrollTop = at; };
      line.append(s.confirmed ? el('strong', null, 'Confirmed by you:') : el('span', 'guess', 'Possibly (' + BASIS[s.basis] + '):'), button(of.title || 'Untitled', () => openAt(s.session_ref), 'link'), NAME[of.provider]);
      if (s.confirmed) line.append(button('Undo', answer(null), 'quiet-button')); else line.append(button('Confirm', answer('confirmed'), 'quiet-button'), button('Not related', answer('dismissed'), 'quiet-button'));
      item.append(line);
    }
    if (linked.length > shown.length) item.append(el('span', 'muted small', plural(linked.length - shown.length, 'more possible session')));
    box.append(item);
  }
  if (!data.items.length) box.append(el('p', 'muted', 'Nothing to show.'));
  return box;
}

const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
const STALE_MS = 15 * 60_000;

export async function githubView(repo = '', kind = '') {
  mark(null); const here = view('projects', () => githubView(repo, kind));
  let data = await api('/api/github');
  const again = () => githubView(repo, kind);
  const s = data.status;
  const read = async () => { await api('/api/github-read', json('POST', {})); await again(); };
  // Opening the page reads again when what is shown is old. Nothing is read while the page is closed.
  const oldest = Math.min(...s.repos.map((r) => (s.read[r.repo] ? Date.parse(s.read[r.repo].at) : 0)));
  const limited = s.limited_until && Date.parse(s.limited_until) > Date.now();
  if (s.repos.length && Date.now() - oldest > STALE_MS && !limited) { await api('/api/github-read', json('POST', {})).catch(() => null); data = await api('/api/github'); }

  if (!here()) return;
  const { panel } = page('GitHub', ...(s.repos.length ? [button('Refresh', read)] : []));
  const note = el('p', 'error small'); note.setAttribute('role', 'alert');
  const guard = (work: () => Promise<unknown>) => async () => { note.textContent = ''; try { await work(); } catch (e: any) { note.textContent = e.message; } };

  if (data.status.repos.length) {
    const st = data.status; const shown = data.items.filter((i) => (!repo || i.repo === repo) && (!kind || i.kind === kind)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const filters = el('div', 'inline');
    const which = select([['', 'All repositories'], ...st.repos.map((r) => [r.repo, r.repo] as [string, string])], repo); which.onchange = () => githubView(which.value, kind);
    const what = select([['', 'All activity'], ...Object.entries(KIND)], kind); what.onchange = () => githubView(repo, what.value);
    filters.append(field('Repository', which), field('Show', what));
    const problems = st.repos.filter((r) => !repo || r.repo === repo).flatMap((r) => Object.entries<string>(st.read[r.repo]?.outcome || {}).filter(([, o]) => o !== 'ok').map(([k, o]) => r.repo + ', ' + KIND[k].toLowerCase() + ': ' + (OUTCOME[o] || o)));
    const at = st.repos.map((r) => st.read[r.repo]?.at).filter(Boolean).sort()[0];
    panel(kind ? KIND[kind] : 'Repository activity', filters,
      ...problems.map((p) => el('p', 'warn small', p + '.')), ...(limited ? [el('p', 'warn small', 'Requests are possible again ' + when(st.limited_until) + '. A connected account has a much higher limit.')] : []),
      githubItems({ ...data, items: shown.slice(0, 60) }, again),
      el('p', 'muted small', (at ? 'Read ' + ago(at) + '. ' : '') + 'The latest 50 of each kind. "Possibly" is A2A’s guess; only you can confirm that a session belongs to something.'));
  }

  // ---------- repositories
  const { projects } = await api('/api/projects?days=90'); const names = projects.map((p) => p.project);
  const save = (repos) => api('/api/github-repos', json('PUT', { repos }));
  const list = el('div');
  for (const r of s.repos) {
    const row = el('div', 'folder'); const tie = select([['', 'No project'], ...[...new Set([...names, ...(r.project ? [r.project] : [])])].map((n) => [n, n] as [string, string])], r.project || ''); tie.setAttribute('aria-label', 'Project of ' + r.repo);
    tie.onchange = guard(async () => { await save(s.repos.map((x) => (x.repo === r.repo ? { ...x, project: tie.value || null } : x))); await again(); });
    row.append(el('span', null, r.repo), tie, button('Remove', guard(async () => { await save(s.repos.filter((x) => x.repo !== r.repo)); await githubView(); }))); list.append(row);
  }
  const name = el('input'); name.placeholder = 'owner/name'; name.spellcheck = false; name.setAttribute('list', 'gh-available');
  const options = el('datalist'); options.id = 'gh-available';
  if (s.token) api('/api/github-repos').then((r) => { for (const o of r.repos || []) { const x = el('option'); x.value = o; options.append(x); } }).catch(() => {});
  const add = button('Add repository', guard(async () => { const repoName = name.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''); await save([...s.repos, { repo: repoName, project: names.find((n) => n.toLowerCase() === repoName.split('/')[1]?.toLowerCase()) || null }]); await read(); }));
  const row = el('div', 'inline'); row.append(field('Repository', name), add);
  panel('Repositories', list, row, options, note, el('p', 'muted small', 'Tie a repository to a project so that A2A can suggest which sessions belong to its pull requests, issues and commits.'));

  // ---------- account
  if (s.token) panel('Account', facts([['Connected as', s.login], ['Access', 'Reading only: A2A has no code that writes to GitHub']]), button('Disconnect', async () => { if (confirm('Forget the token, the chosen repositories and everything read from GitHub?')) { await api('/api/github-token', json('PUT', { token: null })); await githubView(); } }), el('p', 'muted small', 'Disconnecting deletes the token here. To end its access completely, delete it on GitHub too.'));
  else {
    const steps = el('ol', 'steps'); const page1 = el('a', null, 'Make a fine-grained token on GitHub'); page1.href = TOKEN_PAGE; page1.target = '_blank'; page1.rel = 'noopener noreferrer'; page1.style.color = 'var(--ink)';
    const first = el('li'); first.append(page1, ', with an expiry date.');
    steps.append(first, el('li', null, 'Choose “Only select repositories”.'), el('li', null, 'Give read-only access to: Contents (for commits), Issues, Pull requests, Actions. Nothing else.'), el('li', null, 'Paste it here.'));
    const token = el('input'); token.type = 'password'; token.autocomplete = 'off'; token.placeholder = 'github_pat_…';
    const error = el('p', 'error small'); error.setAttribute('role', 'alert');
    const connect = button('Connect', async () => { error.textContent = ''; const value = token.value; token.value = ''; try { await api('/api/github-token', json('PUT', { token: value })); await again(); } catch (e: any) { error.textContent = e.message; } });
    const line = el('div', 'inline'); line.append(field('Token', token), connect);
    panel('Private repositories', el('p', null, 'Public repositories need no account. To read private ones, connect with a token that can only read:'), steps, line, error, el('p', 'muted small', 'The token is encrypted on this computer and sent only to api.github.com. What A2A reads stays here.'));
  }
}

