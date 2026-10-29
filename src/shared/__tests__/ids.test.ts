import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newId, resetIdSequence, ulid } from '../ids.ts';

test('ulid: 26 Crockford characters', () => {
  const value = ulid(new Date('2026-10-28T09:15:00Z'));
  assert.equal(value.length, 26);
  assert.match(value, /^[0-9A-HJKMNP-TV-Z]{26}$/);
});

test('ulid: sorts in creation order within the same millisecond', () => {
  resetIdSequence();
  const now = new Date('2026-10-28T09:15:00.123Z');
  const first = ulid(now);
  const second = ulid(now);
  const third = ulid(now);
  assert.ok(first < second, `${first} should sort before ${second}`);
  assert.ok(second < third, `${second} should sort before ${third}`);
  assert.notEqual(first, second);
});

test('ulid: later millisecond sorts after earlier one', () => {
  resetIdSequence();
  const earlier = ulid(new Date('2026-10-28T09:15:00.123Z'));
  const later = ulid(new Date('2026-10-28T09:15:00.124Z'));
  assert.ok(earlier < later);
});

test('newId: prefixes the identifier', () => {
  const id = newId('s1req');
  assert.match(id, /^s1req_[0-9A-HJKMNP-TV-Z]{26}$/);
});

test('newId: refuses an empty prefix', () => {
  assert.throws(() => newId(''), /prefix/);
});
