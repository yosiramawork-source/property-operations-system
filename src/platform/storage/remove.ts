/**
 * Deleting a stored file, the same way for every system's retention.
 *
 * Files are named by their checksum (attachments.ts), so the same PDF sent to
 * two systems, or twice to one, is a single file that several rows point to.
 * Until 15 December 2026 the retention of S1 and S2 deleted the file as soon
 * as their own row was due, also when S4 or another row still needed it.
 */
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Queryable } from '../state/db.ts';

/** `missing`: already gone, which is a success for retention. `outside`: not under the storage root, never touched. */
export type RemoveResult = 'deleted' | 'shared' | 'missing' | 'outside';

/**
 * Call this after the caller's own row has let go of the file: it deletes the
 * file only when no row in any system points to it any more.
 */
export async function removeStoredFile(db: Queryable, input: { attachmentDir: string; storageRef: string }): Promise<RemoveResult> {
  const target = path.resolve(input.storageRef);
  // Never follow a reference outside the storage root, whatever the row says.
  if (!target.startsWith(path.resolve(input.attachmentDir) + path.sep)) return 'outside';
  if (await stillUsed(db, target)) return 'shared';
  try {
    await unlink(target);
    return 'deleted';
  } catch {
    return 'missing';
  }
}

/** Whether any row in S1, S2 or S4 points to this file. S3 stores no files. */
async function stillUsed(db: Queryable, target: string): Promise<boolean> {
  const rows = await db.query<{ ref: string }>(
    `SELECT storage_ref AS ref FROM s1_attachments WHERE right(storage_ref, length($1)) = $1
     UNION ALL SELECT storage_ref FROM s2_invoice_documents WHERE storage_ref IS NOT NULL AND right(storage_ref, length($1)) = $1
     UNION ALL SELECT storage_path FROM s4_message_documents WHERE storage_path IS NOT NULL AND right(storage_path, length($1)) = $1`,
    [path.basename(target)],
  );
  return rows.some((row) => path.resolve(row.ref) === target);
}
