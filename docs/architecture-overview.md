# Architecture Overview

One page. Enough to understand the shape of the system before reading code or specification.

## What the system does

It turns inbound repair requests into deduplicated, traceable work orders for multi-location property operators. Email arrives in a dedicated mailbox; the system extracts the fields that matter, checks them against the property master, applies deterministic urgency rules, looks for duplicates, and either proceeds automatically or routes the case to a human.

The system stops at `triage_ready`. Humans assign vendors and close work orders. Nothing spends money autonomously.

**Design constraint:** the failure that matters is not "the AI wrote a poor sentence". It is "a work order was created twice and a vendor was paid twice". Everything below follows from that.

## Four layers

| Layer | Job | What it does not do |
|---|---|---|
| **L1 — Ingress & tenant security** | Read the mailbox, discard auto-replies, bounces, and bulk mail, resolve which tenant the message belongs to | Any business logic |
| **L2 — Durable orchestration & state** | Claim a run, execute steps, checkpoint results, retry transient failures, quarantine permanent ones | Read documents or call models |
| **L3 — Extraction, rules & evaluation** | Turn free text into validated objects; apply deterministic urgency and matching rules; score confidence | Write to any external system |
| **L4 — Idempotent effects, HITL & observability** | Create work orders and send notifications exactly once; present exceptions to humans; log, alert, and report KPIs | Decide what the transaction should contain |

## One event, end to end

```
email mailbox (IMAP poll, 30s)
        │
        ▼
[L1] filter → resolve tenant → normalize MIME → events row
        │
        ▼
[L2] workflow_runs: RECEIVED → VALIDATING
        │
        ▼
[L3] extract (model proposes) → Zod validation → property match
     → urgency rules (deterministic, can only raise) → duplicate check
        │
        ├── missing data / low confidence / possible duplicate
        │        └── NEEDS_HUMAN → HITL task → human decision
        ▼
[L4] work order (idempotency key) → notification (unique constraint)
        │
        ▼
     triage_ready — human assigns, works, closes
```

## Invariants

These hold across every system built on this platform. A change that breaks one is a bug, not a trade-off.

1. **Side effects are idempotent.** Every external write carries a key derived from business identity, not from time.
2. **State lives in PostgreSQL.** A process dying mid-run must not lose work or repeat it.
3. **The model proposes, rules decide.** Money, dates, and urgency thresholds are computed by code. A model can raise urgency; it can never lower it.
4. **Risky actions stop at a human.** Anything that changes master data or commits money waits for approval.
5. **Writes are verified.** Every external write is read back. An HTTP 200 is not evidence.
6. **Failures are quarantined, never swallowed.** Permanent failures land in a dead-letter queue with their payload, replayable.
7. **Every query is tenant-scoped.** `tenant_id` is present in the schema and in the `WHERE` clause, from the first table.

## Stack

| Choice | Reason |
|---|---|
| Node.js 24 + TypeScript | Native type stripping — no build step; `node --test` needs no extra runner |
| PostgreSQL 16 | Transactions and `UNIQUE` constraints *are* the idempotency mechanism |
| Express 5 | Enough for a webhook/JSON surface; no framework needed |
| Zod | Schema as code, types inferred, clear failure messages |
| pg, imapflow, mailparser, nodemailer | Official or de-facto libraries for the only two protocols in phase 1a |
| Hand-rolled JSON logger with redaction | One dependency fewer; redaction of emails, phones, and secret-looking keys is explicit |
| n8n | Not used in phase 1a. Reserved for connectors only, never as the orchestration core |

Deliberately not used yet: Trigger.dev, Inngest, Temporal (see [ADR-0004](adr/0004-orkestrasi-outbox-worker.md)), vector databases, message brokers, Kubernetes.

## What exists today

- Inbound email adapter (IMAP polling, fixture source for tests), MIME normalization, filters for self-sent, auto-reply, bounce, bulk, and oversize messages, and a router that hands each message to the system owning its recipient address, so one mailbox can serve several systems ([ADR-0011](adr/0011-platform-dua-sistem.md))
- Extraction schema with grounding checks, deterministic urgency rules, property matching, duplicate detection, triage gate, status transitions, notification templates
- Durable run engine: `FOR UPDATE SKIP LOCKED` claiming, step memoization, retries for about 18 minutes with jitter, dead-letter queue
- Bounces are matched to the email that bounced and shown on its timeline, with an alert ([ADR-0019](adr/0019-celah-platform-sebelum-vps.md))
- HITL queue with 24-hour expiry, decision resolution, audit trail
- Internal JSON API for coordinators: list, detail, assign, close, HITL decisions, KPI
- Per-operator tokens with roles, hashed at rest, plus per-token rate limiting
- Enforceable data promises: retention job for raw payloads and attachments, tenant erasure with a permanent `erasure_log`
- Worker heartbeat and a stale-worker alert (alert layer 3)
- Structured logs with redaction, KPI queries
- 15 forward-only migrations, 375 tests against real PostgreSQL
- S2 invoice matching: PDF text read locally, 16 deterministic checks, review queue and CSV export under `/ui/invoices` (laptop resilience phase on simulated invoices finished: [report](reports/s2-laptop-resilience.md))

## What does not exist yet

Stated plainly, because the report does too:

- No real mailbox has been connected; IMAP latency is untested
- The extraction gate passes on a real model: `extract-v4` on DeepSeek-V4.1-Flash scores urgency 1.00 and category 0.957 (gate 0.85) in two runs (`reports/eval-extract-v4.md`), on 23 synthetic cases. Apart from locks and keys, categories have no written definitions yet. An email naming two locations now goes to a human instead of losing one (deterministic check, 11 tests)
- Operator pages exist (ADR-0008), but no client coordinator has used them yet
- Token creation and revocation are not written to `audit_log` yet
- One tenant per deployment: the API takes the tenant from configuration, not from the token
- No server deployment yet: the production compose stack, HTTPS, backups, alerts and weekly report were rehearsed on a laptop only (`reports/s1-stage2-pilot-readiness.md`). No CI

## Where to go next

- [Decisions and rejected alternatives](decisions-summary.md)
- [Implementation report with test evidence](../docs/reports/s1-email-fase-1a.md)
- [Specification of the first system](../systems/s1-maintenance/context/) (Indonesian)
- [Platform specification](../context/) (Indonesian)
