# Decision Summary

Five decisions shaped the current implementation. Each has a full record in [`adr/`](adr/), written in Indonesian. This page is the English door into them: what was decided, why, and what it cost.

---

## ADR-0001 — The first system is Maintenance Request-to-Resolution

**Decision.** Build repair-request intake before anything else, scoped to: intake, extraction, property matching, urgency rules, duplicate detection, work-order creation, acknowledgements, exception queue.

**Why.** It is the entry point into a property operator's daily work, it carries no money risk, and it forces every core competency — webhooks, state machines, idempotency, human approvals, observability — without the possibility of double-paying a vendor. It also produces the work-order records that a later invoice-reconciliation system will need as a comparison base.

**Rejected.** Invoice/AP capture first: sharper ROI, but it requires write access to client accounting systems, which is the hardest access to obtain without a production track record. Building the platform first: no evidence, and components designed without a user.

**Cost.** Depends on the client having an email/WhatsApp intake path and a usable property master. Without the master, the system stalls.

---

## ADR-0002 — Tenant isolation from day one, single-tenant runtime

**Decision.** Every operational table carries `tenant_id`; every query filters on it; credentials are per tenant; tenant-isolation tests are part of the definition of done. But the runtime stays simple: one deployment, one database, one process.

**Why.** Schema decisions are cheap now and expensive later. Runtime multi-tenancy is complexity you pay for before you have a second customer.

**Rejected.** Single-tenant schema (a rewrite plus a security re-audit when client two arrives). Full multi-tenant runtime with per-tenant databases and an admin panel (unnecessary cost before real demand).

**Cost.** A small overhead on every query and every test. A decision about infrastructure-level isolation is deferred to ADR-0006 or later, when a second client appears.

---

## ADR-0003 — Phase 1a is email only, via IMAP polling

**Decision.** Email in, email out. WhatsApp moves to phase 1b — not built, not claimed. Inbound transport is IMAP polling of one dedicated mailbox every 30 seconds. Outbound is SMTP with a `Message-ID` we generate and store.

**Why.** There is no client yet: no verified WhatsApp business number, no approved message templates, no control over the client's DNS. Email needs one mailbox. The data model stays channel-agnostic — `events.source`, `s1_requests.channel`, and the `MailSource` interface are abstractions, so adding WhatsApp means adding an adapter, not rewriting the pipeline.

**Rejected.** Provider webhooks (Mailgun/Postmark/SendGrid) — they require DNS control the client does not grant yet. Gmail API + OAuth2 — more code and a consent flow for the same one mailbox. Waiting for WhatsApp — that would defer all learning until a business number exists.

**Cost.** Up to 30 seconds of intake latency, which eats into the 2-minute response target. Messages are re-fetched on every poll; idempotency is what prevents duplicates, and ignored messages will be re-read until volume makes it worth optimising. Messages are deliberately **not** marked `\Seen` before ingest succeeds.

---

## ADR-0004 — Orchestration: outbox + worker on PostgreSQL

**Decision.** Run state lives in `workflow_runs`; successful steps and their output live in `workflow_steps` as memoization. A worker claims one run with a single `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`, so claiming and state change are atomic. A run stuck in `EXECUTING` for over two minutes is considered dead and may be reclaimed. Retries apply to `transient` failures only, with exponential backoff and jitter; permanent failures go to `dlq_items`.

**Why.** One operator, one deployment, one database, dozens to hundreds of emails a day. A separate workflow engine adds an operational surface — cluster, dashboard, versioning — that nothing in phase 1a needs.

**Rejected.** Trigger.dev and Inngest (real dependency, but also a second place where state lives). Temporal and Restate (cluster complexity far above the problem). In-process queues (state dies with the process).

**Cost.** We own the retry and claiming logic and must test it ourselves — which the 8 orchestration tests do. Revisit if throughput or cross-service orchestration grows.

---

## ADR-0005 — HITL channel: internal HTTP + `curl`

**Decision.** Coordinators act through an internal JSON API with a single bearer token, on a private network or VPN, with no UI. Endpoints cover listing requests, detail with timeline, assign, close, list and decide HITL tasks, and KPI. Decisions write `hitl_tasks.decision`, `audit_log`, and return the run to `READY`. Tasks expire after 24 hours; an expired task moves the run to `EXPIRED` and escalates rather than hanging.

**Why.** No client, no agreed team channel, and the project rules forbid a heavy UI at this stage. An API is the smallest thing that makes a human an actual gate rather than a promise.

**Rejected.** Slack or WhatsApp for approvals (channel dependency and message-approval overhead before there is a client). A web UI (days of frontend work for a single operator).

**Cost.** `curl` is workable but unpleasant. The single shared token means `actor_id` comes from a request header and can be forged — acceptable for a private network, not for anything exposed. ADR-0005 is the first decision expected to be superseded once a coordinator actually uses the system.
