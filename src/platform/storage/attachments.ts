/**
 * Attachment storage shared by every system that takes email (ADR-0011).
 * Files are written outside the database, named by their SHA-256, under one
 * folder per tenant; the database keeps only the reference and the checksum
 * (context/rules.md §5, S1 rules §5.3).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InboundAttachment } from '../adapters/email/normalize.ts';

export type StoredAttachment = {
  filename: string | null;
  mimeType: string;
  bytes: number;
  checksum: string;
  storageRef: string;
  kind: 'image' | 'pdf' | 'audio' | 'other';
};

/** An attachment that was named but not written, because the size cap was reached. */
export type SkippedAttachment = { filename: string | null; bytes: number };

export type AttachmentStore = { attachmentDir: string; maxAttachmentBytes: number };

export function attachmentKind(mimeType: string): StoredAttachment['kind'] {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'other';
}

/**
 * Writes attachments to disk in the order they came, until their total would
 * pass `maxAttachmentBytes`. The rest are only named, so a person can see that
 * something was sent that the system did not keep. An identical file is
 * written to the same name, so it is stored once.
 */
export async function storeAttachments(
  store: AttachmentStore,
  tenantId: string,
  attachments: readonly InboundAttachment[],
): Promise<{ stored: StoredAttachment[]; notStored: SkippedAttachment[] }> {
  if (attachments.length === 0) return { stored: [], notStored: [] };
  const dir = path.resolve(store.attachmentDir, tenantId);
  await mkdir(dir, { recursive: true });

  const stored: StoredAttachment[] = [];
  const notStored: SkippedAttachment[] = [];
  let total = 0;
  for (const attachment of attachments) {
    if (total + attachment.bytes > store.maxAttachmentBytes) {
      notStored.push({ filename: attachment.filename, bytes: attachment.bytes });
      continue;
    }
    total += attachment.bytes;
    const extension = attachment.filename?.includes('.') ? path.extname(attachment.filename).slice(0, 10) : '';
    const filename = `${attachment.checksumSha256}${extension}`;
    await writeFile(path.join(dir, filename), attachment.content);
    stored.push({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      bytes: attachment.bytes,
      checksum: attachment.checksumSha256,
      storageRef: path.posix.join(store.attachmentDir.replace(/\\/g, '/'), tenantId, filename),
      kind: attachmentKind(attachment.mimeType),
    });
  }
  return { stored, notStored };
}
