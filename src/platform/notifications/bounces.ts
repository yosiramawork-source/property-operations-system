/**
 * Links a bounce to the email that bounced (ADR-0019). A mail server may accept
 * an email and report hours later that it could not deliver it. Until
 * 15 December 2026 that report was dropped, so the notification stayed `sent`
 * and nobody knew that a tenant, a prospect or a vendor had heard nothing.
 *
 * A bounce never becomes work: it only corrects the status of the email it is
 * about, and lets the system that sent the email write its own timeline. It
 * counts only when the report names one of our Message-IDs and the same
 * recipient. A Message-ID holds a random ID, so a stranger cannot guess one;
 * the recipient of an email can forge a bounce for that one email, and all it
 * does is mark their own address as unreachable.
 */
import type { DeliveryReport } from '../adapters/email/normalize.ts';
import type { Db, Queryable } from '../state/db.ts';
import { assertDeclared, type NotificationTable } from './send-once.ts';

export type BouncedNotification = {
  id: string;
  tenantId: string;
  ownerId: string;
  templateKey: string;
  /** The table's extra columns (S3: `lead_id`), as stored. */
  extra: Record<string, string | null>;
  /** The server's status code, e.g. `5.1.1`; null when the report gives none. */
  status: string | null;
};

/** A system's own part, in the same transaction as the status change: its timeline, its statuses. */
export type BounceHook = (tx: Queryable, bounced: BouncedNotification) => Promise<void>;

export type BounceTarget = { systemKey: string; table: NotificationTable; onBounced?: BounceHook };

export type BounceOutcome =
  | { kind: 'recorded' | 'already_recorded'; systemKey: string; tenantId: string; notificationId: string; templateKey: string }
  /** The server is still trying: nothing is final yet. */
  | { kind: 'not_final' }
  | { kind: 'unmatched'; why: 'no_report' | 'no_message_id' | 'unknown_message_id' | 'other_recipient' };

type Row = Record<string, unknown> & { id: string; tenant_id: string; owner_id: string; template_key: string; to_ref: string; status: string };

/**
 * Records one delivery report. Safe to call again with the same report: the
 * second time the row is already `undeliverable` and nothing is written.
 */
export async function recordBounce(db: Db, targets: readonly BounceTarget[], report: DeliveryReport | null | undefined): Promise<BounceOutcome> {
  if (!report || report.recipients.length === 0) return { kind: 'unmatched', why: 'no_report' };
  const failed = report.recipients.filter((recipient) => recipient.action === 'failed');
  if (failed.length === 0) return { kind: 'not_final' };
  const messageId = report.originalMessageId;
  if (!messageId) return { kind: 'unmatched', why: 'no_message_id' };

  let otherRecipient = false;
  for (const { systemKey, table, onBounced } of targets) {
    assertDeclared(table);
    const extras = table.extraColumns.map((column) => `, ${column}`).join('');
    const outcome = await db.tx(async (tx): Promise<BounceOutcome | null> => {
      const rows = await tx.query<Row>(
        `SELECT id, tenant_id, ${table.ownerColumn} AS owner_id, template_key, to_ref, status${extras}
           FROM ${table.table} WHERE provider_message_id = $1 FOR UPDATE`,
        [messageId],
      );
      for (const row of rows) {
        const recipient = failed.find((candidate) => candidate.addresses.includes(row.to_ref));
        if (!recipient) {
          otherRecipient = true;
          continue;
        }
        const found = { systemKey, tenantId: row.tenant_id, notificationId: row.id, templateKey: row.template_key };
        if (row.status === 'undeliverable') return { kind: 'already_recorded', ...found };
        const why = ['bounced', recipient.status, recipient.diagnostic].filter(Boolean).join(' ');
        await tx.query(`UPDATE ${table.table} SET status = 'undeliverable', error = $2 WHERE id = $1`, [row.id, why.slice(0, 500)]);
        await onBounced?.(tx, {
          id: row.id,
          tenantId: row.tenant_id,
          ownerId: row.owner_id,
          templateKey: row.template_key,
          extra: Object.fromEntries(table.extraColumns.map((column) => [column, (row[column] as string | null | undefined) ?? null])),
          status: recipient.status,
        });
        return { kind: 'recorded', ...found };
      }
      return null;
    });
    if (outcome) return outcome;
  }
  return { kind: 'unmatched', why: otherRecipient ? 'other_recipient' : 'unknown_message_id' };
}
