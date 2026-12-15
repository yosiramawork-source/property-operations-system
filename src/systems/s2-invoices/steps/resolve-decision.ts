import { findTaskForRun } from '../../../platform/hitl/service.ts';
import type { HitlReason, Step, StepContext, StepOutcome } from '../../../platform/orchestration/types.ts';
import { BusinessRuleError } from '../../../shared/errors.ts';
import { applyHumanEdit, type GateDecision, type ReviewReason } from '../domain/checks.ts';
import { loadS2Config } from '../domain/config.ts';
import { S2DecisionPayloadSchema, type S2DecisionPayload } from '../domain/decision.ts';
import { exponentOf, formatMinor } from '../../../shared/money.ts';
import { normalizeVendorName } from '../../../shared/vendor-name.ts';
import { findMrReferences } from '../domain/normalize.ts';
import {
  addInvoiceEvent,
  candidateWorkOrders,
  changeInvoiceStatus,
  loadInvoice,
  toNumber,
  vendorById,
  workOrderById,
  workOrderByReference,
  type InvoiceRow,
} from '../state/invoices.ts';
import { recordMatch } from '../state/match.ts';
import { runCheckRound, type CheckOutput } from './check.ts';
import type { PrepareOutput } from './prepare.ts';

const NEEDS_CANDIDATES: ReviewReason[] = ['no_reference', 'multiple_references', 'reference_not_found'];

function money(invoice: InvoiceRow): string {
  const total = toNumber(invoice.total_minor);
  if (total === null) return 'no total';
  const currency = invoice.currency ?? '';
  return `${currency} ${formatMinor(total, exponentOf(currency))}`.trim();
}

function summary(invoice: InvoiceRow, reasons: readonly string[]): string {
  return `${invoice.vendor_name_raw ?? 'Unknown vendor'} invoice ${invoice.invoice_number ?? '(no number)'}, ${money(invoice)}` +
    `${invoice.mr_reference ? `, ${invoice.mr_reference}` : ''}: ${reasons.join(', ')}.`;
}

/** Puts the invoice in the review queue and asks for a person (one open task per run). */
async function askHuman(
  ctx: StepContext,
  invoiceId: string,
  decision: Extract<GateDecision, { kind: 'review' }>,
  note?: string,
): Promise<StepOutcome> {
  const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);
  if (invoice.status === 'received' || invoice.status === 'needs_review') {
    await changeInvoiceStatus(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      invoiceId,
      from: invoice.status,
      to: 'needs_review',
      set: { review_reasons: decision.reasons },
    });
  }
  const config = await loadS2Config(ctx.db, ctx.tenant.tenantId);
  const vendor = invoice.vendor_id ? await vendorById(ctx.db, ctx.tenant.tenantId, invoice.vendor_id) : null;
  const candidates = decision.reasons.some((reason) => NEEDS_CANDIDATES.includes(reason))
    ? await candidateWorkOrders(ctx.db, {
        tenantId: ctx.tenant.tenantId,
        vendorNames: vendor?.names ?? (invoice.vendor_name_raw ? [normalizeVendorName(invoice.vendor_name_raw)] : []),
        windowDays: config.candidateWindowDays,
      })
    : [];
  await addInvoiceEvent(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    invoiceId,
    eventType: 'review_opened',
    actorType: 'system',
    reason: decision.reasons.join(', '),
    payload: { reasons: decision.reasons, platform_reason: decision.platformReason, candidates: candidates.map((c) => c.reference_code), ...(note ? { note } : {}) },
  });
  return {
    kind: 'wait_human',
    reason: decision.platformReason,
    summary: `${note ? `${note} ` : ''}${summary(invoice, decision.reasons)}`,
    proposed: {
      invoice_id: invoiceId,
      reasons: decision.reasons,
      candidates: candidates.map((c) => ({
        work_order_id: c.work_order_id,
        reference_code: c.reference_code,
        property: c.property_label,
        unit: c.unit_reference,
        assignee: c.assignee_ref,
        completed_at: c.work_order_completed_at,
        vendor_matches: c.vendor_matches,
      })),
    },
    output: { waiting: true },
  };
}

async function markDuplicate(ctx: StepContext, invoice: InvoiceRow, of: string, actor: { type: 'system' | 'human'; id: string | null; why: string }): Promise<void> {
  const moved = await changeInvoiceStatus(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    invoiceId: invoice.id,
    from: invoice.status,
    to: 'duplicate',
    set: { duplicate_of: of, review_reasons: [] },
  });
  if (!moved) throw new BusinessRuleError(`invoice ${invoice.id} changed while it was being marked as a duplicate`);
  await addInvoiceEvent(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    invoiceId: invoice.id,
    eventType: 'duplicate_detected',
    actorType: actor.type,
    actorId: actor.id,
    reason: actor.why,
    payload: { duplicate_of: of },
  });
}

/** Pairs the invoice with the work order; a lost race goes back to a person, never to an error. */
async function match(
  ctx: StepContext,
  invoiceId: string,
  workOrderId: string,
  by: { matchedBy: 'system' | 'human'; decidedBy?: string | null; overridden?: string[] },
): Promise<StepOutcome> {
  const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);
  const workOrder = await workOrderById(ctx.db, ctx.tenant.tenantId, workOrderId);
  if (!workOrder) throw new BusinessRuleError(`work order ${workOrderId} does not exist for this tenant`);
  const result = await recordMatch(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    invoiceId,
    from: invoice.status,
    workOrder,
    matchedBy: by.matchedBy,
    decidedBy: by.decidedBy ?? null,
    overriddenChecks: by.overridden ?? [],
  });
  if (result.ok) return { kind: 'continue', output: { final: 'matched', work_order_id: workOrderId, by: by.matchedBy } };
  if (result.reason === 'status_changed') {
    throw new BusinessRuleError(`invoice ${invoiceId} changed status while it was being matched`);
  }
  const reasons: ReviewReason[] = result.reason === 'already_invoiced' ? ['already_invoiced'] : ['possible_duplicate'];
  const note =
    result.reason === 'already_invoiced'
      ? `Work order ${workOrder.reference_code} already has an invoice.`
      : 'Another invoice with this vendor and number is already payable.';
  return askHuman(ctx, invoiceId, { kind: 'review', reasons, platformReason: 'possible_duplicate' }, note);
}

function parsePayload(raw: unknown): S2DecisionPayload {
  const parsed = S2DecisionPayloadSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new BusinessRuleError(`decision payload is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

/** The checks that failed in the latest round: what an approval overrides. */
async function failedInLatestRound(ctx: StepContext, invoiceId: string): Promise<string[]> {
  const rows = await ctx.db.query<{ check_key: string }>(
    `SELECT check_key FROM s2_invoice_checks
      WHERE tenant_id = $1 AND invoice_id = $2 AND result = 'fail'
        AND round = (SELECT MAX(round) FROM s2_invoice_checks WHERE invoice_id = $2)
      ORDER BY check_key`,
    [ctx.tenant.tenantId, invoiceId],
  );
  return rows.map((row) => row.check_key);
}

/**
 * Applies the gate's decision, and later the person's. Waits while a task is
 * open; on resume reads the answer to its own task (findTaskForRun is scoped
 * to this step) and acts on it. A correction runs the checks again; when they
 * still fail, a new task opens. Matching happens here, so every path to
 * `matched` goes through the same guarded write.
 */
export const resolveDecisionStep: Step = {
  name: 'resolve_decision',
  async run(ctx) {
    const { invoiceId } = ctx.outputs.prepare as PrepareOutput;
    const check = ctx.outputs.check as CheckOutput;
    const task = await findTaskForRun(ctx.db, ctx.tenant.tenantId, ctx.runId, ctx.stepName);

    if (!task) {
      const decision = check.decision;
      if (decision.kind === 'match') {
        const reference = check.fields?.mrReferences[0];
        const workOrder = reference ? await workOrderByReference(ctx.db, ctx.tenant.tenantId, reference) : null;
        if (!workOrder) throw new BusinessRuleError('the checks passed but the work order is gone');
        return match(ctx, invoiceId, workOrder.work_order_id, { matchedBy: 'system' });
      }
      if (decision.kind === 'duplicate') {
        const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);
        await markDuplicate(ctx, invoice, decision.of, { type: 'system', id: null, why: decision.why });
        return { kind: 'done', output: { final: 'duplicate', of: decision.of } };
      }
      return askHuman(ctx, invoiceId, decision);
    }

    if (task.decision === null) {
      // Still open, or closed by expiry and handed back: wait for a person either way.
      const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);
      return {
        kind: 'wait_human',
        reason: task.reason as HitlReason,
        summary: task.decided_at === null ? task.summary : `Reopened after it expired. ${summary(invoice, invoice.review_reasons)}`,
        proposed: task.proposed,
        output: { waiting: true },
      };
    }

    const payload = parsePayload(task.decision_payload);
    const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);

    if (task.decision === 'reject') {
      if (!payload.reason_code) throw new BusinessRuleError('a rejection needs a reason code');
      if (payload.reason_code === 'duplicate') {
        const original = payload.duplicate_of ? await ctx.db.query<{ id: string }>(
          'SELECT id FROM s2_invoices WHERE tenant_id = $1 AND id = $2 AND id <> $3',
          [ctx.tenant.tenantId, payload.duplicate_of, invoiceId],
        ) : [];
        if (!original[0]) throw new BusinessRuleError('the original invoice named as duplicate_of does not exist for this tenant');
        await markDuplicate(ctx, invoice, original[0].id, { type: 'human', id: task.decided_by, why: 'hitl:reject_duplicate' });
      } else {
        const moved = await changeInvoiceStatus(ctx.db, {
          tenantId: ctx.tenant.tenantId,
          invoiceId,
          from: invoice.status,
          to: 'rejected',
          set: { rejected_reason_code: payload.reason_code, rejected_note: payload.note ?? null },
        });
        if (!moved) throw new BusinessRuleError(`invoice ${invoiceId} cannot be rejected from ${invoice.status}`);
        await addInvoiceEvent(ctx.db, {
          tenantId: ctx.tenant.tenantId,
          invoiceId,
          eventType: 'rejected',
          actorType: 'human',
          actorId: task.decided_by,
          reason: payload.reason_code,
          payload: { note: payload.note ?? null },
        });
      }
      return { kind: 'reject', reason: 'hitl_rejected', output: { final: payload.reason_code === 'duplicate' ? 'duplicate' : 'rejected' } };
    }

    await addInvoiceEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      invoiceId,
      eventType: 'decided',
      actorType: 'human',
      actorId: task.decided_by,
      reason: `hitl:${task.decision}`,
      payload,
    });

    if (task.decision === 'approve') {
      // Second line behind the page's own check: nothing is payable without the fields a payment needs.
      const missing = [
        invoice.vendor_id ? null : 'vendor',
        invoice.invoice_number_normalized ? null : 'invoice number',
        invoice.invoice_date ? null : 'invoice date',
        invoice.total_minor ? null : 'total',
        invoice.currency ? null : 'currency',
      ].filter(Boolean);
      if (missing.length > 0) {
        throw new BusinessRuleError(`cannot approve without ${missing.join(', ')}: correct the invoice first, or reject it`);
      }
      let workOrderId = payload.work_order_id ?? null;
      if (!workOrderId && payload.mr_reference) {
        const reference = findMrReferences(payload.mr_reference)[0] ?? payload.mr_reference.trim().toUpperCase();
        workOrderId = (await workOrderByReference(ctx.db, ctx.tenant.tenantId, reference))?.work_order_id ?? null;
      }
      if (!workOrderId) throw new BusinessRuleError('the chosen work order does not exist for this tenant');
      return match(ctx, invoiceId, workOrderId, {
        matchedBy: 'human',
        decidedBy: task.decided_by,
        overridden: await failedInLatestRound(ctx, invoiceId),
      });
    }

    // edit: apply the correction, then run every check again on the corrected invoice.
    if (payload.vendor_id && !(await vendorById(ctx.db, ctx.tenant.tenantId, payload.vendor_id))) {
      throw new BusinessRuleError(`vendor ${payload.vendor_id} does not exist for this tenant`);
    }
    const config = await loadS2Config(ctx.db, ctx.tenant.tenantId);
    const fields = applyHumanEdit(check.fields, payload, config);
    const round = await runCheckRound(ctx, {
      invoiceId,
      // A person who typed the fields has read the document, whatever the machine could read.
      textStatus: 'ok',
      extractionValid: true,
      fields,
      config,
      vendorChosenId: payload.vendor_id ?? invoice.vendor_id,
    });
    if (round.decision.kind === 'match') {
      const reference = fields.mrReferences[0];
      const workOrder = reference ? await workOrderByReference(ctx.db, ctx.tenant.tenantId, reference) : null;
      if (!workOrder) throw new BusinessRuleError('the corrected invoice passed but its work order is gone');
      return match(ctx, invoiceId, workOrder.work_order_id, { matchedBy: 'human', decidedBy: task.decided_by });
    }
    if (round.decision.kind === 'duplicate') {
      const current = await loadInvoice(ctx.db, ctx.tenant.tenantId, invoiceId);
      await markDuplicate(ctx, current, round.decision.of, { type: 'human', id: task.decided_by, why: `hitl:edit:${round.decision.why}` });
      return { kind: 'done', output: { final: 'duplicate', of: round.decision.of } };
    }
    return askHuman(ctx, invoiceId, round.decision, `Still not matched after the correction (round ${round.round}).`);
  },
};
