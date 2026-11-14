import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv } from '../csv.ts';

test('csv: quoted fields keep commas, doubled quotes and line breaks', () => {
  const records = parseCsv('label,address\n"A, B","12 ""Main"" St\nSydney"\nC,D\n');
  assert.deepEqual(records, [
    { line: 1, fields: ['label', 'address'] },
    { line: 2, fields: ['A, B', '12 "Main" St\nSydney'] },
    { line: 4, fields: ['C', 'D'] },
  ]);
});

test('csv: CRLF, a byte-order mark, blank lines and a missing final newline', () => {
  const records = parseCsv('﻿a,b\r\n\r\n1,2\r\n3,4');
  assert.deepEqual(records, [
    { line: 1, fields: ['a', 'b'] },
    { line: 3, fields: ['1', '2'] },
    { line: 4, fields: ['3', '4'] },
  ]);
});

test('csv: empty fields stay empty, they are not dropped', () => {
  assert.deepEqual(parseCsv('a,,c\n,,\n'), [
    { line: 1, fields: ['a', '', 'c'] },
    { line: 2, fields: ['', '', ''] },
  ]);
});

test('csv: an unterminated quote is an error, not a silent merge of rows', () => {
  assert.throws(() => parseCsv('a,b\n"open,1\n2,3\n'), /unterminated quoted field starting on line 2/);
});
