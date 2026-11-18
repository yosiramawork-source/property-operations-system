# Decision Summary

Nine decisions shaped the current implementation and how it reaches a client; two more, accepted on 18 November 2026 but not built yet, define the second system. Each has a full record in [`adr/`](adr/), written in Indonesian. This page is the English door into them: what was decided, why, and what it cost.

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

**Cost.** A small overhead on every query and every test. A decision about infrastructure-level isolation is deferred to a later ADR, when a second client appears.

---

## ADR-0003 — Phase 1a is email only, via IMAP polling

**Decision.** Email in, email out. WhatsApp moves to phase 1b — not built, not claimed. Inbound transport is IMAP polling of one dedicated mailbox every 30 seconds. Outbound is SMTP with a `Message-ID` we generate and store.

**Why.** There is no client yet: no verified WhatsApp business number, no approved message templates, no control over the client's DNS. Email needs one mailbox. The data model stays channel-agnostic — `events.source`, `s1_requests.channel`, and the `MailSource` interface are abstractions, so adding WhatsApp means adding an adapter, not rewriting the pipeline.

**Rejected.** Provider webhooks (Mailgun/Postmark/SendGrid) — they require DNS control the client does not grant yet. Gmail API + OAuth2 — more code and a consent flow for the same one mailbox. Waiting for WhatsApp — that would defer all learning until a business number exists.

**Cost.** Up to 30 seconds of intake latency, which eats into the 2-minute response target. Idempotency on `Message-ID` is what prevents duplicates when a message is fetched twice. A message is marked `\Seen` only after ingest has settled it, never before (since 18 November 2026: until then nothing was ever marked, and the chaos tests showed every poller restart re-downloading the whole unread backlog).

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

---

## ADR-0006 — Volume-based pilot, build the next system during the pilot, rent the VPS at the end

**Decision.** The next system may be built while the previous one is in pilot, but it is not piloted, sold, or deployed to a client until the previous milestone is approved. A pilot ends on volume, not on the calendar: at least 100 real requests and at least 14 days, with a 30-day cap after which the review happens anyway and the shortfall is recorded. The VPS is rented when a system is ready for pilot, and every later system shares it. A running pilot always comes first: critical alerts are handled within 24 hours.

**Why.** A 30-day pilot costs about two hours of work a week; the old rule left the rest idle. Most remaining S1 work runs on a laptop, so a host earlier than that is a monthly cost with nothing to prove. The rare failures that matter only show up with volume, so the evidence stays, measured in requests instead of days.

**Rejected.** Waiting out 30 days (idle time). A 24-hour trial (proves it starts, not that it is reliable). Building S1–S4 first and deploying at the end (the S1 pilot needs a host, deployment problems pile up across systems, and S2 would be chosen by guess). Renting the VPS now (cost with no load).

**Cost.** Two systems move at once for one person, so the pilot can be neglected; the 24-hour alert rule and "build, don't deploy" are the guard. The platform's 60-day stability criterion is unchanged and is measured while S1 runs in production.

---

## ADR-0007 — S1's model: DeepSeek-V4.1-Flash through a local gateway

**Decision.** Extraction uses `yosh/deepseek-ai/DeepSeek-V4.1-Flash` through a local OpenAI-compatible gateway, named as a fixed model rather than a gateway "combo", so the model that was evaluated is the model that runs. Configuration only; the provider interface is unchanged. Accepted for development and evaluation, and must be reviewed before the pilot.

**Why.** The first real-model evaluations ran on a reasoning model whose thinking cannot be switched off. It timed out on 3 of 20 cases at 30 seconds, and on 2 even at 90 seconds. In the pipeline that means repeated retries, a dead-letter item, and no emergency alert, because the alert step runs after extraction. DeepSeek-V4.1-Flash had no timeouts in three runs, answered in about 1.2 seconds, caught all 6 emergencies, and its only urgency misses were on three golden labels already under review.

**Rejected.** The reasoning combo (systematic timeouts). A lower-effort variant of the same model (still 13–22 seconds). gpt-oss-120b (slower, missed property names, and once lowered an urgent case to routine). Three other models were unavailable upstream.

**Cost.** Category accuracy still varies between runs (0.80–0.90) until categories are defined and temperature is fixed. Cost figures in the ledger are wrong until the price settings match this model. The gateway exists only on the laptop, so deployment needs either the gateway on the VPS or a direct provider API. The provider's terms (business use, no training on client data, data location) have not been checked and must be before any client email is processed.

---

## ADR-0008 — Operator pages for HITL (replaces the "no UI" part of ADR-0005)

**Decision.** Coordinators work in server-rendered pages under `/ui`: a queue of decisions and requests, a request detail with the message, extraction, work order and timeline, and forms to approve, edit, reject, assign and close. No framework and no JavaScript. Every form calls the same `actions.ts` functions as the JSON API. Sign-in uses the operator's personal token in an HttpOnly, Secure, SameSite=Strict cookie scoped to `/ui`; the shared bootstrap token is refused there. Every cookie-authenticated POST must carry a same-host Origin or Referer. All values are escaped and the pages send a `default-src 'none'` content security policy.

**Why.** ADR-0005 named its own trigger: a coordinator will not work through `curl`. The pilot requires a client coordinator to take a request from the queue to closed without the owner's help, and per-operator tokens now exist, so pages can record who decided what.

**Rejected.** Staying with `curl` (fails the pilot criterion). A single-page app (build step, browser JavaScript, larger attack surface for a few forms). Slack or WhatsApp approvals (ADR-0005's reasons stand). A session table (tokens already give identity, role and revocation). Letting the cookie drive the JSON API (cross-site exposure for no need).

**Cost.** The pages need HTTPS outside localhost (T-C3). A personal token sits in a browser cookie for eight hours. Times are shown in UTC. No search, attachments or paging beyond 100 requests yet.

---

## ADR-0009 — Resilience tests on a laptop; a steady simulated pilot on the VPS

**Decision.** While there is no real user, each system goes through two phases. On the laptop it is tested under load and under failure: at least 100 requests from the tenant simulator (`npm run simulate`), sent in waves, plus hand-written emails; every experiment in the chaos catalogue (LLM, worker, database, network, mailbox and outgoing-mail failures, duplicates, auto-reply loops, odd emails, sleep and restart); one continuous 24–72 hour run; a production-compose rehearsal; and a written report. There is no minimum number of days. The VPS is rented when every planned system has passed its laptop phase, or when a real user appears, whichever comes first; there each system runs a steady simulated pilot for at least 14 days with the weekly report. Gmail limits a laptop wave to about 30 emails and a day to about 100 requests. One system at a time still holds. ADR-0006's real-volume pilot returns as soon as there is a real user.

**Why.** The owner chose not to look for clients yet, judging that none would trust a system without a track record, and tests one to two hours a day. Such sessions cannot imitate the daily rhythm of a server that runs all day, but a laptop is good at pushing a system hard and breaking parts of it on purpose, and those failures are cheaper to find before every system moves to a server. The first real-mailbox test on the laptop still found two bugs that 194 tests had missed.

**Rejected.** Looking for clients now. Renting a VPS now for 24-hour testing (monthly cost, no users). A steady 14-day pilot on the laptop for every system (the first version of this decision, 16 November: sessions do not imitate a server's rhythm, little is learned after the first days, and it is slow across many systems). A steady pilot with no load or chaos testing. Testing without targets. Rehearsing deployment only once at the very end.

**Cost.** The evidence is simulated: any claim must say so. The simulator is a guess at tenant behaviour, so hand-written emails stay mandatory. Chaos experiments are expected to find gaps (there is no alert yet for a poller that cannot read the mailbox); each is fixed, or deferred in writing, before the VPS phase. The laptop LLM gateway stays a dependency until the final rehearsal, and server-only or long-running behaviour (public certificates, sender reputation, weeks of uptime, daily rhythm) is untested until the VPS.

---

## Accepted, not yet built

The owner accepted these two records on 18 November 2026. No code implements them yet.

### ADR-0010 — The second system is Invoice Capture & Work-Order Matching

**Decision.** S2 reads vendor invoices that arrive by email (text PDFs, or the email body when there is no PDF) and matches each to an S1 work order. It matches automatically only when the invoice names exactly one S1 reference (`MR-YYYY-NNNN`) that the code finds in the document, the work order is completed, and the vendor is the one assigned. Everything else goes to a human review queue with every failed check listed. Phase 1 stops at "ready to pay" plus a CSV export: no payment, no accounting write-back, no email to vendors. The owner chose the four scope decisions (intake address, format, matching rule, end point) on 18 November 2026.

**Why.** Without real users, ADR-0009 asks for the next system to be chosen by learning value. S2 adds what S1 does not exercise: money stored and checked as integers, documents instead of free text, the first data contract between two systems, and a real second user of the platform. Phase 1 needs no accounting write access, which was ADR-0001's reason for not building it first.

**Rejected.** S3 (overlaps S1) and S4 (too complex for a second system). A separate mailbox, manual upload, OCR, guessing a single candidate, adding approved costs to S1 first, a pay-approval button, vendor receipts, and writing to an accounting sandbox.

**Cost.** S1 work orders store no price, so S2 cannot catch an overcharge that adds up correctly. Matching depends on coordinators closing work orders and typing vendor names that exist in the vendor master. Bank-detail fraud is not checked. The evidence will be simulated.

### ADR-0011 — The platform serves two systems

**Decision.** Inbound addresses belong to a (tenant, system) pair instead of a tenant. One poller routes each email to the system that owns its recipient address. The worker, server and operator pages load every registered system instead of importing S1. Attachment storage moves into the platform. One system reads another only through a versioned view (`s1_work_order_lookup_v1`), without foreign keys, writes, or code imports.

**Why.** The current code still names S1 in the platform config, the poller, the worker and the server, and stores inbound addresses per tenant, so an S1 address would also resolve to S2. The rules forbid shared abstractions before a second user and forbid copying one system's code into another; S2 is that second user.

**Rejected.** A second mailbox and poller, S2 reading S1 tables directly, importing S1 code, foreign keys into S1 tables, copying the attachment code, one worker process per system, and an event bus between systems.

**Cost.** S1 code changes after most of its resilience testing, so every S1 test and a short S1 email wave must pass again, and the change waits until S1's 24-hour run has finished. An email addressed to both systems is processed by both.
