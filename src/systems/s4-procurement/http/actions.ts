/**
 * Actions on requests for quotes, purchase orders and vendor messages (design
 * §2, §3, §9, §10), used by the pages and the JSON API alike (ADR-0008). Each
 * returns success or the status, code and message to report. The state
 * functions they call check the rules again inside their transaction.
 */
import type { AuthContext } from '../../../platform/http/auth.ts';
import type { ServerDeps } from '../../../platform/http/server.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { exponentOf, parseAmount } from '../../../shared/money.ts';
import { loadS4Config, type S4Config } from '../domain/config.ts';
import { decisionShapeProblem, MessageDecisionSchema } from '../domain/decision.ts';
import {
  answerPo,
  approvePo,
  cancelPo,
  cancelRfq,
  markMismatchHandled,
  notifyClosed,
  selectQuote,
  type Actor,
} from '../state/orders.ts';
import { ownAddresses } from '../state/own-addresses.ts';
import { createRfqDraft, extendDeadline, refuse, sendRfq, type Refusal } from '../state/rfqs.ts';

export type ActionResult<T extends object = object> = ({ ok: true } & T) | Refusal;

/** Phase 1: admin and coordinator act; property_manager reads (PRD §4). */
export const canAct = (auth: AuthContext): boolean => auth.role === 'admin' || auth.role === 'coordinator';

const READ_ONLY = refuse(403, 'forbidden', 'property_manager can read procurement pages but not act on them');

const actorOf = (auth: AuthContext): Actor => ({ tokenId: auth.tokenId, actorId: auth.actorId, role: auth.role });

export async function s4ConfigOrNull(deps: ServerDeps): Promise<S4Config | null> {
  try {
    return await loadS4Config(deps.db, deps.config.tenantId);
  } catch {
    return null;
  }
}

export async function tenantTimeZone(deps: ServerDeps): Promise<string> {
  const rows = await deps.db.query<{ timezone: string }>('SELECT timezone FROM tenants WHERE id = $1', [deps.config.tenantId]);
  return rows[0]?.timezone ?? 'UTC';
}

async function config(deps: ServerDeps): Promise<S4Config | Refusal> {
  return (await s4ConfigOrNull(deps)) ?? refuse(409, 's4_not_enabled', 'S4 is not enabled for this tenant, or its configuration is invalid (alert s4_config_invalid)');
}

const isRefusal = (value: unknown): value is Refusal => typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === false;

/** An amount typed on a form, `1250.00` or `1,250.00`, in the tenant currency. */
export function parseFormAmount(value: string | undefined, currency: string): number | null {
  if (!value) return null;
  const parsed = parseAmount(value, { decimal: '.', group: ',' }, exponentOf(currency));
  return parsed.ok && parsed.minor > 0 ? parsed.minor : null;
}

export async function createDraft(
  deps: ServerDeps,
  auth: AuthContext,
  input: { workOrderId?: string | undefined; scope?: string | undefined; vendors: { vendorId: string; email: string }[] },
): Promise<ActionResult<{ rfqId: string; code: string }>> {
  if (!canAct(auth)) return READ_ONLY;
  const cfg = await config(deps);
  if (isRefusal(cfg)) return cfg;
  if (!input.workOrderId) return refuse(400, 'invalid_body', 'choose a work order');
  return createRfqDraft(deps.db, {
    tenantId: deps.config.tenantId,
    workOrderId: input.workOrderId,
    scope: input.scope ?? '',
    vendors: input.vendors,
    actor: auth.actorId,
    ownAddresses: await ownAddresses(deps.db, deps.config.mail.selfAddresses),
  });
}

export async function sendDraft(deps: ServerDeps, auth: AuthContext, rfqId: string, hours: number | undefined): Promise<ActionResult<{ alreadyOpen: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  const cfg = await config(deps);
  if (isRefusal(cfg)) return cfg;
  const result = await sendRfq(deps.db, { tenantId: deps.config.tenantId, rfqId, deadlineHours: hours ?? cfg.defaultDeadlineHours, actor: auth.actorId, config: cfg });
  return result.ok ? { ok: true, alreadyOpen: result.alreadyOpen } : result;
}

export async function extend(deps: ServerDeps, auth: AuthContext, rfqId: string, hours: number | undefined): Promise<ActionResult<{ deadlineAt: Date }>> {
  if (!canAct(auth)) return READ_ONLY;
  const cfg = await config(deps);
  if (isRefusal(cfg)) return cfg;
  if (hours === undefined) return refuse(400, 'invalid_deadline', 'write the new deadline in hours from now');
  return extendDeadline(deps.db, { tenantId: deps.config.tenantId, rfqId, hours, actor: auth.actorId, config: cfg });
}

export type SelectForm = { quoteId?: string | undefined; amountMinor?: number | null | undefined; amount?: string | undefined; taxBasis?: string | undefined; startDate?: string | undefined; reason?: string | undefined; listVersion?: string | undefined };

export async function select(deps: ServerDeps, auth: AuthContext, rfqId: string, input: SelectForm): Promise<ActionResult<{ poId: string; code: string }>> {
  if (!canAct(auth)) return READ_ONLY;
  const cfg = await config(deps);
  if (isRefusal(cfg)) return cfg;
  if (!input.quoteId || !input.listVersion) return refuse(400, 'invalid_body', 'choose a quote from the current page');
  const amountMinor = input.amountMinor ?? parseFormAmount(input.amount, cfg.currency);
  if (!amountMinor) return refuse(400, 'invalid_amount', `write the final amount including tax, for example 1250.00 (${cfg.currency})`);
  if (input.taxBasis !== 'included' && input.taxBasis !== 'not_applicable') return refuse(400, 'invalid_tax_basis', 'say whether tax is included or the vendor charges none');
  return selectQuote(deps.db, {
    tenantId: deps.config.tenantId,
    rfqId,
    quoteId: input.quoteId,
    amountMinor,
    taxBasis: input.taxBasis,
    startDate: input.startDate ?? null,
    reason: input.reason ?? null,
    listVersion: input.listVersion,
    actor: actorOf(auth),
    config: cfg,
    timeZone: await tenantTimeZone(deps),
  });
}

export async function approve(deps: ServerDeps, auth: AuthContext, poId: string): Promise<ActionResult<{ alreadyApproved: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  const result = await approvePo(deps.db, { tenantId: deps.config.tenantId, poId, actor: actorOf(auth) });
  return result.ok ? { ok: true, alreadyApproved: result.alreadyApproved } : result;
}

export async function answer(deps: ServerDeps, auth: AuthContext, poId: string, input: { answer?: string | undefined; note?: string | undefined }): Promise<ActionResult<{ already: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  if (input.answer !== 'accepted' && input.answer !== 'refused') return refuse(400, 'invalid_body', 'choose accepted or refused');
  return answerPo(deps.db, { tenantId: deps.config.tenantId, poId, answer: input.answer, note: input.note ?? '', actor: actorOf(auth) });
}

export async function cancelOrder(deps: ServerDeps, auth: AuthContext, poId: string, reason: string | undefined): Promise<ActionResult<{ already: boolean; cancelEmail: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  return cancelPo(deps.db, { tenantId: deps.config.tenantId, poId, reason: reason ?? '', actor: actorOf(auth) });
}

export async function cancelRequest(deps: ServerDeps, auth: AuthContext, rfqId: string, reason: string | undefined): Promise<ActionResult<{ already: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  return cancelRfq(deps.db, { tenantId: deps.config.tenantId, rfqId, reason: reason ?? '', actor: actorOf(auth) });
}

export async function closeNotice(deps: ServerDeps, auth: AuthContext, rfqId: string): Promise<ActionResult<{ created: boolean }>> {
  if (!canAct(auth)) return READ_ONLY;
  const result = await notifyClosed(deps.db, { tenantId: deps.config.tenantId, rfqId, actor: actorOf(auth) });
  return result.ok ? { ok: true, created: result.created } : result;
}

export async function mismatchHandled(deps: ServerDeps, auth: AuthContext, poId: string, note: string | undefined): Promise<ActionResult> {
  if (!canAct(auth)) return READ_ONLY;
  return markMismatchHandled(deps.db, { tenantId: deps.config.tenantId, poId, note: note ?? '', actor: actorOf(auth) });
}

/** The open S4 task of a vendor message, or null. */
export async function openTaskOfMessage(deps: ServerDeps, messageId: string): Promise<{ id: string; reason: string; summary: string; expires_at: Date } | null> {
  const rows = await deps.db.query<{ id: string; reason: string; summary: string; expires_at: Date }>(
    `SELECT h.id, h.reason, h.summary, h.expires_at FROM hitl_tasks h
       JOIN s4_messages m ON m.run_id = h.run_id AND m.tenant_id = h.tenant_id
      WHERE h.tenant_id = $1 AND m.id = $2 AND h.step_name = 'resolve_decision' AND h.decision IS NULL AND h.decided_at IS NULL`,
    [deps.config.tenantId, messageId],
  );
  return rows[0] ?? null;
}

/**
 * A person's decision on a vendor message (design §9). The shape is checked
 * here, and the step checks it again with the guards of §9 when it resumes.
 */
export async function decideMessage(deps: ServerDeps, auth: AuthContext, messageId: string, input: unknown): Promise<ActionResult<{ resumed: boolean }>> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return READ_ONLY;
  const parsed = MessageDecisionSchema.safeParse(input);
  if (!parsed.success) return refuse(400, 'invalid_body', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  const shape = decisionShapeProblem(parsed.data);
  if (shape) return refuse(400, 'invalid_body', shape);
  const found = await deps.db.query<{ id: string }>('SELECT id FROM s4_messages WHERE tenant_id = $1 AND id = $2', [tenantId, messageId]);
  if (!found[0]) return refuse(404, 'not_found', 'vendor message not found');
  const task = await openTaskOfMessage(deps, messageId);
  if (!task) return refuse(409, 'no_open_task', 'this message is not waiting for a decision');
  if (parsed.data.payload.rfq_vendor_id) {
    const invitation = await deps.db.query('SELECT 1 FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2', [tenantId, parsed.data.payload.rfq_vendor_id]);
    if (invitation.length === 0) return refuse(400, 'invalid_body', 'choose one of the invitations listed');
  }
  try {
    const result = await decideTask(deps.db, { tenantId, taskId: task.id, decision: parsed.data.decision, payload: parsed.data.payload, decidedBy: auth.actorId });
    return { ok: true, resumed: result.resumed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/expired/.test(message)) return refuse(409, 'expired', message);
    if (/already decided/.test(message)) return refuse(409, 'already_decided', message);
    throw error;
  }
}

/** The open "PO held" task of a purchase order (design §10.4), or null. */
export async function heldTaskOfPo(deps: ServerDeps, poId: string): Promise<{ id: string; summary: string; expires_at: Date } | null> {
  const rows = await deps.db.query<{ id: string; summary: string; expires_at: Date }>(
    `SELECT h.id, h.summary, h.expires_at FROM events e JOIN hitl_tasks h ON h.run_id = (SELECT r.id FROM workflow_runs r WHERE r.event_id = e.id)
      WHERE e.tenant_id = $1 AND e.source = 'manual' AND e.external_id = $2 AND h.step_name = 'recheck' AND h.decision IS NULL AND h.decided_at IS NULL`,
    [deps.config.tenantId, `${poId}#send`],
  );
  return rows[0] ?? null;
}

/** "Check S1 again" on a held PO: the approve answer of its task (design §10.4). Cancelling is `cancelOrder`. */
export async function recheckHeld(deps: ServerDeps, auth: AuthContext, poId: string): Promise<ActionResult> {
  if (!canAct(auth)) return READ_ONLY;
  const task = await heldTaskOfPo(deps, poId);
  if (!task) return refuse(409, 'not_held', 'this purchase order is not held');
  await decideTask(deps.db, { tenantId: deps.config.tenantId, taskId: task.id, decision: 'approve', payload: {}, decidedBy: auth.actorId });
  return { ok: true };
}
