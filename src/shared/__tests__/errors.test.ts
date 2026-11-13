import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyError, PermanentError, TransientError, ValidationError } from '../errors.ts';

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

test('errors: a typed error keeps the class it was given', () => {
  assert.equal(classifyError(new TransientError('x')), 'transient');
  assert.equal(classifyError(new ValidationError('x')), 'validation');
  assert.equal(classifyError(new PermanentError('x')), 'permanent');
});

test('errors: a dropped connection or a database timeout is transient, not permanent', () => {
  assert.equal(classifyError(withCode('read ECONNRESET', 'ECONNRESET')), 'transient');
  assert.equal(classifyError(withCode('connect ECONNREFUSED 127.0.0.1:5432', 'ECONNREFUSED')), 'transient');
  assert.equal(classifyError(withCode('canceling statement due to statement timeout', '57014')), 'transient');
  assert.equal(classifyError(withCode('deadlock detected', '40P01')), 'transient');
  assert.equal(classifyError(withCode('connection failure', '08006')), 'transient');
  assert.equal(classifyError(new Error('Connection terminated unexpectedly')), 'transient');
  assert.equal(classifyError(new Error('timeout exceeded when trying to connect')), 'transient');
});

test('errors: a real defect is still permanent', () => {
  assert.equal(classifyError(new Error('cannot read properties of undefined')), 'permanent');
  // A constraint violation will fail the same way on every retry.
  assert.equal(classifyError(withCode('duplicate key value violates unique constraint', '23505')), 'permanent');
  assert.equal(classifyError(withCode('new row violates check constraint', '23514')), 'permanent');
  assert.equal(classifyError('just a string'), 'permanent');
  assert.equal(classifyError(null), 'permanent');
});
