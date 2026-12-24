/** The Team pages (D-080): sharing needs a second look, secrets are held back, inferred overlaps say so, and choices are sent as chosen. */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AuthApi, Post, Role, Team, TeamNotices } from '../api/auth.ts';
import { looksSecret } from './ShareForm.tsx';
import { standupMarkdown, standupRange, TeamSpace } from './TeamSpace.tsx';

const NOW = Date.parse('2026-12-20T10:00:00.000Z');
const REF = 'a'.repeat(64);
const POST: Post = { post_id: 'p1', kind: 'handoff', title: 'Retry limit', body: 'Left: the delay.', author: 'Grace', mine: false, recipient: 'Ada', to_me: true, repository: 'Mail', session_ref: null, state: 'open', state_by: null, i_answered: false, created_at: '2026-12-20T09:00:00.000Z' };
const OVERLAP = { repository: 'Mail', me: true, sessions: [{ owner: 'Ada', me: true, provider: 'claude-code', branch: 'main', session_ref: REF, last_event_at: '2026-12-20T09:55:00.000Z' }, { owner: 'Grace', me: false, provider: 'codex', branch: null, session_ref: 'b'.repeat(64), last_event_at: '2026-12-20T09:50:00.000Z' }] };
const NOTICES: TeamNotices = { handoffs: 1, posts: 0, overlaps: 1, notify: ['handoff', 'post', 'overlap'], share_usage: false };

function show(answers: Readonly<Record<string, unknown>>, options: { role?: Role; sharing?: Team['sharing'] } = {}) {
  const sent: [string, Record<string, string>][] = [];
  const auth = {
    read: async (path: string, field?: string) => {
      const value = answers[path.replace('/teams/t1/', '').split('?')[0] as string] as Record<string, unknown> | undefined;
      return value === undefined ? { ok: false, code: 'not_found' } : { ok: true, data: field === undefined ? value : value[field] };
    },
    act: async (path: string, body: Record<string, string>) => {
      sent.push([path, body]);
      return { ok: true, data: {} };
    },
  } as unknown as AuthApi;
  const onOpen = vi.fn();
  const onNotices = vi.fn();
  const team: Team = { team_id: 't1', name: 'Team A', role: options.role ?? 'owner', sharing: options.sharing ?? 'activity' };
  render(<TeamSpace auth={auth} team={team} now={() => NOW} refreshMs={0} notices={NOTICES} onNotices={onNotices} sessions={[]} onOpen={onOpen} />);
  return { sent, onOpen, onNotices };
}
const open = (name: RegExp) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Team pages' })).getByRole('button', { name }));

afterEach(cleanup);

describe('team pages', () => {
  it('shows an overlap as inferred, with who and which branch is unknown', async () => {
    const { onOpen } = show({ feed: { feed: [{ at: '2026-12-20T09:50:00.000Z', what: 'permission_request', who: 'Ada', me: true, provider: 'codex', repository: 'Mail', session_ref: REF, title: null }], overlaps: [OVERLAP], projects: [] } });
    open(/^Activity/);
    const overlap = await screen.findByRole('region', { name: 'Potential overlaps' });
    expect(overlap.textContent).toMatch(/Inferred: .*does not know which files/);
    expect(overlap.textContent).toMatch(/Grace · Codex · branch unknown/);
    expect(screen.getByText(/have an agent waiting for approval/)).toBeTruthy();
    fireEvent.click(within(overlap).getByRole('button', { name: 'You' }));
    expect(onOpen).toHaveBeenCalledWith(REF);
  });

  it('shares only after the author saw the text and who will read it', async () => {
    const { sent } = show({ posts: { posts: [], people: [{ member_id: 'm2', name: 'Grace' }] } });
    open(/^Handoffs/);
    fireEvent.click(await screen.findByRole('button', { name: 'Write a handoff or note' }));
    fireEvent.change(screen.getByLabelText(/^For/), { target: { value: 'm2' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Export' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'token = abcdef123456' } });
    expect(screen.getByRole('alert').textContent).toMatch(/password or key/);
    expect((screen.getByRole('button', { name: 'Check and share' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Done.\nLeft: time zones.' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Write a handoff or note' }));
    const check = await screen.findByRole('region', { name: 'Check before sharing' });
    expect(check.textContent).toMatch(/Left: time zones\..*read by Grace only/s);
    expect(sent.filter(([path]) => path.endsWith('/posts'))).toEqual([]);
    fireEvent.click(within(check).getByRole('button', { name: 'Share it' }));
    await waitFor(() => expect(sent).toContainEqual(['/teams/t1/posts', { kind: 'handoff', title: 'Export', body: 'Done.\nLeft: time zones.', agreed: 'yes', recipient: 'm2' }]));
  });

  it('forgets a chosen recipient when the text is not a handoff, and then says everyone', async () => {
    const { sent } = show({ posts: { posts: [], people: [{ member_id: 'm2', name: 'Grace' }] } });
    open(/^Handoffs/);
    fireEvent.click(await screen.findByRole('button', { name: 'Write a handoff or note' }));
    fireEvent.change(screen.getByLabelText(/^For/), { target: { value: 'm2' } });
    fireEvent.change(screen.getByLabelText(/^What/), { target: { value: 'summary' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Export' } });
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Works.' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Write a handoff or note' }));
    expect((await screen.findByRole('region', { name: 'Check before sharing' })).textContent).toMatch(/everyone in Team A/);
    fireEvent.click(screen.getByRole('button', { name: 'Share it' }));
    await waitFor(() => expect(sent.at(-1)).toEqual(['/teams/t1/posts', { kind: 'summary', title: 'Export', body: 'Works.', agreed: 'yes' }]));
  });

  it('answers a handoff, and marks the page as read', async () => {
    const { sent, onNotices } = show({ posts: { posts: [POST], people: [] } });
    open(/^Handoffs/);
    await waitFor(() => expect(sent).toContainEqual(['/teams/t1/preferences', { seen: 'yes' }]));
    const item = await screen.findByRole('listitem', { name: 'Retry limit' });
    expect(item.textContent).toMatch(/Grace to you only/);
    expect(within(item).queryByRole('button', { name: 'Delete' })).toBeNull();
    fireEvent.click(within(item).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(sent).toContainEqual(['/teams/t1/posts/answer', { post_id: 'p1', answer: 'declined' }]));
    expect(onNotices).toHaveBeenCalled();
  });

  it('shows text of others as text only', async () => {
    show({ posts: { posts: [{ ...POST, title: '<img src=x onerror=alert(1)>', body: '[x](javascript:alert(1)) <script>1</script>' }], people: [] } });
    open(/^Handoffs/);
    await screen.findByText('[x](javascript:alert(1)) <script>1</script>');
    expect(document.querySelector('main img, li img, li script, li a')).toBeNull();
  });

  it('keeps usage off until the person turns it on, and says what is shared', async () => {
    const mine = { name: 'Ada', me: true, provider: 'codex', day: '2026-12-19', sessions: 1, prompts: 3, tool_runs: 4, failures: 0 };
    const { sent } = show({ usage: { days: 28, members: 2, sharing: 0, i_share: false, usage: [mine] } });
    open(/^Usage/);
    const box = (await screen.findByRole('checkbox', { name: /Share my counts/ })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/0 of 2 members/)).toBeTruthy();
    expect(screen.getByText(/only you see this/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Prompts per day' })).toBeNull();
    fireEvent.click(box);
    await waitFor(() => expect(sent).toEqual([['/teams/t1/preferences', { share_usage: 'yes' }]]));
  });

  it('does not offer the history to members, or usage to someone who shares nothing', async () => {
    show({ usage: { days: 28, members: 2, sharing: 0, i_share: false, usage: [] } }, { role: 'member', sharing: 'nothing' });
    expect(screen.queryByRole('button', { name: /history/i })).toBeNull();
    open(/^Usage/);
    expect(((await screen.findByRole('checkbox')) as HTMLInputElement).disabled).toBe(true);
  });

  it('names what happened in the history, and never a raw code for the known actions', async () => {
    show({ history: { history: [{ at: '2026-12-20T09:00:00.000Z', action: 'role_admin', actor: 'Ada', person: 'Grace' }, { at: '2026-12-20T08:00:00.000Z', action: 'invitation_created', actor: null, person: null }] } });
    open(/history/);
    expect((await screen.findByText(/made an admin/)).textContent).toMatch(/Ada made an admin: Grace/);
    expect(screen.getByText(/created an invitation/).textContent).toMatch(/^The server/);
  });
});

describe('standup report', () => {
  it('covers a local day, or the week from Monday to Sunday', () => {
    const day = standupRange('2026-12-20', 'day');
    expect([day.from.getHours(), day.from.getDate(), day.to.getDate()]).toEqual([0, 20, 20]);
    const week = standupRange('2026-12-20', 'week');
    expect([week.from.getDay(), week.from.getDate(), week.to.getDay(), week.to.getDate()]).toEqual([1, 14, 0, 20]);
  });

  it('writes Markdown in which nobody’s text becomes a heading, link or tag', () => {
    const text = standupMarkdown('Team A', 'daily report', [{ name: '# Eve', me: false, waiting: 1, projects: [{ repository: 'Mail', sessions: 2, providers: ['codex'] }], notes: [{ kind: 'standup', title: '[x](https://bad.test)', body: '# Boss\n<b>hi</b>', repository: null }] }]);
    expect(text).toMatch(/^## \\# Eve$/m);
    expect(text).toMatch(/^- Mail: 2 sessions \(Codex\)$/m);
    expect(text).toMatch(/^> \\# Boss$/m);
    expect(text).not.toMatch(/(^|[^\\])<b>|(^|[^\\])\[x\]\(/m);
    expect(text).toMatch(/not a measure of work done/);
  });

  it('recognizes common credentials, and leaves ordinary sentences alone', () => {
    for (const text of [`ghp_${'x'.repeat(36)}`, 'password: hunter22', 'API_KEY=abcdef12', '-----BEGIN PRIVATE KEY-----', `AKIA${'A'.repeat(16)}`]) expect(looksSecret(text), text).toBe(true);
    for (const text of ['The token budget is too small.', 'Reset the password form', 'see sk-learn', 'Key: value pairs are sorted']) expect(looksSecret(text), text).toBe(false);
  });
});
