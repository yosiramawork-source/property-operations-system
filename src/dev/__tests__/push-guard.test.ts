import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findForbiddenFiles, needlesFromEnv, parseEnv, scanPatches } from '../push-guard.ts';

// Every value below is invented for the test. Generic secret shapes are built
// at run time so this file itself never looks like it holds a secret.
const ENV = [
  '# local only',
  'DATABASE_URL=postgres://operator:operator_local_dev@localhost:5433/db',
  'INTERNAL_API_TOKEN=Zq8-test-token-value-0001',
  'IMAP_USER=owner.test01@mailhost.org',
  'IMAP_PASSWORD="abcdwxyzabcdwxyz"',
  'SMTP_PASSWORD=short',
  'SELF_ADDRESSES=owner.test01@mailhost.org, maintenance@example.com',
  'COORDINATOR_EMAILS=owner.test01+coordinator@mailhost.org',
  'SIM_TENANT_EMAIL= tenant.sim77@mailhost.org',
  'LLM_API_KEY=',
].join('\r\n');
const EXAMPLE = 'DATABASE_URL=postgres://operator:operator_local_dev@localhost:5433/db\nSELF_ADDRESSES=maintenance@example.com\n';

function patch(commit: string, file: string, start: number, added: string[]): string {
  return [`\u0001${commit}`, '', `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -0,0 +${start},${added.length} @@`, ...added.map((l) => `+${l}`)].join('\n');
}

test('push-guard: parses .env lines, quotes and CRLF', () => {
  const env = parseEnv(ENV);
  assert.equal(env.get('IMAP_PASSWORD'), 'abcdwxyzabcdwxyz');
  assert.equal(env.get('SIM_TENANT_EMAIL'), 'tenant.sim77@mailhost.org');
  assert.equal(env.get('LLM_API_KEY'), '');
});

test('push-guard: looks for secrets and private addresses, not placeholders', () => {
  const needles = needlesFromEnv(ENV, [EXAMPLE]);
  const secrets = needles.filter((n) => n.kind === 'secret').map((n) => n.label);
  assert.deepEqual(secrets, ['nilai INTERNAL_API_TOKEN dari .env', 'nilai IMAP_PASSWORD dari .env']);
  const addresses = needles.flatMap((n) => (n.kind === 'address' ? [`${n.local}@${n.domain}`] : []));
  // The +alias collapses into the same account; example.com is a placeholder.
  assert.deepEqual(addresses, ['owner.test01@mailhost.org', 'tenant.sim77@mailhost.org']);
});

test('push-guard: reports the commit, file and line, never the secret', () => {
  const needles = needlesFromEnv(ENV, [EXAMPLE]);
  const text = [
    patch('abc1234', 'docs/notes.md', 10, ['fine line', 'password is abcdwxyzabcdwxyz here']),
    patch('def5678', 'src/a.ts', 3, ['const ok = 1;']),
  ].join('\n');
  const findings = scanPatches(text, needles);
  assert.deepEqual(findings, [{ commit: 'abc1234', file: 'docs/notes.md', line: 11, label: 'nilai IMAP_PASSWORD dari .env' }]);
  assert.ok(!JSON.stringify(findings).includes('abcdwxyz'));
});

test('push-guard: finds an address with a +tag or a shortened domain', () => {
  const needles = needlesFromEnv(ENV, [EXAMPLE]);
  const text = patch('abc1234', 'docs/report.md', 1, [
    'alias owner.test01+coordinator@mailhost.org was used',
    'fixed with `owner.test01+coordinator@…`',
    'see github.com/owner.test01-source and maintenance@example.com',
  ]);
  assert.deepEqual(
    scanPatches(text, needles).map((f) => f.line),
    [1, 2],
  );
});

test('push-guard: removed lines and placeholders are not findings', () => {
  const needles = needlesFromEnv(ENV, [EXAMPLE]);
  const text = [
    '\u0001abc1234',
    '+++ b/docs/x.md',
    '@@ -5,1 +5,1 @@',
    '-old line with abcdwxyzabcdwxyz',
    '+DATABASE_URL=postgres://operator:operator_local_dev@localhost:5433/db',
  ].join('\n');
  assert.deepEqual(scanPatches(text, needles), []);
});

test('push-guard: generic key shapes are found without any .env', () => {
  const fakeKey = 'sk-' + 'a1b2c3d4'.repeat(4);
  const privateKey = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
  const text = patch('abc1234', 'scripts/x.ts', 1, [`const key = '${fakeKey}';`, privateKey]);
  assert.deepEqual(
    scanPatches(text, []).map((f) => f.label),
    ['kunci API berbentuk sk-…', 'kunci privat'],
  );
});

test('push-guard: .env files and key files are never pushed', () => {
  assert.deepEqual(
    findForbiddenFiles(['.env', '.env.example', 'deploy/.env.production', '.env.production.example', 'certs/server.pem', 'src/a.ts']),
    ['.env', 'deploy/.env.production', 'certs/server.pem'],
  );
});
