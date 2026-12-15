/**
 * Templated email that goes out at most once (ADR-0014 item 1). Moved up from
 * S1 when S3 became the second system that answers people by email.
 *
 * Every system keeps its own notification table (`s1_notifications`,
 * `s3_notifications`) with the same core columns and its own unique guard
 * (tenant, owner, template, recipient). The platform reserves a row, sends,
 * and marks the result; what a system does after a send (S1's
 * `first_response_at` and timeline) stays in that system.
 *
 * Table names never come from input: a system declares its table with
 * `defineNotificationTable` in its own code and lists it in its SystemModule,
 * and only a table declared that way is accepted here.
 */
import type { Config } from '../config.ts';
import type { MailSender } from '../adapters/email/smtp-sender.ts';
import type { Queryable } from '../state/db.ts';
import { PermanentError, errorMessage } from '../../shared/errors.ts';
import { newId } from '../../shared/ids.ts';

export type NotificationTable = {
  /** e.g. `s1_notifications`. */
  readonly table: string;
  /** The column that names what the email is about: `request_id`, `inquiry_id`. */
  readonly ownerColumn: string;
  /** ID prefix of the table's rows: `s1ntf`, `s3ntf`. */
  readonly idPrefix: string;
  /** System columns besides the core ones that a reservation may fill (S3: `lead_id`). */
  readonly extraColumns: readonly string[];
};

const IDENTIFIER = /^[a-z][a-z0-9_]{0,62}$/;
const DECLARED = new WeakSet<NotificationTable>();

/** Declares a system's notification table. Names are checked once, here. */
export function defineNotificationTable(spec: {
  table: string;
  ownerColumn: string;
  idPrefix: string;
  extraColumns?: readonly string[];
}): NotificationTable {
  if (!/^s\d+_[a-z0-9_]*notifications$/.test(spec.table)) {
    throw new Error(`notification table ${spec.table} must be a system table named s<N>_…notifications`);
  }
  const columns = [spec.ownerColumn, ...(spec.extraColumns ?? [])];
  for (const column of columns) {
    if (!IDENTIFIER.test(column)) throw new Error(`notification column ${column} is not a plain identifier`);
  }
  if (!/^[a-z0-9]+$/.test(spec.idPrefix)) throw new Error(`notification id prefix ${spec.idPrefix} is not plain`);
  const table: NotificationTable = Object.freeze({
    table: spec.table,
    ownerColumn: spec.ownerColumn,
    idPrefix: spec.idPrefix,
    extraColumns: Object.freeze([...(spec.extraColumns ?? [])]),
  });
  DECLARED.add(table);
  return table;
}

export function assertDeclared(table: NotificationTable): void {
  if (!DECLARED.has(table)) throw new Error('notification table was not declared with defineNotificationTable');
}

export type NotificationStatus = 'sent' | 'skipped_duplicate' | 'undeliverable';

export type ReservedNotification =
  | { kind: 'reserved'; notificationId: string }
  | { kind: 'already_sent'; notificationId: string; messageId: string | null };

type Row = { id: string; status: string; provider_message_id: string | null };

const isDone = (row: Row): boolean => row.status === 'sent' || row.status === 'delivered';

/** Lower-case, trimmed: the form `to_ref` is stored and compared in. */
export function normalizeRecipient(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * Reserves the one row for (tenant, owner, template, recipient), or finds it.
 * A row that failed before is reused, so a retry does not consume the single
 * allowed send. Safe inside a caller's transaction: S3 reserves while it holds
 * a lock on the lead (S3 design §9.2).
 */
export async function reserveNotification(
  db: Queryable,
  table: NotificationTable,
  input: { tenantId: string; ownerId: string; templateKey: string; to: string; extra?: Record<string, string | null> },
): Promise<ReservedNotification> {
  assertDeclared(table);
  const to = normalizeRecipient(input.to);
  const extra = Object.entries(input.extra ?? {});
  for (const [column] of extra) {
    if (!table.extraColumns.includes(column)) throw new Error(`${table.table} has no reservable column ${column}`);
  }
  const find = async (): Promise<Row | undefined> =>
    (
      await db.query<Row>(
        `SELECT id, status, provider_message_id FROM ${table.table}
          WHERE tenant_id = $1 AND ${table.ownerColumn} = $2 AND template_key = $3 AND to_ref = $4`,
        [input.tenantId, input.ownerId, input.templateKey, to],
      )
    )[0];

  let row = await find();
  if (!row) {
    const columns = ['id', 'tenant_id', table.ownerColumn, 'template_key', 'channel', 'to_ref', 'status', ...extra.map(([c]) => c)];
    const values = [newId(table.idPrefix), input.tenantId, input.ownerId, input.templateKey, 'email', to, 'queued', ...extra.map(([, v]) => v)];
    const inserted = await db.query<Row>(
      `INSERT INTO ${table.table} (${columns.join(', ')})
       VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT (tenant_id, ${table.ownerColumn}, template_key, to_ref) DO NOTHING
       RETURNING id, status, provider_message_id`,
      values,
    );
    row = inserted[0] ?? (await find());
    if (!row) throw new Error(`${table.table}: the reserved row disappeared`);
  }
  return isDone(row)
    ? { kind: 'already_sent', notificationId: row.id, messageId: row.provider_message_id }
    : { kind: 'reserved', notificationId: row.id };
}

function senderDomain(from: string | null | undefined): string {
  if (!from) return 'operator.local';
  const at = from.lastIndexOf('@');
  return at === -1 ? 'operator.local' : from.slice(at + 1).replace(/[^a-z0-9.-]/gi, '') || 'operator.local';
}

/** The Message-ID a notification is sent with: stored without angle brackets, lower case. */
export function notificationMessageId(config: Config, notificationId: string): string {
  // Message-IDs are compared case-sensitively by the database and the ULID part
  // is upper case; one canonical form on both sides keeps thread lookups exact.
  return `${notificationId}@${senderDomain(config.mail.smtp?.from ?? config.mail.selfAddresses[0])}`.toLowerCase();
}

/** A sent notification found by its Message-ID: what it was about, newest first. */
export type SentNotification = {
  id: string;
  ownerId: string;
  templateKey: string;
  messageId: string;
  /** The table's extra columns (S3: `lead_id`), as stored. */
  extra: Record<string, string | null>;
  createdAt: Date;
};

/**
 * Which of our sent notifications an inbound email answers (ADR-0017 item 6):
 * the rows of one declared table whose Message-ID is among `messageIds`
 * (In-Reply-To and References, already in canonical form), newest first. The
 * order a system tries its clues in stays the system's own.
 */
export async function findNotificationsByMessageIds(
  db: Queryable,
  table: NotificationTable,
  tenantId: string,
  messageIds: readonly string[],
): Promise<SentNotification[]> {
  assertDeclared(table);
  const ids = [...new Set(messageIds.filter((id) => id !== ''))];
  if (ids.length === 0) return [];
  const extras = table.extraColumns.map((column) => `, ${column}`).join('');
  const rows = await db.query<Record<string, unknown> & { id: string; owner_id: string; template_key: string; provider_message_id: string; created_at: Date }>(
    `SELECT id, ${table.ownerColumn} AS owner_id, template_key, provider_message_id, created_at${extras}
       FROM ${table.table}
      WHERE tenant_id = $1 AND provider_message_id = ANY($2::text[])
      ORDER BY created_at DESC, id DESC`,
    [tenantId, ids],
  );
  return rows.map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    templateKey: row.template_key,
    messageId: row.provider_message_id,
    extra: Object.fromEntries(table.extraColumns.map((column) => [column, (row[column] as string | null | undefined) ?? null])),
    createdAt: row.created_at,
  }));
}

export type OutgoingContent = {
  subject: string;
  text: string;
  /**
   * The sender, when a system sends from its own address (ADR-0018 item 4: S4
   * from its `+procurement` alias). Without it the platform's SMTP_FROM is used.
   */
  from?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  /** Where the recipient's answer should go (ADR-0014 item 2). */
  replyTo?: string | null;
};

/**
 * Sends a reserved row and records the result. A recipient the server rejects
 * for good (550/551/553) is `undeliverable`, with no retry; any other failure
 * marks the row `failed` and is thrown again, so the run retries and reuses it.
 */
export async function deliverNotification(
  deps: { db: Queryable; config: Config; mail: MailSender },
  table: NotificationTable,
  input: { notificationId: string; to: string; content: OutgoingContent },
): Promise<{ status: 'sent' | 'undeliverable'; messageId: string | null }> {
  assertDeclared(table);
  const to = normalizeRecipient(input.to);
  const messageId = notificationMessageId(deps.config, input.notificationId);
  try {
    await deps.mail.send({
      to,
      subject: input.content.subject,
      text: input.content.text,
      messageId: `<${messageId}>`,
      inReplyTo: input.content.inReplyTo ?? undefined,
      references: input.content.references ?? [],
      ...(input.content.from ? { from: input.content.from } : {}),
      ...(input.content.replyTo ? { replyTo: input.content.replyTo } : {}),
    });
  } catch (error) {
    const undeliverable = error instanceof PermanentError;
    await deps.db.query(`UPDATE ${table.table} SET status = $2, error = $3 WHERE id = $1`, [
      input.notificationId,
      undeliverable ? 'undeliverable' : 'failed',
      errorMessage(error).slice(0, 500),
    ]);
    if (undeliverable) return { status: 'undeliverable', messageId: null };
    throw error;
  }
  await deps.db.query(
    `UPDATE ${table.table} SET status = 'sent', provider_message_id = $2, sent_at = now(), error = NULL WHERE id = $1`,
    [input.notificationId, messageId],
  );
  return { status: 'sent', messageId };
}

/**
 * Reserve, send, mark: the whole "send once" for a caller that needs no lock
 * around the reservation. Refuses our own addresses, so a system can never
 * mail itself into a loop.
 */
export async function sendOnce(
  deps: { db: Queryable; config: Config; mail: MailSender },
  table: NotificationTable,
  input: {
    tenantId: string;
    ownerId: string;
    templateKey: string;
    to: string;
    content: OutgoingContent;
    extra?: Record<string, string | null>;
  },
): Promise<{ notificationId: string; status: NotificationStatus; messageId: string | null }> {
  const to = normalizeRecipient(input.to);
  if (deps.config.mail.selfAddresses.includes(to)) {
    throw new Error(`refusing to send ${input.templateKey} to our own address ${to}`);
  }
  const reserved = await reserveNotification(deps.db, table, { ...input, to });
  if (reserved.kind === 'already_sent') {
    return { notificationId: reserved.notificationId, status: 'skipped_duplicate', messageId: reserved.messageId };
  }
  const result = await deliverNotification(deps, table, { notificationId: reserved.notificationId, to, content: input.content });
  return { notificationId: reserved.notificationId, ...result };
}
