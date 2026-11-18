import type { SkipReason } from '../../../platform/adapters/email/filter.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { routeEmail, type EmailIngestDeps } from '../../../platform/adapters/email/router.ts';
import type { Config } from '../../../platform/config.ts';
import type { Db } from '../../../platform/state/db.ts';
import { storeAttachments, type StoredAttachment } from '../../../platform/storage/attachments.ts';
import type { InboundRoute } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { resolveThread } from '../domain/thread.ts';
import { S1_SYSTEM_KEY } from '../system-key.ts';

export type { StoredAttachment };

export type EmailEventPayload = {
  message_id: string;
  from: { address: string; name: string | null };
  to: string[];
  subject: string | null;
  text: string | null;
  received_at: string;
  in_reply_to: string | null;
  references: string[];
  attachments: StoredAttachment[];
  /** Attachments over MAX_ATTACHMENT_BYTES: named here, never written to disk. */
  attachments_not_stored?: { filename: string | null; bytes: number }[];
  request_id?: string;
};

/** What S1 does with a message the platform router gave it. */
export type S1IngestResult =
  | { kind: 'created'; eventId: string; runId: string; requestId?: string }
  | { kind: 'duplicate'; eventId: string };

export type IngestResult =
  | S1IngestResult
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'unknown_recipient'; address: string };

/**
 * S1's part of email intake, called by the platform router for a message sent
 * to an S1 address (ADR-0011): deduplicate on Message-ID, find the thread,
 * store attachments, and record the event plus a RECEIVED run in one
 * transaction. No business logic here.
 *
 * The event's external_id is the bare Message-ID. Another system that takes the
 * same message for the same tenant must use a different external_id (S2 adds a
 * suffix), or the two would deduplicate each other.
 */
export async function ingestS1Email(
  deps: EmailIngestDeps,
  email: InboundEmail,
  route: InboundRoute,
): Promise<S1IngestResult> {
  const tenant = route.tenant;

  // Checked before anything is written: the mailbox hands the same message out
  // again after a restart, and a known message must not rewrite its attachments.
  const known = await deps.db.query<{ id: string }>(
    'SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3',
    [tenant.tenantId, 'email', email.messageId],
  );
  if (known[0]) return { kind: 'duplicate', eventId: known[0].id };

  const thread = await resolveThread(deps.db, tenant.tenantId, email);
  const { stored: attachments, notStored } = await storeAttachments(
    { attachmentDir: deps.config.mail.attachmentDir, maxAttachmentBytes: deps.config.mail.maxAttachmentBytes },
    tenant.tenantId,
    email.attachments,
  );

  const payload: EmailEventPayload = {
    message_id: email.messageId,
    from: email.from,
    to: email.to.map((recipient) => recipient.address),
    subject: email.subject,
    text: email.text,
    received_at: (email.date ?? new Date()).toISOString(),
    in_reply_to: email.inReplyTo,
    references: email.references,
    attachments,
    ...(notStored.length > 0 ? { attachments_not_stored: notStored } : {}),
    ...(thread ? { request_id: thread.requestId } : {}),
  };

  const eventId = newId('evt');
  const runId = newId('run');
  const eventType = thread ? 'maintenance.request.followup' : 'maintenance.request.received';

  const result = await deps.db.tx(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO events (id, tenant_id, source, type, schema_version, external_id, occurred_at, payload, raw_payload)
       VALUES ($1,$2,'email',$3,1,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, source, external_id) DO NOTHING
       RETURNING id`,
      [
        eventId,
        tenant.tenantId,
        eventType,
        email.messageId,
        email.date ?? new Date(),
        JSON.stringify(payload),
        JSON.stringify({
          subject: email.subject,
          from: email.from,
          to: payload.to,
          text: email.text,
          headers: {
            'auto-submitted': email.autoSubmitted,
            precedence: email.precedence,
            'list-id': email.listId,
          },
        }),
      ],
    );

    const row = inserted[0];
    if (!row) return { duplicate: true as const };

    await client.query(
      `INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status)
       VALUES ($1,$2,$3,$4,'RECEIVED')`,
      [runId, tenant.tenantId, S1_SYSTEM_KEY, eventId],
    );

    return { duplicate: false as const, eventId: row.id, runId };
  });

  if (result.duplicate) {
    const existing = await deps.db.query<{ id: string }>(
      'SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3',
      [tenant.tenantId, 'email', email.messageId],
    );
    return { kind: 'duplicate', eventId: existing[0]!.id };
  }

  return {
    kind: 'created',
    eventId: result.eventId,
    runId: result.runId,
    ...(thread ? { requestId: thread.requestId } : {}),
  };
}

/**
 * One message through the platform filter and router, as S1 alone would see it
 * (tests, `npm run demo`). The poller does not use this: it routes every
 * message to every registered system (scripts/poll-email.ts).
 */
export async function ingestEmail(deps: { db: Db; config: Config }, email: InboundEmail): Promise<IngestResult> {
  const outcome = await routeEmail(deps, email, { [S1_SYSTEM_KEY]: ingestS1Email });
  if (outcome.kind !== 'routed') return outcome;
  // Only S1's handler was given, so every result is S1's; the first is the
  // one for the first S1 tenant among the recipients.
  return outcome.results[0]!.result;
}

export type BatchOutcome =
  | { email: InboundEmail; ok: true; result: IngestResult }
  | { email: InboundEmail; ok: false; error: unknown };

/**
 * Ingests each message on its own. One message that cannot be ingested must
 * not stop the ones behind it: intake for a whole mailbox would otherwise hang
 * on a single bad email, retried forever at the head of the queue.
 */
export async function ingestBatch(
  deps: { db: Db; config: Config },
  emails: InboundEmail[],
): Promise<BatchOutcome[]> {
  const outcomes: BatchOutcome[] = [];
  for (const email of emails) {
    try {
      outcomes.push({ email, ok: true, result: await ingestEmail(deps, email) });
    } catch (error) {
      outcomes.push({ email, ok: false, error });
    }
  }
  return outcomes;
}
