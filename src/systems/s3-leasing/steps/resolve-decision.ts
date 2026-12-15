import { findTaskForRun, openTask } from '../../../platform/hitl/service.ts';
import type { HitlReason, Step, StepContext, StepOutcome } from '../../../platform/orchestration/types.ts';
import { BusinessRuleError, PermanentError } from '../../../shared/errors.ts';
import type { GateDecision } from '../domain/checks.ts';
import { loadS3Config, type S3Config } from '../domain/config.ts';
import { S3DecisionPayloadSchema, type S3DecisionPayload } from '../domain/decision.ts';
import { keepWrittenValues, validateLeasingExtraction } from '../domain/extraction-schema.ts';
import { isNoReply, isOwnAddress } from '../../../platform/adapters/email/addresses.ts';
import type { TemplateData } from '../domain/templates.ts';
import { sourceText, writtenIn } from '../domain/text.ts';
import { addLeadEvent } from '../state/events.ts';
import { changeInquiryStatus, inquiryForRun, latestCheckRound, loadInquiry, ownAddresses, recordChecks, type InquiryRow } from '../state/inquiries.ts';
import { attachToLead, loadLead } from '../state/leads.ts';
import { sendLeadReply } from '../state/replies.ts';
import { runCheckRound, type CheckOutput } from './check.ts';
import type { RedirectOutput } from './send-redirect.ts';

const STEP = 'resolve_decision';

function summaryOf(inquiry: InquiryRow, reasons: readonly string[], redirect: RedirectOutput | undefined): string {
  const who = inquiry.channel === 'portal' ? `portal ${inquiry.portal_key ?? ''}`.trim() : 'direct email';
  const sent = redirect?.status === 'sent' || redirect?.status === 'already_sent' ? ' Redirect to maintenance sent.' : '';
  return `${who}, subject "${(inquiry.subject ?? '(none)').slice(0, 120)}": ${reasons.join(', ')}.${sent}`;
}

/** Puts the inquiry in the review queue and opens one task, with S3's own expiry (design §10). */
async function askHuman(ctx: StepContext, inquiry: InquiryRow, decision: Exclude<GateDecision, { kind: 'lead' }>, config: S3Config, note?: string): Promise<StepOutcome> {
  await changeInquiryStatus(ctx.db, { tenantId: ctx.tenant.tenantId, inquiryId: inquiry.id, from: ['received', 'needs_review'], to: 'needs_review', set: { review_reasons: decision.reasons } });
  const redirect = ctx.outputs.send_redirect as RedirectOutput | undefined;
  const summary = `${note ? `${note} ` : ''}${summaryOf(inquiry, decision.reasons, redirect)}`;
  const proposed = { inquiry_id: inquiry.id, reasons: decision.reasons, redirect: redirect?.status ?? null, reply_target: inquiry.reply_target };
  // Opened here with S3's expiry; the worker's own call for the same step is then a no-op.
  await openTask(ctx.db, { tenantId: ctx.tenant.tenantId, runId: ctx.runId, stepName: STEP, reason: decision.platformReason, summary, proposed, expiresInHours: config.reviewExpiryHours });
  await addLeadEvent(ctx.db, { tenantId: ctx.tenant.tenantId, inquiryId: inquiry.id, eventType: 'review_opened', actorType: 'system', reason: decision.reasons.join(', '), payload: { reasons: decision.reasons, platform_reason: decision.platformReason } });
  return { kind: 'wait_human', reason: decision.platformReason, summary, proposed, output: { waiting: true } };
}

/**
 * Lead Recorder + Acknowledger + read-back (design §8 step 5). Every part is
 * safe to repeat: an attached inquiry keeps its lead, a reserved reply keeps
 * its row. Check 9 (ack_interval) is decided here, under the lead's lock.
 */
async function recordAndReply(
  ctx: StepContext,
  inquiryId: string,
  input: { round: number; template: CheckOutput['template']; actor: { type: 'system' | 'human'; id: string | null }; config: S3Config },
): Promise<StepOutcome> {
  const tenantId = ctx.tenant.tenantId;
  let inquiry = await loadInquiry(ctx.db, tenantId, inquiryId);
  const attached = await attachToLead(ctx.db, inquiry, {
    tenantId,
    contact: inquiry.reply_target,
    contactSource: inquiry.reply_target ? inquiry.reply_target_source : null,
    name: inquiry.contact_name_as_written,
    phone: inquiry.contact_phone_as_written,
    actor: input.actor,
  });
  inquiry = await loadInquiry(ctx.db, tenantId, inquiryId);
  const lead = await loadLead(ctx.db, tenantId, attached.leadId);
  const template = input.template ?? 'lead_ack_general';

  let reply: string;
  if (!inquiry.reply_target) {
    reply = 'no_reply_target';
    await recordChecks(ctx.db, { tenantId, inquiryId, round: input.round, results: [{ key: 'ack_interval', result: 'skip', outcome: 'no_reply_target' }] });
    await addLeadEvent(ctx.db, { tenantId, leadId: lead.id, inquiryId, eventType: 'notification_skipped', actorType: 'system', reason: 'no_reply_target', payload: { template } });
  } else {
    const data: TemplateData =
      template === 'lead_ack_listing' && inquiry.listing_snapshot
        ? { key: 'lead_ack_listing', leadCode: lead.reference_code, listing: inquiry.listing_snapshot }
        : template === 'lead_ack_not_listed'
          ? { key: 'lead_ack_not_listed', leadCode: lead.reference_code, importedAt: (await lastImport(ctx, tenantId)) ?? new Date().toISOString() }
          : { key: 'lead_ack_general', leadCode: lead.reference_code };
    const result = await sendLeadReply(ctx, {
      tenantId,
      inquiryId,
      leadId: lead.id,
      to: inquiry.reply_target,
      template: data.key as 'lead_ack_listing' | 'lead_ack_not_listed' | 'lead_ack_general',
      data,
      locale: ctx.tenant.locale,
      inReplyTo: inquiry.message_id,
      replyTo: input.config.inboundAddresses[0]!,
      windowHours: input.config.ackMinIntervalHours,
      ownAddresses: await ownAddresses(ctx.db, ctx.config.mail.selfAddresses),
    });
    reply = result.status;
    if (result.status === 'skipped_interval') {
      await recordChecks(ctx.db, { tenantId, inquiryId, round: input.round, results: [{ key: 'ack_interval', result: 'fail', outcome: 'ack_skipped_interval', detail: { blocked_by: result.blockingNotificationId } }] });
      await addLeadEvent(ctx.db, { tenantId, leadId: lead.id, inquiryId, eventType: 'notification_skipped', actorType: 'system', reason: 'ack_interval', payload: { template: data.key } });
    } else {
      await recordChecks(ctx.db, { tenantId, inquiryId, round: input.round, results: [{ key: 'ack_interval', result: 'pass', outcome: result.status }] });
      if (result.status === 'undeliverable') {
        await addLeadEvent(ctx.db, { tenantId, leadId: lead.id, inquiryId, eventType: 'notification_skipped', actorType: 'system', reason: 'undeliverable', payload: { template: data.key, notification_id: result.notificationId } });
      } else {
        // `already_sent`: a worker died after the send, before these two writes (chaos S3-C2). Finish them, once.
        await ctx.db.query(
          `UPDATE s3_leads l SET first_response_at = n.sent_at, updated_at = now() FROM s3_notifications n
            WHERE l.tenant_id = $1 AND l.id = $2 AND l.first_response_at IS NULL AND n.id = $3 AND n.tenant_id = l.tenant_id`,
          [tenantId, lead.id, result.notificationId],
        );
        const told = await ctx.db.query(`SELECT 1 FROM s3_lead_events WHERE tenant_id = $1 AND inquiry_id = $2 AND event_type = 'notified' LIMIT 1`, [tenantId, inquiryId]);
        if (!told[0]) {
          await addLeadEvent(ctx.db, { tenantId, leadId: lead.id, inquiryId, eventType: 'notified', actorType: 'system', reason: data.key, payload: { notification_id: result.notificationId } });
        }
      }
    }
  }

  // Read back what was written before calling it done (rules: the last writing step reads back).
  const check = await ctx.db.query<{ status: string; lead_id: string | null; lead_status: string | null; replies: number }>(
    `SELECT i.status, i.lead_id, l.status AS lead_status,
            (SELECT count(*)::int FROM s3_notifications n WHERE n.inquiry_id = i.id AND n.template_key LIKE 'lead_ack_%' AND n.status IN ('sent','delivered','undeliverable')) AS replies
       FROM s3_inquiries i LEFT JOIN s3_leads l ON l.id = i.lead_id AND l.tenant_id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [tenantId, inquiryId],
  );
  const row = check[0]!;
  const replyAccountedFor = reply === 'no_reply_target' || reply === 'skipped_interval' || row.replies === 1;
  if (row.status !== 'attached' || row.lead_id !== lead.id || !row.lead_status || !replyAccountedFor) {
    throw new PermanentError(`read-back failed for inquiry ${inquiryId}: ${JSON.stringify(row)} reply=${reply}`);
  }
  return { kind: 'done', output: { final: 'attached', lead_id: lead.id, lead_code: lead.reference_code, link: attached.reason, reply, template } };
}

async function lastImport(ctx: StepContext, tenantId: string): Promise<string | null> {
  const rows = await ctx.db.query<{ applied_at: Date | null }>('SELECT max(applied_at) AS applied_at FROM s3_listing_imports WHERE tenant_id = $1', [tenantId]);
  return rows[0]?.applied_at ? rows[0].applied_at.toISOString() : null;
}

function parsePayload(raw: unknown): S3DecisionPayload {
  const parsed = S3DecisionPayloadSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new BusinessRuleError(`decision payload is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

/** A person may only choose an address that is written in this email, and never one of ours (design §10, rules §3.3). */
export function replyAddressAllowed(inquiry: Pick<InquiryRow, 'from_address' | 'reply_to_addresses' | 'subject' | 'body_text'>, address: string, own: readonly string[]): string | null {
  const candidate = address.trim().toLowerCase();
  const inHeaders = candidate === inquiry.from_address || inquiry.reply_to_addresses.includes(candidate);
  if (!inHeaders && !writtenIn(candidate, sourceText(inquiry.subject, inquiry.body_text))) return 'the reply address must be written in this email';
  if (isOwnAddress(candidate, own)) return 'the reply address is one of our own addresses';
  if (isNoReply(candidate)) return 'the reply address is a no-reply address';
  return null;
}

/**
 * Applies the gate's decision, then the person's (design §8, §10). Waits while
 * the task is open; on resume reads the answer to its own task (scoped to this
 * step) and acts on it. Every path to a lead goes through `recordAndReply`.
 */
export const resolveDecisionStep: Step = {
  name: STEP,
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const check = ctx.outputs.check as CheckOutput;
    const config = await loadS3Config(ctx.db, tenantId);
    const inquiry = await inquiryForRun(ctx.db, tenantId, ctx.runId);
    const task = await findTaskForRun(ctx.db, tenantId, ctx.runId, STEP);

    if (!task) {
      if (inquiry.status === 'attached') {
        // A retry after the lead was recorded: finish the reply and the read-back.
        return recordAndReply(ctx, inquiry.id, { round: check.round, template: check.template, actor: { type: 'system', id: null }, config });
      }
      if (check.decision.kind === 'lead') {
        return recordAndReply(ctx, inquiry.id, { round: check.round, template: check.template, actor: { type: 'system', id: null }, config });
      }
      return askHuman(ctx, inquiry, check.decision, config);
    }

    if (task.decision === null) {
      return {
        kind: 'wait_human',
        reason: task.reason as HitlReason,
        summary: task.decided_at === null ? task.summary : `Reopened after it expired. ${task.summary}`,
        proposed: task.proposed,
        output: { waiting: true },
      };
    }

    const payload = parsePayload(task.decision_payload);
    const actor = { type: 'human' as const, id: task.decided_by };
    await addLeadEvent(ctx.db, { tenantId, inquiryId: inquiry.id, leadId: inquiry.lead_id, eventType: 'decided', actorType: 'human', actorId: task.decided_by, reason: `hitl:${task.decision}`, payload });

    if (task.decision === 'reject') {
      if (!payload.reason_code) throw new BusinessRuleError('a rejection needs a reason code');
      const moved = await changeInquiryStatus(ctx.db, {
        tenantId,
        inquiryId: inquiry.id,
        from: ['needs_review'],
        to: 'not_a_lead',
        set: { not_a_lead_reason: payload.reason_code, not_a_lead_note: payload.note ?? null },
      });
      if (!moved && inquiry.status !== 'not_a_lead') throw new BusinessRuleError(`inquiry ${inquiry.id} cannot be rejected from ${inquiry.status}`);
      // A redirect already sent is not sent again: nothing here sends.
      return { kind: 'reject', reason: 'hitl_rejected', output: { final: 'not_a_lead', reason_code: payload.reason_code } };
    }

    if (task.decision === 'approve') {
      return recordAndReply(ctx, inquiry.id, { round: await latestCheckRound(ctx.db, inquiry.id), template: check.template, actor, config });
    }

    // edit: check the corrections (second line behind the page), then run checks 5–9 again with them.
    if (payload.listing_id) {
      const listed = await ctx.db.query('SELECT 1 FROM s3_listings WHERE tenant_id = $1 AND id = $2 AND status = $3', [tenantId, payload.listing_id, 'listed']);
      if (listed.length === 0) throw new BusinessRuleError('the chosen unit is not a listed unit of this tenant');
    }
    if (payload.reply_address) {
      const problem = replyAddressAllowed(inquiry, payload.reply_address, await ownAddresses(ctx.db, ctx.config.mail.selfAddresses));
      if (problem) throw new BusinessRuleError(problem);
    }
    const stored = await ctx.db.query<{ validated_output: unknown }>(
      `SELECT validated_output FROM s3_extractions WHERE tenant_id = $1 AND inquiry_id = $2 AND schema_valid ORDER BY attempt DESC LIMIT 1`,
      [tenantId, inquiry.id],
    );
    const validated = stored[0] ? validateLeasingExtraction(stored[0].validated_output) : null;
    const kept = validated?.ok ? keepWrittenValues(validated.value, sourceText(inquiry.subject, inquiry.body_text)) : null;
    const round = await runCheckRound(ctx, {
      inquiry,
      config,
      extraction: kept?.value ?? null,
      extractionErrors: [],
      ignored: kept?.ignored ?? [],
      corrections: { listingId: payload.listing_id ?? null, replyAddress: payload.reply_address ?? null, contactName: payload.contact_name ?? null },
    });
    return recordAndReply(ctx, inquiry.id, { round: round.round, template: round.template ?? 'lead_ack_general', actor, config });
  },
};
