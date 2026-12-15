/**
 * The last two steps of a vendor message (design §6, §9): run checks 1–12 and
 * keep every result, then record the quote or ask a person, and apply the
 * person's answer. Only a message that passes every check is recorded without
 * a person (rules §2.3).
 */
import { findTaskForRun, openTask } from '../../../platform/hitl/service.ts';
import type { HitlReason, Step, StepContext, StepOutcome } from '../../../platform/orchestration/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { BusinessRuleError, PermanentError } from '../../../shared/errors.ts';
import {
  CHECK_KEYS,
  gate,
  platformReasonFor,
  preChecks,
  quoteChecks,
  recheckAfterEdit,
  type CheckResult,
  type ParsedLine,
  type QuoteContext,
  type QuoteValues,
  type ReviewReason,
} from '../domain/checks.ts';
import { loadS4Config, type S4Config } from '../domain/config.ts';
import { MessageDecisionPayloadSchema, decisionShapeProblem, type MessageDecisionPayload } from '../domain/decision.ts';
import { addS4Event } from '../state/events.ts';
import { failedChecks, invitationsByIds, latestRound, loadMessage, messageForRun, recordChecks, type MessageRow } from '../state/messages.ts';
import { recordQuote } from '../state/quotes.ts';
import { hasActivePo } from '../state/rfqs.ts';
import type { ExtractOutput, IdentifyOutput, ReadDocumentsOutput } from './intake-steps.ts';

const STEP = 'resolve_decision';

export type CheckOutput = {
  round: number;
  decision: 'record' | 'review';
  reasons: ReviewReason[];
  hitlReason: HitlReason | null;
  invitationId: string | null;
  values: QuoteValues | null;
  lines: ParsedLine[];
  modelCondition: string | null;
};

type InvitationContext = Pick<QuoteContext, 'rfqStatus' | 'hasActivePo' | 'invitationHasActiveQuote' | 'deadlineAt'> & { rfqId: string | null };

/** What checks 5, 7 (late) and 12 need about one invitation, read now. */
async function invitationContext(db: Db, tenantId: string, invitationId: string | null): Promise<InvitationContext> {
  if (!invitationId) return { rfqId: null, rfqStatus: null, hasActivePo: false, invitationHasActiveQuote: null, deadlineAt: null };
  const rows = await db.query<{ rfq_id: string; status: string; deadline_at: Date | null; active_quotes: number }>(
    `SELECT r.id AS rfq_id, r.status, r.deadline_at,
            (SELECT count(*)::int FROM s4_quotes q WHERE q.rfq_vendor_id = v.id AND q.status = 'active') AS active_quotes
       FROM s4_rfq_vendors v JOIN s4_rfqs r ON r.id = v.rfq_id AND r.tenant_id = v.tenant_id
      WHERE v.tenant_id = $1 AND v.id = $2`,
    [tenantId, invitationId],
  );
  const row = rows[0];
  if (!row) return { rfqId: null, rfqStatus: null, hasActivePo: false, invitationHasActiveQuote: null, deadlineAt: null };
  return {
    rfqId: row.rfq_id,
    rfqStatus: row.status,
    hasActivePo: await hasActivePo(db, tenantId, row.rfq_id),
    invitationHasActiveQuote: row.active_quotes > 0,
    deadlineAt: row.deadline_at,
  };
}

function quoteContext(config: S4Config, invitation: InvitationContext, receivedAt: Date): QuoteContext {
  return {
    rfqStatus: invitation.rfqStatus,
    hasActivePo: invitation.hasActivePo,
    invitationHasActiveQuote: invitation.invitationHasActiveQuote,
    tenantCurrency: config.currency,
    numberFormat: config.numberFormat,
    dateOrder: config.dateOrder,
    kindConfidenceMin: config.kindConfidenceMin,
    conditionalTerms: config.conditionalPriceTerms,
    deadlineAt: invitation.deadlineAt,
    receivedAt,
  };
}

/** Checks 1–12, all kept in s4_message_checks (round 1), and the gate. */
export const checkStep: Step = {
  name: 'check',
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const config = await loadS4Config(ctx.db, tenantId);
    const message = await messageForRun(ctx.db, tenantId, ctx.runId);
    const { documents, otherAttachments } = ctx.outputs.read_documents as ReadDocumentsOutput;
    const { identification, unknownCodes } = ctx.outputs.identify as IdentifyOutput;
    const extract = ctx.outputs.extract as ExtractOutput;
    const invitationId = identification.result === 'known' ? identification.invitation.id : (identification.proposed?.id ?? null);
    const pre = preChecks({ identification, subject: message.subject, body: message.body_text, documents, otherAttachments });
    if (unknownCodes.length > 0) pre.results[0] = { ...pre.results[0]!, detail: { ...pre.results[0]!.detail, unknown_codes: unknownCodes } };
    const context = quoteContext(config, await invitationContext(ctx.db, tenantId, invitationId), message.received_at);
    const quote = pre.stop || extract.skipped
      ? null
      : quoteChecks(extract.extraction ? { ok: true, value: extract.extraction } : { ok: false, errors: extract.errors }, pre.source, context);
    const results: CheckResult[] = [...pre.results, ...(quote?.results ?? [])];
    const decided = gate(results);
    await recordChecks(ctx.db, { tenantId, messageId: message.id, round: 1, results });
    await ctx.db.query(`UPDATE s4_messages SET message_kind = $3, is_late = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      message.id,
      extract.extraction?.message_kind ?? null,
      quote?.values?.isLate ?? false,
    ]);
    await addS4Event(ctx.db, {
      tenantId,
      messageId: message.id,
      rfqVendorId: invitationId,
      eventType: 'message_checked',
      actorType: 'system',
      reason: decided.decision,
      payload: { reasons: decided.decision === 'review' ? decided.reasons : [], ignored: quote?.ignored ?? [], ignored_keys: extract.ignoredKeys },
    });
    const output: CheckOutput = {
      round: 1,
      decision: decided.decision,
      reasons: decided.decision === 'review' ? decided.reasons : [],
      hitlReason: decided.decision === 'review' ? decided.hitlReason : null,
      invitationId,
      values: quote?.values ?? null,
      lines: quote?.lines ?? [],
      modelCondition: quote?.modelCondition ?? null,
    };
    return { kind: 'continue', output };
  },
};

function summaryOf(message: MessageRow, reasons: readonly string[]): string {
  return `From ${message.from_address}, subject "${(message.subject ?? '(none)').slice(0, 120)}": ${reasons.join(', ')}.`;
}

/** Puts the message in the review queue and opens one task with S4's own expiry (design §9). */
async function askHuman(ctx: StepContext, message: MessageRow, reasons: ReviewReason[], check: CheckOutput, config: S4Config): Promise<StepOutcome> {
  const tenantId = ctx.tenant.tenantId;
  const hitlReason = platformReasonFor(reasons);
  await ctx.db.query(
    `UPDATE s4_messages SET status = 'needs_review', review_reasons = $3, processed_at = COALESCE(processed_at, now()), updated_at = now()
      WHERE tenant_id = $1 AND id = $2 AND status IN ('received','needs_review')`,
    [tenantId, message.id, reasons],
  );
  const invitation = check.invitationId ? (await invitationsByIds(ctx.db, tenantId, [check.invitationId]))[0] ?? null : null;
  const summary = summaryOf(message, reasons);
  const proposed = {
    message_id: message.id,
    reasons,
    invitation: invitation?.code ?? null,
    total_minor: check.values?.totalMinor ?? null,
    currency: check.values?.currency ?? null,
    tax_status: check.values?.taxStatus ?? null,
  };
  await openTask(ctx.db, { tenantId, runId: ctx.runId, stepName: STEP, reason: hitlReason, summary, proposed, expiresInHours: config.reviewExpiryHours });
  await addS4Event(ctx.db, { tenantId, messageId: message.id, rfqVendorId: check.invitationId, eventType: 'review_opened', actorType: 'system', reason: reasons.join(', '), payload: { reasons, platform_reason: hitlReason } });
  return { kind: 'wait_human', reason: hitlReason, summary, proposed, output: { waiting: true } };
}

/** The last writing step reads back what it wrote before calling the run done. */
async function readBack(ctx: StepContext, messageId: string, expected: string): Promise<StepOutcome> {
  const rows = await ctx.db.query<{ status: string; quotes: number }>(
    `SELECT m.status, (SELECT count(*)::int FROM s4_quotes q WHERE q.message_id = m.id) AS quotes FROM s4_messages m WHERE m.tenant_id = $1 AND m.id = $2`,
    [ctx.tenant.tenantId, messageId],
  );
  const row = rows[0];
  if (!row || row.status !== expected || (expected === 'recorded' && row.quotes !== 1)) {
    throw new PermanentError(`read-back failed for message ${messageId}: ${JSON.stringify(row)}, expected ${expected}`);
  }
  return { kind: 'done', output: { final: row.status } };
}

function parsePayload(raw: unknown): MessageDecisionPayload {
  const parsed = MessageDecisionPayloadSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new BusinessRuleError(`decision payload is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

const EMPTY_VALUES = (config: S4Config, receivedAt: Date, deadlineAt: Date | null): QuoteValues => ({
  totalMinor: null,
  totalAsWritten: null,
  currency: config.currency,
  currencyAssumed: true,
  subtotalMinor: null,
  taxMinor: null,
  taxStatus: 'not_stated',
  availableFrom: null,
  availableFromAsWritten: null,
  validUntil: null,
  validUntilAsWritten: null,
  isConditional: false,
  conditionAsWritten: null,
  isLate: deadlineAt !== null && receivedAt.getTime() > deadlineAt.getTime(),
});

/** The guards of design §9 before a person's approve or edit records a quote. */
function recordGuard(values: QuoteValues | null, invitationId: string | null, rfqStatus: string | null, config: S4Config): string | null {
  if (!invitationId) return 'choose the invitation this quote belongs to (edit)';
  if (!values || values.totalMinor === null) return 'the quote has no total; type it (edit)';
  if (values.currency !== config.currency) return `the quote is in ${values.currency}, not ${config.currency}`;
  if (rfqStatus !== 'open') return `the request for quotes is ${rfqStatus ?? 'missing'}; reject the message as late_quote instead`;
  return null;
}

async function applyReject(ctx: StepContext, message: MessageRow, payload: MessageDecisionPayload, decidedBy: string): Promise<StepOutcome> {
  const tenantId = ctx.tenant.tenantId;
  const reason = payload.reason_code!;
  const invitationId = payload.rfq_vendor_id ?? message.rfq_vendor_id;
  if (reason === 'vendor_declined' && !invitationId) throw new BusinessRuleError('a decline needs the invitation it belongs to');
  if (payload.rfq_vendor_id && (await invitationsByIds(ctx.db, tenantId, [payload.rfq_vendor_id])).length === 0) {
    throw new BusinessRuleError('the chosen invitation is not one of this tenant');
  }
  const status = reason === 'not_related' ? 'dismissed' : 'handled';
  await ctx.db.tx(async (tx) => {
    if (reason === 'vendor_declined') {
      const invitation = await tx.query<{ rfq_id: string }>('SELECT rfq_id FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, invitationId]);
      await tx.query(`UPDATE s4_rfq_vendors SET status = 'declined', updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status IN ('sent','quoted','undeliverable')`, [tenantId, invitationId]);
      const withdrawn = await tx.query<{ id: string }>(
        `UPDATE s4_quotes SET status = 'withdrawn', updated_at = now() WHERE tenant_id = $1 AND rfq_vendor_id = $2 AND status = 'active' RETURNING id`,
        [tenantId, invitationId],
      );
      for (const quote of withdrawn) {
        await addS4Event(tx, { tenantId, rfqId: invitation[0]?.rfq_id ?? null, rfqVendorId: invitationId, messageId: message.id, eventType: 'quote_withdrawn', actorType: 'human', actorId: decidedBy, reason, payload: { quote_id: quote.id } });
      }
    }
    await tx.query(
      `UPDATE s4_messages SET status = $3, resolution = $4, resolution_note = $5, decided_by = $6, rfq_vendor_id = COALESCE($7, rfq_vendor_id),
              rfq_vendor_source = CASE WHEN $7::text IS NULL THEN rfq_vendor_source ELSE 'human' END,
              processed_at = COALESCE(processed_at, now()), updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, message.id, status, reason, payload.note ?? null, decidedBy, payload.rfq_vendor_id ?? null],
    );
  });
  // Design §1.5: "a person says it is not a quote" ends the run REJECTED, for handled and dismissed alike.
  const check = await loadMessage(ctx.db, tenantId, message.id);
  if (check?.status !== status) throw new PermanentError(`read-back failed for message ${message.id}: ${check?.status ?? 'missing'}, expected ${status}`);
  return { kind: 'reject', reason: 'hitl_rejected', output: { final: status, reason_code: reason } };
}

/**
 * Records the quote when the gate passed; otherwise asks a person and applies
 * the answer (design §9). Waits while the task is open; on resume reads the
 * answer to its own task only.
 */
export const resolveDecisionStep: Step = {
  name: STEP,
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const check = ctx.outputs.check as CheckOutput;
    const config = await loadS4Config(ctx.db, tenantId);
    const message = await messageForRun(ctx.db, tenantId, ctx.runId);
    const task = await findTaskForRun(ctx.db, tenantId, ctx.runId, STEP);

    if (!task) {
      if (message.status === 'recorded') return readBack(ctx, message.id, 'recorded');
      if (check.decision === 'review') return askHuman(ctx, message, check.reasons, check, config);
      const recorded = await recordQuote(ctx.db, {
        tenantId,
        messageId: message.id,
        rfqVendorId: check.invitationId!,
        values: check.values!,
        totalSource: 'model',
        recordedBy: null,
        overriddenChecks: [],
      });
      if (recorded.ok) return readBack(ctx, message.id, 'recorded');
      // The state changed between the checks and now (request closed, a quote from the same vendor won the race).
      const late: ReviewReason = recorded.reason === 'rfq_not_open' ? 'rfq_not_open' : 'revised_quote';
      await recordChecks(ctx.db, {
        tenantId,
        messageId: message.id,
        round: 1,
        results: [{ key: late === 'rfq_not_open' ? 'rfq_accepting' : 'first_quote', result: 'fail', reason: late, detail: { found_when_recording: true } }],
      });
      return askHuman(ctx, message, [late], check, config);
    }

    if (task.decision === null) {
      return { kind: 'wait_human', reason: task.reason as HitlReason, summary: task.decided_at === null ? task.summary : `Reopened after it expired. ${task.summary}`, proposed: task.proposed, output: { waiting: true } };
    }

    const decidedBy = task.decided_by!;
    const payload = parsePayload(task.decision_payload);
    const shape = decisionShapeProblem({ decision: task.decision, payload });
    if (shape) throw new BusinessRuleError(shape);
    if (message.status === 'recorded') return readBack(ctx, message.id, 'recorded');
    if (message.status === 'handled' || message.status === 'dismissed') return { kind: 'reject', reason: 'hitl_rejected', output: { final: message.status } };
    await addS4Event(ctx.db, { tenantId, messageId: message.id, rfqVendorId: message.rfq_vendor_id, eventType: 'message_decided', actorType: 'human', actorId: decidedBy, reason: task.decision, payload });

    if (task.decision === 'reject') {
      if (!payload.reason_code) throw new BusinessRuleError('a rejection needs a reason code');
      return applyReject(ctx, message, payload, decidedBy);
    }

    if (task.decision === 'approve') {
      const invitation = await invitationContext(ctx.db, tenantId, message.rfq_vendor_id);
      const problem = recordGuard(check.values, message.rfq_vendor_id, invitation.rfqStatus, config);
      if (problem) throw new BusinessRuleError(problem);
      const overridden = await failedChecks(ctx.db, message.id, await latestRound(ctx.db, message.id));
      const recorded = await recordQuote(ctx.db, { tenantId, messageId: message.id, rfqVendorId: message.rfq_vendor_id!, values: check.values!, totalSource: 'model', recordedBy: decidedBy, overriddenChecks: overridden });
      if (!recorded.ok) throw new BusinessRuleError(`the quote cannot be recorded: ${recorded.reason}`);
      return readBack(ctx, message.id, 'recorded');
    }

    // edit: the corrections, checks 5 and 9–12 again (round 2), then record.
    const invitationId = payload.rfq_vendor_id ?? message.rfq_vendor_id;
    if (payload.rfq_vendor_id && (await invitationsByIds(ctx.db, tenantId, [payload.rfq_vendor_id])).length === 0) {
      throw new BusinessRuleError('the chosen invitation is not one of this tenant');
    }
    const invitation = await invitationContext(ctx.db, tenantId, invitationId);
    const base = check.values ?? EMPTY_VALUES(config, message.received_at, invitation.deadlineAt);
    const source = [message.subject, message.body_text].filter(Boolean).join('\n');
    const again = recheckAfterEdit({
      values: { ...base, isLate: invitation.deadlineAt !== null && message.received_at.getTime() > invitation.deadlineAt.getTime() },
      correction: {
        ...(payload.total_minor !== undefined ? { totalMinor: payload.total_minor } : {}),
        ...(payload.tax_status !== undefined ? { taxStatus: payload.tax_status } : {}),
        ...(payload.available_from !== undefined ? { availableFrom: payload.available_from } : {}),
        ...(payload.valid_until !== undefined ? { validUntil: payload.valid_until } : {}),
      },
      source,
      context: { ...quoteContext(config, invitation, message.received_at) },
      lines: check.lines,
      modelCondition: check.modelCondition,
    });
    const problem = recordGuard(again.values, invitationId, invitation.rfqStatus, config);
    if (problem) throw new BusinessRuleError(problem);
    const round = (await latestRound(ctx.db, message.id)) + 1;
    await recordChecks(ctx.db, { tenantId, messageId: message.id, round, results: again.results });
    const rechecked = new Set(again.results.map((r) => r.key));
    const firstRound = await failedChecks(ctx.db, message.id, 1);
    const skippedByHuman = again.totalSource === 'human' ? ['total_in_text', 'amounts_explained'] : [];
    const overridden = [
      ...again.results.filter((r) => r.result === 'fail').map((r) => r.key),
      ...firstRound.filter((key) => !rechecked.has(key as (typeof CHECK_KEYS)[number]) && !skippedByHuman.includes(key)),
    ];
    if (payload.rfq_vendor_id) {
      await ctx.db.query(`UPDATE s4_messages SET rfq_vendor_id = $3, rfq_vendor_source = 'human', updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, message.id, payload.rfq_vendor_id]);
    }
    const recorded = await recordQuote(ctx.db, {
      tenantId,
      messageId: message.id,
      rfqVendorId: invitationId!,
      values: again.values,
      totalSource: again.totalSource,
      recordedBy: decidedBy,
      overriddenChecks: [...new Set(overridden)],
    });
    if (!recorded.ok) throw new BusinessRuleError(`the quote cannot be recorded: ${recorded.reason}`);
    return readBack(ctx, message.id, 'recorded');
  },
};

/** For the reconciliation of AC-7: every S4 email event has exactly one message. */
export async function unreconciledEmails(db: Db, tenantId: string): Promise<{ events: number; messages: number }> {
  const rows = await db.query<{ events: number; messages: number }>(
    `SELECT (SELECT count(*)::int FROM events WHERE tenant_id = $1 AND type = 'procurement.message.received') AS events,
            (SELECT count(*)::int FROM s4_messages WHERE tenant_id = $1) AS messages`,
    [tenantId],
  );
  return rows[0]!;
}

