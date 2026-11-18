import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { classifyInbound, type SkipReason } from '../../../platform/adapters/email/filter.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { SYSTEM_KEY, type Config } from '../../../platform/config.ts';
import type { Db } from '../../../platform/state/db.ts';
import { resolveTenantByInboundAddress } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { resolveThread } from '../domain/thread.ts';

export type StoredAttachment = {
  filename: string | null;
  mimeType: string;
  bytes: number;
  checksum: string;
  storageRef: string;
  kind: 'image' | 'pdf' | 'audio' | 'other';
};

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

export type IngestResult =
  | { kind: 'created'; eventId: string; runId: string; requestId?: string }
  | { kind: 'duplicate'; eventId: string }
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'unknown_recipient'; address: string };

function attachmentKind(mimeType: string): StoredAttachment['kind'] {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'other';
}

/**
 * Writes attachments to disk in the order they came, until their total would
 * pass MAX_ATTACHMENT_BYTES. The rest are only named, so the coordinator knows
 * something was sent that the system did not keep.
 */
async function storeAttachments(
  config: Config,
  tenantId: string,
  email: InboundEmail,
): Promise<{ stored: StoredAttachment[]; notStored: { filename: string | null; bytes: number }[] }> {
  if (email.attachments.length === 0) return { stored: [], notStored: [] };
  const dir = path.resolve(config.mail.attachmentDir, tenantId);
  await mkdir(dir, { recursive: true });

  const stored: StoredAttachment[] = [];
  const notStored: { filename: string | null; bytes: number }[] = [];
  let total = 0;
  for (const attachment of email.attachments) {
    if (total + attachment.bytes > config.mail.maxAttachmentBytes) {
      notStored.push({ filename: attachment.filename, bytes: attachment.bytes });
      continue;
    }
    total += attachment.bytes;
    const extension = attachment.filename?.includes('.')
      ? path.extname(attachment.filename).slice(0, 10)
      : '';
    const filename = `${attachment.checksumSha256}${extension}`;
    await writeFile(path.join(dir, filename), attachment.content);
    stored.push({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      bytes: attachment.bytes,
      checksum: attachment.checksumSha256,
      storageRef: path.posix.join(config.mail.attachmentDir.replace(/\\/g, '/'), tenantId, filename),
      kind: attachmentKind(attachment.mimeType),
    });
  }
  return { stored, notStored };
}

/**
 * L1 for email: filter, resolve tenant, deduplicate on Message-ID, and record
 * the event plus a RECEIVED run in one transaction. No business logic here.
 */
export async function ingestEmail(
  deps: { db: Db; config: Config },
  email: InboundEmail,
): Promise<IngestResult> {
  const decision = classifyInbound(email, {
    addresses: deps.config.mail.selfAddresses,
    allowedSenders: deps.config.mail.senderAllowlist,
  });
  if (!decision.accept) return { kind: 'skipped', reason: decision.reason };

  let tenant = null;
  let matchedAddress: string | null = null;
  for (const recipient of email.to) {
    const resolved = await resolveTenantByInboundAddress(deps.db, recipient.address, SYSTEM_KEY);
    if (resolved) {
      tenant = resolved;
      matchedAddress = recipient.address;
      break;
    }
  }
  if (!tenant) {
    return { kind: 'unknown_recipient', address: email.to[0]?.address ?? matchedAddress ?? '(none)' };
  }

  // Checked before anything is written: the mailbox hands the same message out
  // again after a restart, and a known message must not rewrite its attachments.
  const known = await deps.db.query<{ id: string }>(
    'SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3',
    [tenant.tenantId, 'email', email.messageId],
  );
  if (known[0]) return { kind: 'duplicate', eventId: known[0].id };

  const thread = await resolveThread(deps.db, tenant.tenantId, email);
  const { stored: attachments, notStored } = await storeAttachments(deps.config, tenant.tenantId, email);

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
      [runId, tenant.tenantId, SYSTEM_KEY, eventId],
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
