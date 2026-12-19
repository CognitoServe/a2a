/** Shared test fixtures for the server suites (Stage 2.2). */

import { randomBytes, randomUUID } from 'node:crypto';

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

/** A valid normalized event with random identifiers. */
export function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    event_id: randomUUID(),
    provider: 'claude-code',
    session_ref: randomBytes(32).toString('hex'),
    event_type: 'tool_use_start',
    observed_at: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

export function post(app: FastifyInstance, body: unknown, headers: Record<string, string>): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/v1/events',
    headers: { 'content-type': 'application/json', ...headers },
    payload: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
}

export const newToken = (): string => `dev-${randomBytes(24).toString('hex')}`;
