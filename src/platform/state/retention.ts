import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';

export type RetentionOptions = {
  rawPayloadDays: number;
  attachmentDays: number;
  attachmentDir: string;
  includeAttachments: boolean;
  apply: boolean;
  now?: Date;
};

export type RetentionResult = {
  dryRun: boolean;
  rawPayloadCutoff: string;
  attachmentCutoff: string;
  eventsCleared: number;
  attachmentsDeleted: number;
  filesDeleted: number;
};

/**
 * Retention is a promise made to a client, so it has to be executable, not a
 * paragraph in a document. Raw payloads are nulled (the row and its audit value
 * stay); attachments are removed whole. Dry-run is the default at the script
 * level: deleting data is never the accidental outcome of a typo.
 */
export async function applyRetention(db: Db, options: RetentionOptions): Promise<RetentionResult> {
  const now = options.now ?? new Date();
  const rawCutoff = new Date(now.getTime() - options.rawPayloadDays * 86_400_000);
  const attachmentCutoff = new Date(now.getTime() - options.attachmentDays * 86_400_000);

  const result: RetentionResult = {
    dryRun: !options.apply,
    rawPayloadCutoff: rawCutoff.toISOString(),
    attachmentCutoff: attachmentCutoff.toISOString(),
    eventsCleared: 0,
    attachmentsDeleted: 0,
    filesDeleted: 0,
  };

  if (options.apply) {
    const cleared = await db.query<{ id: string }>(
      `UPDATE events SET raw_payload = NULL
        WHERE received_at < $1 AND raw_payload IS NOT NULL
        RETURNING id`,
      [rawCutoff],
    );
    result.eventsCleared = cleared.length;
  } else {
    const rows = await db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM events WHERE received_at < $1 AND raw_payload IS NOT NULL',
      [rawCutoff],
    );
    result.eventsCleared = Number(rows[0]!.count);
  }

  if (!options.includeAttachments) return result;

  const attachments = await db.query<{ id: string; storage_ref: string }>(
    `SELECT a.id, a.storage_ref
       FROM s1_attachments a
       JOIN s1_requests r ON r.id = a.request_id
      WHERE r.opened_at < $1`,
    [attachmentCutoff],
  );
  result.attachmentsDeleted = attachments.length;
  if (!options.apply) return result;

  for (const attachment of attachments) {
    const target = path.resolve(attachment.storage_ref);
    const root = path.resolve(options.attachmentDir);
    if (!target.startsWith(root)) {
      // Never follow a reference outside the storage root, whatever the row says.
      continue;
    }
    try {
      await unlink(target);
      result.filesDeleted += 1;
    } catch {
      // Already gone is a success for retention purposes.
    }
  }

  if (attachments.length > 0) {
    await db.query(
      `DELETE FROM s1_attachments a
        USING s1_requests r
        WHERE a.request_id = r.id AND r.opened_at < $1`,
      [attachmentCutoff],
    );
  }

  return result;
}
