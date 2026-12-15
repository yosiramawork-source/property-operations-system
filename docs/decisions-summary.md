# Decision Summary

Nine decisions shaped the first system and how it reaches a client; two more define the second system, built on 19 November 2026; three more, accepted on 11 December 2026, define the third system (built on 12 December 2026) and the road to the VPS; the last three, accepted on 13 December 2026 and not built yet, define the fourth system. Each has a full record in [`adr/`](adr/), written in Indonesian. This page is the English door into them: what was decided, why, and what it cost.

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

## The second system

The owner accepted these two records on 18 November 2026. They were built on 19 November 2026, and S2 passed its laptop resilience phase with conditions on 20 November 2026 ([report](reports/s2-laptop-resilience.md)).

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

---

## The third system

The owner accepted these three records on 11 December 2026. ADR-0012 and ADR-0014 were built on 12 December 2026, and S3 passed its laptop resilience phase with conditions on 14 December 2026 ([report](reports/s3-laptop-resilience.md)). ADR-0013 is a planning decision.

### ADR-0012 — The third system is Leasing Lead Intake & Response

**Decision.** S3 handles emails from prospective tenants, people who do not rent yet and ask about a vacant unit. The boundary with S1 is the recipient address, not a model's guess: S1 is for residents reporting a repair and produces work orders; S3 is for prospects and produces leads. Phase 1 takes direct emails and notifications from one simulated listing portal at a plus address of the shared mailbox. Within about two minutes it sends one templated reply. Rent and availability appear in that reply only when code finds exactly one listed unit in the email and the vacancy list is at most seven days old. The lead then waits in a queue where staff move it from new to won or lost, and an alert fires when a lead has not been contacted within four hours. The same email address while a lead is open means the same lead. A repair request sent to the leasing address gets a fixed redirect template and goes to a human queue; S3 never forwards it to S1. The owner chose these seven scope decisions on 11 December 2026.

**Why.** "Work-order intake" by email was already S1, and S1 treats every email to its address as a repair request, so S3 only makes sense as a different flow. Leasing leads add what S1 and S2 do not exercise: fast replies whose facts come from data rather than from a model, deduplicating people rather than requests or documents, written equal-treatment rules for an AI in a field governed by housing anti-discrimination law, a second data contract between systems, and a second user of outbound email. It is also the only problem in the platform PRD (slow responses lose prospects) that S1 and S2 do not touch.

**Rejected.** A new channel for repair requests (that is S1b, deferred by ADR-0003). One shared inbox sorted by a model (a router's job, and it would make one system hand work to another). S4 as the third system (the most complex; still planned, see ADR-0013). Lead scoring by a model, automatic viewing bookings, forwarding misdirected repairs to S1, letting a model pick the unit, and model-written summaries of prospects.

**Cost.** S1 code changes again after its laptop phase. S3 needs S1 active for the property master. Full addresses are not matched in phase 1, so prospects who only write an address get a reply without unit facts. The funnel after "new" is moved by the owner during simulation and is not market evidence. The equal-treatment rules are a cautious default, not legal advice, and must be reviewed for each client's jurisdiction. The Gmail quota is now shared by three systems, and the simulator needs a distinct sender address per simulated prospect.

### ADR-0013 — Systems planned before the VPS: S1 to S4

**Decision.** ADR-0009 rents the VPS once every planned system has passed its laptop phase, but never listed the planned systems. The list is now S1, S2, S3 and S4. The VPS is rented after S3 and S4 pass their laptop phase, or earlier if a real user appears. One system at a time still holds: S4 discovery starts after the S3 laptop milestone. Adding any other system to the list, including the WhatsApp channel, needs a new ADR.

**Why.** Without a written list, the VPS trigger could move every time a new candidate system came up.

**Rejected.** Making S3 the last system before the VPS (the agent's recommendation; the owner chose to finish S4 on the laptop as well). Deciding later. Adding WhatsApp, which still needs a business number.

**Cost.** Server-only evidence (24-hour uptime, live queue expiry, night alerts, the LLM path inside a container, spam filtering for a real mailbox) waits two more laptop phases. The open conditions from the S1 and S2 reports wait with it, and the platform code changes at least once more before it runs on a server.

### ADR-0014 — The platform serves a third system

**Decision.** The "send a templated email exactly once" logic moves from S1's code into the platform. Each system keeps its own notification table with the same core columns and its own anti-spam unique index, and S1's data and behaviour are unchanged. Outbound mail gains an optional Reply-To, which S3 sets to its own address so that prospects' replies come back to S3 instead of the base address, which belongs to S1. Inbound mail keeps its Reply-To header, because portal notifications put the prospect's address there. S1 publishes a second versioned read contract, `s1_property_lookup_v1`. If the simulator uses plus addresses, the sender allowlist accepts `name+tag@` when `name@` is allowed.

**Why.** S3 is the second user of outbound email and of the property master. The rules forbid copying one system's code into another and forbid reading another system's tables directly.

**Rejected.** Copying S1's notification service. One shared outbound table with S1's rows migrated into it (it would move S1's data and thread lookup for no gain yet). Sending from the plus address instead of setting Reply-To. Reading `s1_properties` directly. Moving the property master into the platform now. One Gmail test account per simulated prospect.

**Cost.** S1 code changes after its laptop phase, so every S1 test and a short S1 email wave must pass again. Mail clients that ignore Reply-To will send a prospect's reply to S1; this is a chaos case to measure. The platform documents are updated when this is built, not before.

---

## The fourth system: accepted and built

The owner accepted these three records on 13 December 2026. The S4 code was started before the S3 laptop milestone (ADR-0018 below); that milestone was approved on 14 December 2026. S4 phase 1 is built and in its laptop phase.

### ADR-0015 — S4 documents may be written while the S3 laptop phase runs

**Decision.** ADR-0013 said S4 discovery waits for the S3 laptop milestone. The owner relaxed that for documents only. S4 code, migrations, dependencies and configuration still wait, S3 comes first whenever it needs the owner, and the email part of the S4 specification is reviewed again after the S3 chaos tests on outbound email and replies (C2, C3, C8, C12).

**Why.** Most of what is left in the S3 phase is waiting, and writing documents touches none of what that test uses. The S2 specification was written the same way during S1's 24-hour run.

**Rejected.** Waiting for the milestone. Allowing S4 code as well, which would change the outbound email code that S3 is testing. Starting without recording the change.

**Cost.** The owner's attention is split, and S3 findings may force changes to documents already written.

### ADR-0016 — The fourth system is Vendor Quotes & Purchase Orders

**Decision.** For one S1 work order without a vendor, staff ask up to three vendors for a price by email. S4 waits three days by default, sends one automatic reminder, reads answers from the email body or one text PDF, and shows them side by side. A person picks the vendor and confirms the final price including tax. Up to USD 1,000 one person may approve the purchase order; above that it must be an admin who did not pick the vendor. Phase 1 ends when staff record that the vendor accepted or refused the order. The single reminder is the only email sent without a person pressing a button. Emergencies are refused, and staff still assign the vendor in S1 themselves; S4 warns when the two differ. The owner chose these eleven scope decisions on 13 December 2026.

**Why.** S1 stores no price and S2 therefore cannot see an overcharge, so an approved amount had to be recorded somewhere. S4 also adds what the first three systems do not exercise: waiting days for several outside parties, and a document that commits money, with a two-person rule and a database guard against ordering twice.

**Rejected.** A purchase order without comparing quotes. Buying goods and stock. Writing the vendor into S1. Sending quote requests automatically. A recommendation by a model, or picking the cheapest automatically. Always one or always two approvers. Comparing invoices with purchase orders in phase 1.

**Cost.** S4 needs S1 and S2 active. An invoice above the approved price is still not caught until S2 reads purchase orders. Vendors price without photos, so questions and conditional prices may be frequent. A purchase order cancelled after the vendor was assigned in S1 is a dead end, because S1 cannot replace a vendor yet. The two-person rule is only as strong as the way tokens are handed out. The evidence will be simulated, so no savings may be claimed.

### ADR-0017 — The platform serves a fourth system

**Decision.** Notification tables stay one per system, and the failed-email alert is extended to read all of them (today it reads only S1's). S2 publishes its vendor master as a read contract, `s2_vendor_lookup_v1`, and S1 publishes a second version of its work-order contract with urgency, category and description. The property master stays in S1. The PDF reader and the money, date, arithmetic and vendor-name helpers move from S2 into shared code without changing S2's behaviour. Waiting for days uses a run that sleeps until a stored time, which the worker already supports, instead of a scheduler process.

**Why.** ADR-0014 asked for two of these questions to be reopened when S4 arrived: one shared outbound table, and moving the property master. The shared part of outbound email is the code, which is already shared; merging the tables would move S1 and S3 data for no gain yet.

**Rejected.** One outbound table for every system. A second vendor list in S4. Adding columns to the existing S1 contract. Copying the PDF and money code. A separate scheduler, `cron`, or timers in memory.

**Cost.** S2 code changes after its laptop phase, so its tests, its offline evaluation and a short invoice wave must pass again, and the S1 and S3 tests with them. The chain of systems that read each other grows to three.

### ADR-0018 — S4 code starts before the S3 milestone; S4 emails come from the S4 address

**Decision.** On 13 December 2026 the owner asked for S4 to be built now, before the S3 laptop milestone is decided. S3 still comes first whenever it needs the owner, the machine or the mailbox. Until the S3 session or the owner says the machine is free, the S4 session does not start, stop or restart Docker, the database, the poller or the worker, runs no migrations, no database tests and no model evaluation, and sends no email; S3 reaches `main` before S4. The email part of S4 was reviewed against the S3 results, as ADR-0015 required: S4's emails will be sent from the `+procurement` address as a Gmail "Send mail as" alias (a new optional `From` per email in the platform), a resumed run completes its bookkeeping after a send without sending again, undeliverable emails appear on the timeline, and late bounces remain a known limit.

**Why.** In S3's chaos test C12 a reply to the mailbox's base address became an S1 repair request and S1 wrote back to the sender. For a vendor that would lose the quote and could even look like an urgent repair. Gmail keeps a plus address as the sender only for a registered alias, which S3 proved.

**Rejected.** Waiting for the milestone (not the owner's choice). Starting without a record. Letting the S4 session use the machine and the mailbox at once. Keeping Reply-To only. Rerouting replies by thread at the router, which would change S1. Linking bounces to sends in S4's first phase.

**Cost.** Two laptop phases share one machine, one mailbox and one Gmail quota, so S4's database and mailbox work waits for S3. Platform code changes again before the S3 code is on `main`. The owner adds one alias to the operator mailbox and three or four to the simulator account. For a real client, each system still needs its own address.

### ADR-0019 — Platform gaps closed before the VPS

**Decision.** The worker retries a temporary failure after 30 seconds, then 1, 2, 5 and 10 minutes, about 18 minutes in all, before a person has to look. A bounce that says an email finally failed marks that exact email as undeliverable, shows it on the timeline of the request, lead, quote request or purchase order, and raises an alert. A missing read contract answers 503 instead of 500. Two S1 emergency keywords get one narrow exception each: "ASAP" in clearly English text, and an air conditioner that is the only thing leaking, which becomes urgent. Lock and key problems use the category "other", through a new prompt that passed the evaluation twice. In S4, one undecided vendor message still holds every purchase order to that vendor in phase 1. The owner delegated these choices in writing on 15 December 2026 and has not reviewed them one by one.

**Why.** The laptop phases showed that a ten-minute outage needed manual replays, and that a reply to a mistyped address looked delivered forever.

**Rejected.** Retrying forever. Recognising bounces by their wording. Resending after a bounce. Replacing the two keywords with a list of phrases, which would miss the sentence nobody thought of. A new category for locks. Loosening the purchase-order guard before any real vendor data exists.

**Cost.** A provider that is really down reaches the dead-letter queue and its alert about 15 minutes later. A forged bounce can mark one email as failed if the sender knows its random Message-ID and recipient; it can never send, cancel or change anything else. Bounces were tested with Gmail, Postfix and Exchange examples, not yet with a real one.
