import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeEmail } from '../steps/prepare.ts';

const photo = { filename: 'IMG_2041.png', mimeType: 'image/png', bytes: 1200, checksum: 'x', storageRef: 'x', kind: 'image' as const };

test('describe: the text wins, then the subject', () => {
  assert.equal(describeEmail({ text: ' Tap drips ', subject: 'Tap', attachments: [] }), 'Tap drips');
  assert.equal(describeEmail({ text: '', subject: 'Leak in 4B', attachments: [] }), 'Leak in 4B');
});

test('describe: a photo with no text still opens a request that names what arrived', () => {
  assert.equal(
    describeEmail({ text: '', subject: '', attachments: [photo], attachments_not_stored: [{ filename: 'leak.mp4', bytes: 12_000_000 }] }),
    '(No text in the email. Attachments: IMG_2041.png, leak.mp4.)',
  );
});

test('describe: an email with nothing in it says so instead of failing', () => {
  assert.equal(describeEmail({ text: null, subject: null, attachments: [] }), '(Empty email: no subject and no text.)');
});
