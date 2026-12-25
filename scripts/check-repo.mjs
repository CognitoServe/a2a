// Keeps private things out of this public repository and unpinned things out of its builds (D-084).
//   node scripts/check-repo.mjs            every tracked file, the names in the whole history, and the pins (CI)
//   node scripts/check-repo.mjs --staged   only what is about to be committed (.githooks/pre-commit)
// Prints file names and the kind of problem, never the value found. Exit code 1: something was found.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Names that never belong here: evidence, databases, keys, credentials, backups, logs, build output. */
const PRIVATE_NAME = [
  /^docs\/security\/(pre-release-audit|remediation)\//,
  /\.(db|db-wal|db-shm|sqlite3?|dump|cms|sealed|dpapi|pem|key|pfx|p12|jks|log|tsbuildinfo)$/i,
  /(^|\/)(\.env(\..+)?|id_(rsa|ed25519)|credential|ipc-secret|session-key|usage-token|viewer\.json|key\.dpapi|\.a2a-test-login\.txt)$/,
  /(^|\/)(node_modules|dist|target|target-test|\.a2a|\.a2a-backups)\//,
  /^deploy\/(tls|secrets)\/(?!README\.md$)/,
];
const ALLOWED_NAME = /(^|\/)\.env\.example$/;
/** Values that never belong here. The parts are joined so that this file does not match itself. */
const SECRET = [
  ['private key', new RegExp('-----BEGIN ' + '(?:[A-Z]+ )*PRIVATE KEY-----\\s+[A-Za-z0-9+/=]{40}')],
  ['Anthropic key', new RegExp('sk-ant-' + '(?:api|admin|oat)\\d\\d-[A-Za-z0-9_-]{40,}')],
  ['OpenAI key', new RegExp('sk-' + '(?:proj-|svcacct-)?[A-Za-z0-9]{40,}')],
  ['GitHub token', new RegExp('(?:gh[pousr]_' + '[A-Za-z0-9]{36}|github_pat_' + '[A-Za-z0-9_]{60,})')],
  ['AWS key', new RegExp('\\b(?:AKIA|ASIA)' + '[A-Z2-7]{16}\\b')],
  ['Google key', new RegExp('AIza' + '[A-Za-z0-9_-]{35}')],
  ['Slack address or token', new RegExp('(?:xox[abpr]-\\d{8,}-' + '|hooks\\.slack\\.com/services/T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{24})')],
  ['Windows account number', /S-1-5-21-(?!(\d)\1{7})\d{8,}-\d{8,}-\d{8,}-\d{3,}/],
];

export const privateName = (path) => !ALLOWED_NAME.test(path) && PRIVATE_NAME.some((r) => r.test(path));
export const secretsIn = (text) => SECRET.filter(([, r]) => r.test(text)).map(([name]) => name);
/** Lines of a workflow, Dockerfile or compose file that name something another person can change afterwards. */
export function unpinned(path, text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const uses = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(line)?.[1];
    if (uses !== undefined && !uses.startsWith('./') && !/@[0-9a-f]{40}$/.test(uses)) found.push(`${path}:${i + 1} action without a full commit`);
    const image = /^\s*(?:image:|FROM)\s+(\S+)/.exec(line)?.[1] ?? /docker run .*?\s((?:[\w.-]+\/)*[\w.-]+:[\w.-]+(?:@\S+)?)\s/.exec(line)?.[1];
    // `a2a-server` is the image built here.
    if (image !== undefined && !/@sha256:[0-9a-f]{64}$/.test(image) && !/^a2a-/.test(image)) found.push(`${path}:${i + 1} image without a digest`);
  });
  return found;
}

function main() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const names = (text) => [...new Set(text.split(/[\0\n]/).filter(Boolean))];
  const staged = process.argv.includes('--staged');
  const files = names(staged ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z') : git('ls-files', '-z'));
  const problems = [];
  for (const path of files) {
    if (privateName(path)) {
      problems.push(`${path}: a private or built file`);
      continue;
    }
    const text = staged ? git('show', `:${path}`) : readFileSync(path, 'latin1');
    for (const kind of secretsIn(text)) problems.push(`${path}: looks like a ${kind}`);
    if (/^\.github\/workflows\/|(^|\/)Dockerfile$|(^|\/)compose[^/]*\.yaml$/.test(path)) problems.push(...unpinned(path, text));
  }
  if (!staged) {
    for (const path of names(git('log', '--all', '--name-only', '--format=', '-z'))) if (privateName(path)) problems.push(`${path}: a private or built file in the history`);
    for (const path of ['docs/security/pre-release-audit/x.md', 'docs/security/remediation/x.md', 'deploy/tls/server.key', 'deploy/secrets/smtp-url', '.env']) {
      try {
        git('check-ignore', '-q', '--no-index', path);
      } catch {
        problems.push(`.gitignore: does not cover ${path}`);
      }
    }
  }
  for (const problem of problems) console.error(problem);
  console.log(`checked ${files.length} files: ${problems.length === 0 ? 'nothing private, everything pinned' : `${problems.length} problem(s)`}`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
