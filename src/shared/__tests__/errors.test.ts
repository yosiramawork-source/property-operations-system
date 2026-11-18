import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyError, errorMessage, PermanentError, TransientError, ValidationError } from '../errors.ts';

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

test('errorMessage: a refused connection to several addresses still says what happened', () => {
  const refused = (address: string) => Object.assign(new Error(`connect ECONNREFUSED ${address}:5433`), { code: 'ECONNREFUSED' });
  const aggregate = Object.assign(new AggregateError([refused('::1'), refused('127.0.0.1')], ''), { code: 'ECONNREFUSED' });
  assert.equal(
    errorMessage(aggregate),
    'ECONNREFUSED (connect ECONNREFUSED ::1:5433; connect ECONNREFUSED 127.0.0.1:5433)',
  );
  assert.equal(errorMessage(new Error('plain')), 'plain');
  assert.equal(errorMessage(Object.assign(new Error(''), { code: 'ETIMEDOUT' })), 'ETIMEDOUT');
});

test('errorMessage: an IMAP failure includes the server reason', () => {
  const imap = Object.assign(new Error('Command failed'), { responseText: 'Invalid credentials (Failure)' });
  assert.equal(errorMessage(imap), 'Command failed: Invalid credentials (Failure)');
});
