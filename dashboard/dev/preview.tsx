/**
 * Design preview with synthetic data (D-072): the real components over in-memory answers, never a real server.
 * Served by `npm run dev` only, at /dev/preview.html; `npm run build` starts from index.html and leaves it out.
 *
 *   ?view=overview|live|team|history|personal|devices|settings
 *   &mode=team (default) | signed_out | development
 *   &scenario=fixtures (default) | calm | loading | empty | disconnected | error
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import type { Account, AuthApi, AuthOptions, AuthResult, AuthState } from '../src/api/auth.ts';
import { VIEWS, type View } from '../src/components/Sidebar.tsx';
import { createFixtureApi, SCENARIOS, type Scenario } from '../src/fixtures/fixture-api.ts';
import { Root } from '../src/Root.tsx';
import '../src/index.css';
import { calmData, previewData } from './data.ts';

const query = new URLSearchParams(window.location.search);
const pick = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => allowed.find((v) => v === query.get(name)) ?? fallback;
const mode = pick('mode', ['team', 'signed_out', 'development'] as const, 'team');
const scenario = pick('scenario', [...SCENARIOS, 'calm'] as const, 'fixtures');
const view = pick<View>('view', VIEWS, 'overview');

const ACCOUNT: Account = {
  user: { login: 'ada', display_name: 'Ada Lind', email: 'ada@example.com', has_password: true },
  teams: [
    { team_id: 't1', name: 'Harbour Studio', role: 'owner', sharing: 'status_only' },
    { team_id: 't2', name: 'Side projects', role: 'member', sharing: 'nothing' },
  ],
};
const OPTIONS: AuthOptions = { signup: 'open', register: true, email: true, providers: ['google', 'github'] };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const ANSWERS: Readonly<Record<string, unknown>> = {
  '/teams/t1/people': [
    { name: 'Ada Lind', role: 'owner', me: true, shares: true, connected: true, last_seen_at: ago(0), claude_code: 5, codex: 2, antigravity: 1, working: 3, needs_attention: 2 },
    { name: 'Tomas Reyes', role: 'admin', me: false, shares: true, connected: true, last_seen_at: ago(0), claude_code: 1, codex: 1, antigravity: 0, working: 1, needs_attention: 0 },
    { name: 'Noor Haddad', role: 'member', me: false, shares: true, connected: false, last_seen_at: ago(190), claude_code: 0, codex: 0, antigravity: 0 },
    { name: 'Jonas Weber', role: 'member', me: false, shares: false },
  ],
  '/teams/t1/projects': [
    { repository: 'harbour-web', shared: true },
    { repository: 'billing-service', shared: false },
  ],
  '/teams/t1/invitations': [{ invitation_id: 'i1', role: 'member', email: 'sam@example.com', max_uses: 1, uses: 0, expires_at: ago(-7200), created_by: 'ada' }],
  '/auth/account': {
    sessions: [
      { session_id: 's1', client: 'Edge on Windows', created_at: ago(9000), last_used_at: ago(0), current: true },
      { session_id: 's2', client: 'Firefox on macOS', created_at: ago(20000), last_used_at: ago(1500), current: false },
    ],
    identities: ['github'],
  },
};
const answer = async <T,>(path: string): Promise<AuthResult<T>> => (path in ANSWERS ? { ok: true, data: ANSWERS[path] as T } : { ok: false, code: 'not_found' });
const state: AuthState = mode === 'team' ? { mode: 'signed_in', account: ACCOUNT } : { mode };

const auth: AuthApi = {
  act: answer,
  read: answer,
  state: async () => state,
  options: async () => OPTIONS,
  login: async () => ({ ok: true, data: ACCOUNT }),
  accept: async () => ({ ok: true, data: ACCOUNT }),
  logout: async () => {},
  invite: async () => ({ ok: true, data: { token: 'B'.repeat(43), expires_at: ago(-10080) } }),
  enrollmentCode: async () => ({ ok: true, data: { code: 'C'.repeat(22), expires_at: ago(-15) } }),
  devices: async () => ({
    ok: true,
    data: [
      { reporter_id: 'r1', label: 'Studio desktop', owner: 'Ada Lind', team_id: 't1', mine: true, enrolled_at: ago(30000), rotated_at: ago(500), revoked_at: null },
      { reporter_id: 'r2', label: 'Travel laptop', owner: 'Ada Lind', team_id: 't1', mine: true, enrolled_at: ago(12000), rotated_at: ago(500), revoked_at: null },
    ],
  }),
  members: async () => ({
    ok: true,
    data: [
      { login: 'ada', display_name: 'Ada Lind', role: 'owner' },
      { login: 'tomas', display_name: 'Tomas Reyes', role: 'admin' },
      { login: 'noor', display_name: 'Noor Haddad', role: 'member' },
    ],
  }),
  removeMember: async () => ({ ok: true, data: {} }),
  setSharing: async () => ({ ok: true, data: {} }),
  revokeDevice: async () => ({ ok: true, data: {} }),
} as AuthApi;

const data = scenario === 'calm' ? calmData() : previewData();
const api = createFixtureApi({ data, scenario: scenario === 'calm' ? 'fixtures' : (scenario as Scenario) });

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <Root api={api} auth={auth} hash="" clearHash={() => {}} initialView={view} />
    </StrictMode>,
  );
}
