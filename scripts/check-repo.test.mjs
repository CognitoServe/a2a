// node --test scripts/check-repo.test.mjs
import assert from 'node:assert/strict';
import { it } from 'node:test';

import { privateName, secretsIn, unpinned } from './check-repo.mjs';

it('refuses evidence, databases, keys and credentials by name, and lets sources through', () => {
  for (const path of ['docs/security/pre-release-audit/VULNERABILITY_REGISTER.md', 'docs/security/remediation/a/b.png', 'x/history.db', 'a.dump.cms', 'deploy/tls/server.crt', 'deploy/secrets/smtp-url', '.env', 'server/.env.local', 'reporter/dist/src/a2a.js', 'key.dpapi', 'k/backup.key']) assert.ok(privateName(path), path);
  for (const path of ['docs/SECURITY.md', 'reporter/src/key-store.ts', 'deploy/tls/README.md', '.env.example', 'server/src/reporter-credentials.ts']) assert.ok(!privateName(path), path);
});

it('finds secrets in text', () => {
  const made = { 'GitHub token': `ghp_${'a1B2'.repeat(9)}`, 'Anthropic key': `sk-ant-${'api03-'}${'x'.repeat(50)}`, 'AWS key': `AKIA${'ABCDEFGH'.repeat(2)}`, 'private key': `-----BEGIN ${'EC PRIVATE KEY'}-----\n${'A'.repeat(64)}`, 'Windows account number': ['S-1-5-21', '1234567890', '2222222222', '3333333333', '1001'].join('-') };
  for (const [kind, text] of Object.entries(made)) assert.deepEqual(secretsIn(`const x = "${text}";`), [kind]);
  assert.deepEqual(secretsIn('sk-ant-api03-SYNTHETIC and ghp_short'), []);
});

it('finds actions and images that can change afterwards', () => {
  assert.equal(unpinned('w.yml', '  - uses: actions/checkout@v7').length, 1);
  assert.equal(unpinned('w.yml', `  - uses: actions/checkout@${'a'.repeat(40)} # v7`).length, 0);
  assert.equal(unpinned('compose.yaml', '    image: postgres:18').length, 1);
  assert.equal(unpinned('Dockerfile', `FROM node:24@sha256:${'0'.repeat(64)} AS build`).length, 0);
  assert.equal(unpinned('w.yml', '      - run: docker run --rm -v x:/x aquasec/trivy:latest image y').length, 1);
});
