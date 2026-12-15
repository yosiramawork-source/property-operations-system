import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import * as v3 from '../../prompts/extract-v3.ts';
import * as v4 from '../../prompts/extract-v4.ts';
import { decideUrgency } from '../urgency.ts';

test('prompt extract-v4: exactly one line more than v3, and it is the version the pipeline and the evaluation run', async () => {
  assert.equal(v4.EXTRACT_PROMPT_VERSION, 'extract-v4');
  const before = v3.EXTRACT_SYSTEM_PROMPT.split('\n');
  const added = v4.EXTRACT_SYSTEM_PROMPT.split('\n').filter((line) => !before.includes(line));
  assert.deepEqual(added, ['- A problem with a lock or a key, or being locked out, is "other".']);
  assert.equal(v4.EXTRACT_SYSTEM_PROMPT.split('\n').length, before.length + 1);
  const step = await readFile(path.resolve(import.meta.dirname, '../../steps/extract.ts'), 'utf8');
  assert.match(step, /prompts\/extract-v4\.ts/);
  const evalScript = await readFile(path.resolve(import.meta.dirname, '../../../../../scripts/eval.ts'), 'utf8');
  assert.match(evalScript, /default: 'extract-v4'/, 'the evaluation measures what the pipeline uses');
});

test('golden dataset: every lock and key case is labelled "other", and its urgency agrees with the keyword rules', async () => {
  const file = path.resolve(import.meta.dirname, '../../../../../fixtures/golden/cases.json');
  const dataset = JSON.parse(await readFile(file, 'utf8')) as { version: number; cases: { id: string; subject: string; text: string; expected: { issue_category: string; urgency: string } }[] };
  assert.equal(dataset.version, 3);
  const locks = dataset.cases.filter((c) => /\b(lock|locked|key|kunci)\b/i.test(`${c.subject} ${c.text}`));
  assert.deepEqual(locks.map((c) => c.id), ['locked-out', 'lost-key', 'stiff-lock', 'broken-key-id']);
  for (const c of locks) {
    assert.equal(c.expected.issue_category, 'other', c.id);
    const least = decideUrgency({ text: `${c.subject}\n${c.text}`, modelUrgency: 'routine', category: 'other' });
    assert.ok(least.urgency === 'routine' || least.urgency === c.expected.urgency, c.id);
  }
});
