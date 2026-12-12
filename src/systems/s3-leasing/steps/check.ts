import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { evaluateInquiry, type CheckResult, type GateDecision } from '../domain/checks.ts';
import { loadS3Config, type S3Config } from '../domain/config.ts';
import type { IgnoredValue, LeasingInquiryExtraction } from '../domain/extraction-schema.ts';
import type { ListingMatch } from '../domain/listing-match.ts';
import { resolveReplyTarget, type ReplyTarget } from '../domain/reply-target.ts';
import { chooseLeadTemplate, type ListingSnapshot } from '../domain/templates.ts';
import { sourceText } from '../domain/text.ts';
import { addLeadEvent } from '../state/events.ts';
import {
  identityHint,
  inquiryForRun,
  listingFacts,
  listingSnapshot,
  nextCheckRound,
  ownAddresses,
  recordChecks,
  samePersonHints,
  type InquiryRow,
} from '../state/inquiries.ts';
import type { ExtractOutput } from './extract.ts';

export type CheckOutput = {
  round: number;
  decision: GateDecision;
  match: ListingMatch['match'] | null;
  listingId: string | null;
  fresh: boolean;
  lastImportAt: string | null;
  template: 'lead_ack_listing' | 'lead_ack_not_listed' | 'lead_ack_general' | null;
  replyTarget: string | null;
  replyTargetSource: 'from' | 'reply_to' | 'human' | null;
};

/** Corrections a person made in the review queue (design §10, `edit`). */
export type HumanCorrections = { listingId?: string | null; replyAddress?: string | null; contactName?: string | null };

/**
 * One evaluation round: gather the facts, run checks 1–8, store what they
 * found on the inquiry and in s3_inquiry_checks. Used by `check` (round 1)
 * and by a person's correction (round 2 and later).
 */
export async function runCheckRound(
  ctx: Pick<StepContext, 'db' | 'tenant' | 'config'>,
  input: {
    inquiry: InquiryRow;
    config: S3Config;
    extraction: LeasingInquiryExtraction | null;
    extractionErrors: string[];
    ignored: IgnoredValue[];
    corrections?: HumanCorrections;
    now?: Date;
  },
): Promise<CheckOutput & { results: CheckResult[] }> {
  const { inquiry, config } = input;
  const tenantId = ctx.tenant.tenantId;
  const own = await ownAddresses(ctx.db, ctx.config.mail.selfAddresses);
  const facts = await listingFacts(ctx.db, tenantId);
  const now = input.now ?? new Date();

  let replyTarget: ReplyTarget = resolveReplyTarget({
    channel: inquiry.channel,
    from: inquiry.from_address,
    replyTo: inquiry.reply_to_addresses,
    portalAddresses: config.portalSenders.map((p) => p.address),
    ownAddresses: own,
  });
  let replySource: CheckOutput['replyTargetSource'] = replyTarget.source;
  if (input.corrections?.replyAddress) {
    replyTarget = { target: input.corrections.replyAddress, source: null, reason: 'from' };
    replySource = 'human';
  }
  const identity = await identityHint(ctx.db, tenantId, inquiry, replyTarget.target);
  const evaluation = evaluateInquiry({
    source: sourceText(inquiry.subject, inquiry.body_text),
    extraction: input.extraction,
    extractionErrors: input.extractionErrors,
    ignored: input.ignored,
    config,
    replyTarget,
    listings: facts.listings,
    properties: facts.properties,
    lastImportAt: facts.lastImportAt,
    now,
    identity,
  });
  const results = evaluation.results.map((r) =>
    r.key === 'reply_target' && replySource === 'human' ? { ...r, result: 'pass' as const, outcome: 'human' } : r,
  );

  let match = evaluation.match?.match ?? null;
  let listingId = evaluation.match?.listingId ?? null;
  let matchSource: 'scan' | 'human' = 'scan';
  if (input.corrections?.listingId) {
    match = 'matched';
    listingId = input.corrections.listingId;
    matchSource = 'human';
    const index = results.findIndex((r) => r.key === 'listing_match');
    if (index >= 0) results[index] = { key: 'listing_match', result: 'pass', outcome: 'matched', detail: { source: 'human', listing_id: listingId } };
  }
  const snapshot: ListingSnapshot | null = match === 'matched' && listingId ? await listingSnapshot(ctx.db, tenantId, listingId, facts.lastImportAt ?? now) : null;
  const hints = input.extraction
    ? await samePersonHints(ctx.db, tenantId, {
        name: input.corrections?.contactName ?? input.extraction.contact_name_as_written,
        phone: input.extraction.contact_phone_as_written,
        excludeLeadId: identity.leadId,
      })
    : [];

  const round = await nextCheckRound(ctx.db, inquiry.id);
  const decision = evaluation.decision;
  const reasons = decision.kind === 'lead' ? [] : decision.reasons;
  await ctx.db.tx(async (tx) => {
    await tx.query(
      `UPDATE s3_inquiries
          SET kind = $3, kind_source = CASE WHEN $3::text IS NULL THEN NULL ELSE 'model' END,
              listing_match = $4, listing_match_source = CASE WHEN $4::text IS NULL THEN NULL ELSE $5 END,
              listing_id = $6, listing_snapshot = $7,
              reply_target = $8, reply_target_source = $9,
              contact_name_as_written = $10, contact_phone_as_written = $11, contact_email_as_written = $12,
              move_in_as_written = $13, viewing_preference_as_written = $14,
              same_person_hints = $15, review_reasons = $16, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [
        tenantId,
        inquiry.id,
        input.extraction?.inquiry_kind ?? null,
        match,
        matchSource,
        listingId,
        snapshot ? JSON.stringify(snapshot) : null,
        replyTarget.target,
        replyTarget.target ? replySource : null,
        input.corrections?.contactName ?? input.extraction?.contact_name_as_written ?? null,
        input.extraction?.contact_phone_as_written ?? null,
        input.extraction?.contact_email_as_written ?? null,
        input.extraction?.move_in_as_written ?? null,
        input.extraction?.viewing_preference_as_written ?? null,
        JSON.stringify(hints),
        reasons,
      ],
    );
    await recordChecks(tx, { tenantId, inquiryId: inquiry.id, round, results });
    await addLeadEvent(tx, {
      tenantId,
      inquiryId: inquiry.id,
      eventType: 'checked',
      actorType: input.corrections ? 'human' : 'system',
      reason: decision.kind,
      payload: { round, ...(reasons.length > 0 ? { reasons } : {}), match, reply: replyTarget.reason },
    });
  });

  return {
    round,
    results,
    decision,
    match,
    listingId,
    fresh: evaluation.fresh,
    lastImportAt: facts.lastImportAt?.toISOString() ?? null,
    template: match ? chooseLeadTemplate(match, evaluation.fresh) : null,
    replyTarget: replyTarget.target,
    replyTargetSource: replyTarget.target ? replySource : null,
  };
}

/**
 * Checks 1–8 and the gate, round 1 (design §5, §8). Writes no status:
 * `send_redirect` and `resolve_decision` act on the decision, so a resumed run
 * sees the same decision instead of deciding again.
 */
export const checkStep: Step = {
  name: 'check',
  async run(ctx) {
    const inquiry = await inquiryForRun(ctx.db, ctx.tenant.tenantId, ctx.runId);
    const extract = ctx.outputs.extract as ExtractOutput;
    const config = await loadS3Config(ctx.db, ctx.tenant.tenantId);
    const { results: _results, ...output } = await runCheckRound(ctx, {
      inquiry,
      config,
      extraction: extract.extraction,
      extractionErrors: extract.skipped ? [] : extract.errors,
      ignored: extract.ignored,
    });
    return { kind: 'continue', output: output satisfies CheckOutput };
  },
};
