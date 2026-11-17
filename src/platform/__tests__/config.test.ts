import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../config.ts';

const base = {
  DATABASE_URL: 'postgres://localhost/db',
  TENANT_ID: 'tnt_test',
  INTERNAL_API_TOKEN: 'token',
};

test('config: missing DATABASE_URL names the variable', () => {
  assert.throws(
    () => loadConfig({ ...base, DATABASE_URL: '' }),
    /DATABASE_URL/,
  );
});

test('config: imap mode without IMAP_HOST refuses to start', () => {
  assert.throws(
    () => loadConfig({ ...base, MAIL_MODE: 'imap' }),
    /IMAP_HOST/,
  );
});

test('config: imap mode without SMTP_FROM refuses to start', () => {
  assert.throws(
    () =>
      loadConfig({
        ...base,
        MAIL_MODE: 'imap',
        IMAP_HOST: 'imap.example.com',
        IMAP_USER: 'user',
        IMAP_PASSWORD: 'secret',
        SMTP_HOST: 'smtp.example.com',
      }),
    /SMTP_FROM/,
  );
});

test('config: fixture mode needs no mailbox credentials', () => {
  const config = loadConfig({ ...base, MAIL_MODE: 'fixture' });
  assert.equal(config.mail.mode, 'fixture');
  assert.equal(config.mail.imap, null);
  assert.equal(config.mail.smtp, null);
});

test('config: fixture mode with SMTP_HOST sends real mail, and still needs SMTP_FROM', () => {
  const config = loadConfig({ ...base, MAIL_MODE: 'fixture', SMTP_HOST: 'mailpit', SMTP_PORT: '1025', SMTP_FROM: 'ops@example.com' });
  assert.deepEqual(config.mail.smtp, { host: 'mailpit', port: 1025, secure: false, user: null, password: null, from: 'ops@example.com' });
  assert.equal(config.mail.imap, null);
  assert.throws(() => loadConfig({ ...base, SMTP_HOST: 'mailpit' }), /SMTP_FROM/);
});

test('config: defaults are the documented ones', () => {
  const config = loadConfig(base);
  assert.equal(config.pollIntervalMs, 30_000);
  assert.equal(config.internalApiPort, 8787);
  assert.equal(config.llm.mode, 'fake');
  assert.deepEqual(config.mail.selfAddresses, []);
  assert.deepEqual(config.mail.senderAllowlist, [], 'no allowlist: every sender is accepted');
});

test('config: address lists are trimmed and lowercased', () => {
  const config = loadConfig({
    ...base,
    SELF_ADDRESSES: ' Maintenance@Example.com ,, ops@example.com ',
  });
  assert.deepEqual(config.mail.selfAddresses, ['maintenance@example.com', 'ops@example.com']);
});

test('config: INBOUND_SENDER_ALLOWLIST is read as a trimmed, lowercased list', () => {
  const config = loadConfig({ ...base, INBOUND_SENDER_ALLOWLIST: ' Tenant@Example.org, ,ops@example.com' });
  assert.deepEqual(config.mail.senderAllowlist, ['tenant@example.org', 'ops@example.com']);
});

test('config: openai llm mode requires base url and key', () => {
  assert.throws(() => loadConfig({ ...base, LLM_MODE: 'openai' }), /LLM_BASE_URL/);
});

const imap = {
  MAIL_MODE: 'imap',
  IMAP_HOST: 'imap.example.com',
  IMAP_USER: 'user',
  IMAP_PASSWORD: 'secret',
  SMTP_HOST: 'smtp.example.com',
  SMTP_FROM: 'maintenance@example.com',
};

test('config: the example API token is refused once a real mailbox is connected', () => {
  assert.throws(
    () => loadConfig({ ...base, ...imap, INTERNAL_API_TOKEN: 'dev-token-change-me' }),
    /INTERNAL_API_TOKEN is still the example value/,
  );
  // A real secret starts normally, and the example value stays usable for local fixture work.
  assert.equal(loadConfig({ ...base, ...imap, INTERNAL_API_TOKEN: 'a-real-secret' }).mail.mode, 'imap');
  assert.equal(loadConfig({ ...base, INTERNAL_API_TOKEN: 'dev-token-change-me' }).mail.mode, 'fixture');
});

test('config: llm pricing and timeout come from the environment', () => {
  const defaults = loadConfig(base);
  assert.deepEqual(defaults.llm.pricing, { inputUsdPerMTok: 0.15, outputUsdPerMTok: 0.6 });
  assert.equal(defaults.llm.timeoutMs, 30_000);

  const custom = loadConfig({
    ...base,
    LLM_TIMEOUT_MS: '12000',
    LLM_INPUT_USD_PER_MTOK: '2.5',
    LLM_OUTPUT_USD_PER_MTOK: '10',
  });
  assert.deepEqual(custom.llm.pricing, { inputUsdPerMTok: 2.5, outputUsdPerMTok: 10 });
  assert.equal(custom.llm.timeoutMs, 12_000);
});
