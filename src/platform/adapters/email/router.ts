/**
 * L1 for email, shared by every system (ADR-0011). One mailbox can serve
 * several systems: each message is filtered once, then handed to the system
 * that owns each of its recipient addresses (`tenant_systems.config.
 * inbound_addresses`). The platform never imports a system: the caller passes
 * the handlers in (src/systems/registry.ts).
 */
import type { Config } from '../../config.ts';
import { recordBounce, type BounceOutcome, type BounceTarget } from '../../notifications/bounces.ts';
import type { Db } from '../../state/db.ts';
import { resolveInboundAddress, type InboundRoute } from '../../tenancy/tenant-context.ts';
import { classifyInbound, type SkipReason } from './filter.ts';
import type { InboundEmail } from './normalize.ts';

export type EmailIngestDeps = { db: Db; config: Config };

/** What a system's handler reports back; `kind` is what the poller logs. */
export type HandlerResult = { kind: string };

/**
 * A system's own part of intake: deduplicate, store, and record the event and
 * its run. It must be safe to call again with the same message, because a
 * message that is not fully settled is offered again on the next poll.
 */
export type EmailHandler<TResult extends HandlerResult = HandlerResult> = (
  deps: EmailIngestDeps,
  email: InboundEmail,
  route: InboundRoute,
) => Promise<TResult>;

export type RoutedResult<TResult extends HandlerResult> = { systemKey: string; tenantId: string; result: TResult };

export type RouteOutcome<TResult extends HandlerResult = HandlerResult> =
  /** `bounce` is there when the reason is `bounce`: which of our emails it was about, if any (ADR-0019). */
  | { kind: 'skipped'; reason: SkipReason; bounce?: BounceOutcome }
  | { kind: 'unknown_recipient'; address: string }
  | {
      kind: 'routed';
      results: RoutedResult<TResult>[];
      /** Systems that own a recipient address but have no handler in this process. */
      unhandled: string[];
    };

/**
 * The (tenant, system) pairs that own the message's recipient addresses, each
 * once, in the order the addresses appear.
 */
export async function findRoutes(db: Db, email: InboundEmail): Promise<InboundRoute[]> {
  const routes: InboundRoute[] = [];
  const seen = new Set<string>();
  for (const recipient of email.to) {
    const route = await resolveInboundAddress(db, recipient.address);
    if (!route) continue;
    const key = `${route.tenant.tenantId}\u0000${route.systemKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push(route);
  }
  return routes;
}

/**
 * Filters one message, then gives it to every system that owns one of its
 * recipient addresses. A handler that throws stops the routing of this message;
 * the poller leaves it unread and the next poll offers it again, where the
 * systems that had already taken it see a duplicate.
 *
 * A bounce is matched to the email it is about and goes no further.
 */
export async function routeEmail<TResult extends HandlerResult>(
  deps: EmailIngestDeps,
  email: InboundEmail,
  handlers: Readonly<Record<string, EmailHandler<TResult>>>,
  bounceTargets: readonly BounceTarget[] = [],
): Promise<RouteOutcome<TResult>> {
  const decision = classifyInbound(email, {
    addresses: deps.config.mail.selfAddresses,
    allowedSenders: deps.config.mail.senderAllowlist,
  });
  if (!decision.accept) {
    return decision.reason === 'bounce'
      ? { kind: 'skipped', reason: 'bounce', bounce: await recordBounce(deps.db, bounceTargets, email.deliveryReport) }
      : { kind: 'skipped', reason: decision.reason };
  }

  const routes = await findRoutes(deps.db, email);
  const handled = routes.filter((route) => Object.hasOwn(handlers, route.systemKey));
  const unhandled = routes.filter((route) => !Object.hasOwn(handlers, route.systemKey)).map((route) => route.systemKey);
  if (handled.length === 0) {
    return { kind: 'unknown_recipient', address: email.to[0]?.address ?? '(none)' };
  }

  const results: RoutedResult<TResult>[] = [];
  for (const route of handled) {
    const result = await handlers[route.systemKey]!(deps, email, route);
    results.push({ systemKey: route.systemKey, tenantId: route.tenant.tenantId, result });
  }
  return { kind: 'routed', results, unhandled };
}

export type BatchOutcome<TResult extends HandlerResult = HandlerResult> =
  | { email: InboundEmail; ok: true; outcome: RouteOutcome<TResult> }
  | { email: InboundEmail; ok: false; error: unknown };

/**
 * Routes each message on its own. One message that cannot be ingested must not
 * stop the ones behind it: intake for the whole mailbox would otherwise hang on
 * a single bad email, retried forever at the head of the queue.
 */
export async function routeBatch<TResult extends HandlerResult>(
  deps: EmailIngestDeps,
  emails: readonly InboundEmail[],
  handlers: Readonly<Record<string, EmailHandler<TResult>>>,
  bounceTargets: readonly BounceTarget[] = [],
): Promise<BatchOutcome<TResult>[]> {
  const outcomes: BatchOutcome<TResult>[] = [];
  for (const email of emails) {
    try {
      outcomes.push({ email, ok: true, outcome: await routeEmail(deps, email, handlers, bounceTargets) });
    } catch (error) {
      outcomes.push({ email, ok: false, error });
    }
  }
  return outcomes;
}

/**
 * Whether the poller may mark the message read: only when every system that
 * owns one of its addresses has settled it. An unknown address, or a system
 * without a handler here, may be fixed by configuration later, so that message
 * stays unread and is offered again (ADR-0003).
 */
export function isSettled(outcome: RouteOutcome): boolean {
  if (outcome.kind === 'unknown_recipient') return false;
  if (outcome.kind === 'routed') return outcome.unhandled.length === 0;
  return true;
}
