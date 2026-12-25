/**
 * Persistence and deduplication tests (Stage 2.2) against a real, isolated PostgreSQL database: event
 * persistence, duplicate batch replay, conflicting event IDs, concurrent ingestion, transaction rollback and
 * sensitive data leakage.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';

import { normalizeClaudeCodeHookInput } from '../../reporter/src/providers/claude-code-hook.js';
import { generateSessionKeyMaterial, importSessionKey } from '../../reporter/src/session-key.js';
import { buildApp, type IngestionResponse } from '../src/app.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { event, newToken, post } from './support/fixtures.js';
import { createCluster, type TestCluster } from './support/pg-cluster.js';

const TOKEN = newToken();
const AUTH = { authorization: `Bearer ${TOKEN}` };

let cluster: TestCluster;
let app: FastifyInstance;
let admin: pg.Client;

before(async () => {
  cluster = await createCluster();
  const databaseUrl = await cluster.createDatabase();
  const pool = createPool(databaseUrl);
  assert.deepEqual(await migrate(pool), { ok: true, applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] });
  app = buildApp({ devToken: TOKEN, pool });
  admin = new pg.Client({ connectionString: databaseUrl });
  admin.on('error', () => {});
  await admin.connect();
});

after(async () => {
  await app?.close();
  await admin?.end().catch(() => {});
  await cluster?.destroy();
});

async function ingest(events: unknown[]): Promise<IngestionResponse> {
  const response = await post(app, { events }, AUTH);
  assert.equal(response.statusCode, 200, response.body);
  return response.json<IngestionResponse>();
}

const SELECT = `SELECT event_id::text, schema_version, provider, session_ref, event_type,
  to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at
  FROM events WHERE event_id = ANY($1::uuid[]) ORDER BY observed_at, event_id`;

async function stored(ids: readonly unknown[]): Promise<Record<string, unknown>[]> {
  return (await admin.query(SELECT, [ids])).rows;
}

async function total(): Promise<number> {
  return (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM events')).rows[0]?.n ?? -1;
}

const ids = (events: readonly Record<string, unknown>[]) => events.map((e) => e['event_id']);
const at = (second: number) => new Date(Date.UTC(2026, 11, 19, 12, 0, 0, second)).toISOString();

describe('event persistence', () => {
  it('stores exactly the six normalized fields of each accepted event', async () => {
    const events = ['session_start', 'tool_use_start', 'agent_stop'].map((event_type, i) => event({ event_type, observed_at: at(i) }));
    const body = await ingest(events);
    assert.deepEqual([body.stored, body.accepted, body.duplicates, body.rejected], [true, 3, 0, 0]);
    assert.deepEqual(await stored(ids(events)), events);
  });

  it('stores labels, and compares them when an event is delivered again', async () => {
    const labelled = event({ schema_version: 2, repository: 'Web shop', branch: 'fix/one' });
    assert.equal((await ingest([labelled])).accepted, 1);
    assert.equal((await ingest([labelled])).duplicates, 1);
    assert.equal((await ingest([{ ...labelled, branch: 'fix/two' }])).rejected, 1);
    const row = (await admin.query('SELECT repository, branch FROM events WHERE event_id = $1', [labelled['event_id']])).rows[0];
    assert.deepEqual(row, { repository: 'Web shop', branch: 'fix/one' });
  });

  it('keeps the schema to the normalized fields plus the receipt time, and reporter contact with no other data', async () => {
    const columns = (await admin.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'events' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    assert.deepEqual(columns, ['event_id', 'schema_version', 'provider', 'session_ref', 'event_type', 'observed_at', 'received_at', 'team_id', 'repository', 'branch', 'activity']);
    const tables = (await admin.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).rows.map((r) => r.table_name);
    assert.deepEqual(tables, ['audit_log', 'contact_gaps', 'device_requests', 'email_tokens', 'enrollment_codes', 'events', 'hidden_projects', 'identities', 'invitations', 'known_browsers', 'login_sessions', 'memberships', 'oauth_states', 'reporter_credentials', 'reporters', 'schema_migrations', 'session_index', 'session_names', 'session_owners', 'session_reporters', 'team_posts', 'teams', 'users']);
    const contact = (await admin.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_name IN ('reporters', 'session_reporters', 'contact_gaps') ORDER BY 1")).rows.map((r) => r.c);
    assert.deepEqual(contact, ['contact_gaps.lost_at', 'contact_gaps.reporter_id', 'contact_gaps.restored_at', 'contact_gaps.team_id', 'reporters.antigravity_hooks', 'reporters.antigravity_processes', 'reporters.antigravity_version', 'reporters.claude_code_hooks', 'reporters.claude_code_processes', 'reporters.claude_code_version', 'reporters.codex_hooks', 'reporters.codex_processes', 'reporters.codex_version', 'reporters.integrations_at', 'reporters.last_seen_at', 'reporters.processes_at', 'reporters.reporter_id', 'reporters.team_id', 'session_reporters.reporter_id', 'session_reporters.session_ref', 'session_reporters.team_id']);
    // Phase 2 (D-068 to D-070): what is stored about people and their sign-ins. No network address, device detail or profile.
    const people = (await admin.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_name IN ('users', 'identities', 'known_browsers', 'login_sessions', 'device_requests', 'hidden_projects') ORDER BY 1")).rows.map((r) => r.c);
    assert.deepEqual(people, ['device_requests.code_hash', 'device_requests.created_at', 'device_requests.expires_at', 'device_requests.label', 'device_requests.secret_hash', 'device_requests.state', 'device_requests.team_id', 'device_requests.user_id', 'hidden_projects.repository', 'hidden_projects.team_id', 'hidden_projects.user_id', 'identities.created_at', 'identities.provider', 'identities.subject', 'identities.user_id', 'known_browsers.browser_hash', 'known_browsers.created_at', 'known_browsers.failed_logins', 'known_browsers.failures_since', 'known_browsers.last_used_at', 'known_browsers.user_id', 'login_sessions.authenticated_at', 'login_sessions.client', 'login_sessions.created_at', 'login_sessions.expires_at', 'login_sessions.idle_seconds', 'login_sessions.last_used_at', 'login_sessions.revoked_at', 'login_sessions.session_hash', 'login_sessions.session_id', 'login_sessions.user_id', 'users.created_at', 'users.display_name', 'users.email', 'users.failed_logins', 'users.failures_since', 'users.locked_until', 'users.login', 'users.password_hash', 'users.user_id']);
    const unique = await admin.query("SELECT 1 FROM pg_constraint WHERE conrelid = 'events'::regclass AND contype = 'p' AND conkey = ARRAY[8, 1]::smallint[]");
    assert.equal(unique.rowCount, 1, 'event_id is unique within its team (primary key team_id, event_id)');
  });

  it('stores a batch of the maximum size and every boundary timestamp', async () => {
    const events = Array.from({ length: 1000 }, () => event());
    events[0] = event({ observed_at: '0001-01-01T00:00:00.000Z' });
    events[1] = event({ observed_at: '9999-12-31T23:59:59.999Z' });
    assert.equal((await ingest(events)).accepted, 1000);
    const boundary = await stored(ids(events.slice(0, 2)));
    assert.equal(boundary[0]?.['observed_at'], '0001-01-01T00:00:00.000Z');
    // A time that has not come yet becomes the time of arrival (PR-16).
    assert.ok(Math.abs(Date.parse(String(boundary[1]?.['observed_at'])) - Date.now()) < 60_000);
  });

  it('refuses a row that bypasses validation (database constraint as a second line)', async () => {
    await assert.rejects(admin.query("INSERT INTO events (team_id, event_id, schema_version, provider, session_ref, event_type, observed_at) VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), 1, 'claude-code', 'not-a-ref', 'agent_stop', now())"), { code: '23514' });
  });
});

describe('duplicate batch replay (idempotent delivery retries)', () => {
  it('stores a replayed batch once and reports the replays as duplicates', async () => {
    const events = Array.from({ length: 20 }, (_, i) => event({ observed_at: at(i) }));
    assert.equal((await ingest(events)).accepted, 20);
    const before = await total();
    const receivedBefore = (await admin.query('SELECT max(received_at) AS t FROM events WHERE event_id = ANY($1::uuid[])', [ids(events)])).rows[0].t;
    for (let replay = 0; replay < 3; replay++) {
      const body = await ingest(events);
      assert.deepEqual([body.stored, body.accepted, body.duplicates, body.rejected], [true, 0, 20, 0]);
      assert.deepEqual(body.results, events.map((e, index) => ({ index, status: 'duplicate', event_id: e['event_id'] })));
    }
    assert.equal(await total(), before);
    const receivedAfter = (await admin.query('SELECT max(received_at) AS t FROM events WHERE event_id = ANY($1::uuid[])', [ids(events)])).rows[0].t;
    assert.deepEqual(receivedAfter, receivedBefore, 'stored rows are not rewritten');
  });

  it('accepts the new events of a partly replayed batch', async () => {
    const old = Array.from({ length: 5 }, () => event());
    await ingest(old);
    const fresh = Array.from({ length: 5 }, () => event());
    const body = await ingest([...old, ...fresh]);
    assert.deepEqual([body.accepted, body.duplicates], [5, 5]);
    assert.deepEqual(body.results.map((r) => r.status), [...Array(5).fill('duplicate'), ...Array(5).fill('accepted')]);
  });
});

describe('conflicting event IDs', () => {
  const changes: [string, Record<string, unknown>][] = [
    ['session_ref', { session_ref: randomBytes(32).toString('hex') }],
    ['event_type', { event_type: 'session_end' }],
    ['observed_at by one millisecond', { observed_at: '2026-12-19T10:00:00.001Z' }],
  ];
  for (const [name, change] of changes) {
    it(`refuses an event_id already stored with a different ${name}, keeping the stored row`, async () => {
      const original = event();
      await ingest([original]);
      const other = event();
      const body = await ingest([{ ...original, ...change }, other]);
      assert.deepEqual(body.results, [
        { index: 0, status: 'rejected', errors: [{ code: 'conflicting_event_id' }] },
        { index: 1, status: 'accepted', event_id: other['event_id'] },
      ]);
      assert.deepEqual(await stored([original['event_id']]), [original]);
    });
  }
});

describe('concurrent ingestion', () => {
  it('stores each event once when 16 requests deliver the same batch at once', async () => {
    const events = Array.from({ length: 100 }, () => event());
    const before = await total();
    const shuffled = () => [...events].sort(() => Math.random() - 0.5);
    const responses = await Promise.all(Array.from({ length: 16 }, () => post(app, { events: shuffled() }, AUTH)));
    assert.deepEqual(responses.map((r) => r.statusCode), Array(16).fill(200));
    const accepted = new Map<string, number>();
    for (const body of responses.map((r) => r.json<IngestionResponse>())) {
      assert.equal(body.accepted + body.duplicates, 100);
      for (const result of body.results) {
        if (result.status === 'accepted') {
          accepted.set(result.event_id, (accepted.get(result.event_id) ?? 0) + 1);
        }
      }
    }
    assert.equal(accepted.size, 100, 'every event accepted by exactly one request');
    assert.ok([...accepted.values()].every((n) => n === 1));
    assert.equal(await total(), before + 100);
  });

  it('stores overlapping concurrent batches completely, without loss or duplication', async () => {
    const events = Array.from({ length: 400 }, () => event());
    const before = await total();
    // Seven batches of 100 covering all 400 events, each overlapping its neighbour by half, in alternating order.
    const batches = Array.from({ length: 7 }, (_, i) => events.slice(i * 50, i * 50 + 100)).map((b, i) => (i % 2 === 0 ? b : [...b].reverse()));
    const responses = await Promise.all(batches.map((batch) => post(app, { events: batch }, AUTH)));
    assert.deepEqual(responses.map((r) => r.statusCode), Array(batches.length).fill(200));
    const accepted = responses.map((r) => r.json<IngestionResponse>()).reduce((sum, body) => sum + body.accepted, 0);
    assert.equal(accepted, 400);
    assert.equal(await total(), before + 400);
  });

  it('accepts exactly one of several concurrent conflicting versions of an event', async () => {
    const id = randomUUID();
    const types = ['session_start', 'prompt_submit', 'tool_use_start', 'tool_use_end', 'agent_stop', 'session_end', 'tool_use_failure', 'permission_request'];
    const versions = types.map((event_type) => event({ event_id: id, event_type }));
    const bodies = (await Promise.all(versions.map((v) => post(app, { events: [v] }, AUTH)))).map((r) => r.json<IngestionResponse>());
    const winners = bodies.flatMap((body, i) => (body.results[0]?.status === 'accepted' ? [i] : []));
    assert.equal(winners.length, 1);
    assert.ok(bodies.every((body, i) => winners.includes(i) || body.results[0]?.status === 'rejected'));
    assert.deepEqual(await stored([id]), [versions[winners[0] ?? -1]]);
  });
});

describe('transaction rollback', () => {
  it('stores nothing from a batch when one insert fails mid-transaction, and the retry succeeds', async () => {
    const marker = randomBytes(32).toString('hex');
    await admin.query(`CREATE FUNCTION fail_marked() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$`);
    await admin.query(`CREATE TRIGGER fail_marked AFTER INSERT ON events FOR EACH ROW WHEN (NEW.session_ref = '${marker}') EXECUTE FUNCTION fail_marked()`);
    const events = Array.from({ length: 10 }, (_, i) => event({ observed_at: at(i), session_ref: i === 6 ? marker : randomBytes(32).toString('hex') }));
    const before = await total();
    try {
      const response = await post(app, { events }, AUTH);
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.json(), { error: 'internal_error' });
      assert.equal(await total(), before, 'whole batch rolled back');
    } finally {
      await admin.query('DROP TRIGGER fail_marked ON events');
      await admin.query('DROP FUNCTION fail_marked()');
    }
    const retry = await ingest(events);
    assert.deepEqual([retry.accepted, retry.duplicates], [10, 0], 'nothing was partly committed');
  });

  it('acknowledges nothing when COMMIT itself fails (deferred constraint)', async () => {
    const marker = randomBytes(32).toString('hex');
    await admin.query(`CREATE FUNCTION fail_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected at commit'; END $$`);
    await admin.query(
      `CREATE CONSTRAINT TRIGGER fail_at_commit AFTER INSERT ON events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.session_ref = '${marker}') EXECUTE FUNCTION fail_at_commit()`,
    );
    const events = [event(), event({ session_ref: marker }), event()];
    const before = await total();
    try {
      const response = await post(app, { events }, AUTH);
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.json(), { error: 'internal_error' });
      assert.equal(await total(), before);
    } finally {
      await admin.query('DROP TRIGGER fail_at_commit ON events');
      await admin.query('DROP FUNCTION fail_at_commit()');
    }
    assert.equal((await ingest(events)).accepted, 3);
  });
});

describe('sensitive data leakage', () => {
  it('returns a fixed error when the database reports values in its error message', async () => {
    const SECRET = ['sk', 'ant', 'api03', 'SYNTHETIC', randomBytes(8).toString('hex')].join('-');
    await admin.query(`CREATE FUNCTION leak() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'leak % ${SECRET}', NEW.session_ref USING DETAIL = NEW.event_id::text, HINT = current_setting('application_name'); END $$`);
    await admin.query(`CREATE TRIGGER leak AFTER INSERT ON events FOR EACH ROW WHEN (NEW.event_type = 'agent_turn_failure') EXECUTE FUNCTION leak()`);
    const poisoned = event({ event_type: 'agent_turn_failure' });
    try {
      const response = await post(app, { events: [poisoned] }, AUTH);
      assert.equal(response.statusCode, 500);
      assert.equal(response.body, '{"error":"internal_error"}');
      const everything = `${JSON.stringify(response.headers)}\n${response.body}`;
      for (const term of [SECRET, 'SYNTHETIC', String(poisoned['session_ref']), String(poisoned['event_id']), 'leak', 'events', 'INSERT', 'a2a-server', cluster.password, String(cluster.port), 'P0001']) {
        assert.ok(!everything.includes(term), 'response contains a forbidden term');
      }
    } finally {
      await admin.query('DROP TRIGGER leak ON events');
      await admin.query('DROP FUNCTION leak()');
    }
  });

  it('stores no raw session ID or hook payload content from reporter-normalized events', async () => {
    const key = importSessionKey(generateSessionKeyMaterial());
    assert.ok(key.ok);
    const sessionId = randomUUID();
    const PROMPT = `SYNTHETIC-PROMPT-${randomBytes(8).toString('hex')}`;
    const PATH = `C:\\Users\\someone\\secret-project-${randomBytes(4).toString('hex')}`;
    const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop'].map((name) => {
      const input = { session_id: sessionId, hook_event_name: name, prompt: PROMPT, cwd: PATH, transcript_path: `${PATH}\\t.jsonl`, tool_input: { command: PROMPT } };
      const result = normalizeClaudeCodeHookInput(JSON.stringify(input), key.key);
      assert.ok(result.ok);
      return result.event;
    });
    assert.equal((await ingest(events)).accepted, 4);
    const dump = JSON.stringify((await admin.query('SELECT * FROM events')).rows) + JSON.stringify((await admin.query('SELECT * FROM schema_migrations')).rows);
    for (const term of [sessionId, PROMPT, PATH, 'secret-project', 'SYNTHETIC']) {
      assert.ok(!dump.includes(term), 'database contains a forbidden term');
    }
  });
});
