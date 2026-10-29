import assert from 'node:assert/strict';
import { test } from 'node:test';
import { log, redact } from '../logger.ts';

test('redact: hides the local part of an email but keeps the domain', () => {
  assert.equal(redact('contact sari.wulandari@example.com now'), 'contact s***@example.com now');
});

test('redact: keeps only the country code and last two digits of a phone', () => {
  const redacted = redact('call +62 812 3456 7890');
  assert.match(redacted, /\+62\*\*\*90/);
  assert.doesNotMatch(redacted, /3456/);
});

test('log: never writes secrets, even when a caller passes them', () => {
  const lines: string[] = [];
  const original = console.log;
  console.log = (value: string) => {
    lines.push(value);
  };
  try {
    log('info', 'test.event', {
      tenant_id: 'tnt_1',
      password: 'hunter2',
      apiKey: 'sk-live-123',
      nested: { token: 'abc', contact: 'a@b.com' },
    });
  } finally {
    console.log = original;
  }
  const output = lines.join('\n');
  assert.doesNotMatch(output, /hunter2/);
  assert.doesNotMatch(output, /sk-live-123/);
  assert.match(output, /\[redacted\]/);
  assert.match(output, /a\*\*\*@b\.com/);
});

test('log: emits a single JSON line with the committed fields', () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (value: string) => {
    lines.push(value);
  };
  try {
    log('error', 'step.failed', { run_id: 'run_1', step: 'extract', error_class: 'transient' });
  } finally {
    console.error = original;
  }
  const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(parsed.level, 'error');
  assert.equal(parsed.event, 'step.failed');
  assert.equal(parsed.run_id, 'run_1');
  assert.ok(typeof parsed.timestamp === 'string');
});
