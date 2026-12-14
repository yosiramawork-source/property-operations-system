# Operator Platform

> An operator's platform for running reliable, auditable AI workflows inside real businesses.
> **Status: phase 1a (email only) implemented and verified locally. No client deployment yet.**

Operator Platform is the foundation I'm building to operate back-office workflows for multi-location property management companies. It is not a workflow shop, a chatbot, or a SaaS product: it is a small, dependable engine for turning messy inbound work (email today, WhatsApp and PDFs later) into correct, deduplicated, auditable records across the systems a business already uses.

The first vertical is property management. The first system is **Maintenance Request-to-Resolution**, and phase 1a handles **email only** — see [ADR-0003](docs/adr/0003-email-only-fase-1a-imap.md).

## Why this exists

Property operators receive repair requests by email, then re-type them into a property management system hours later. The same request arrives twice, urgent ones get buried, and nothing is traceable when something goes wrong. The failure that matters is not "the AI wrote a bad paragraph" — it is "a work order was created twice and a vendor was paid twice".

So the design constraint is reliability, not intelligence:

- every inbound event carries an idempotency key derived from its `Message-ID`;
- state lives in PostgreSQL, never only in memory;
- money, dates, and urgency are computed deterministically, not by a model;
- risky or ambiguous work stops at a human approval gate;
- every outbound message is idempotent per request, template, and recipient;
- permanent failures are quarantined and replayable, never swallowed.

## What actually runs today

```
IMAP mailbox ──► L1 filter + tenant resolve ──► events + workflow_runs (RECEIVED)
                                                     │
                                                     ▼
                                              worker (outbox pattern)
                                                     │
        ┌────────────────────────────────────────────┼──────────────────────────────┐
        ▼                    ▼                       ▼                              ▼
  extract (LLM)      property match          urgency rules               duplicate detect
        └────────────────────────────┴───────────────┴──────────────────────────────┘
                                                     ▼
                                              triage gate
                                   ┌─────────────────┴─────────────────┐
                                   ▼                                   ▼
                            auto: work order + email            human: HITL queue
```

- **L1** rejects self-mail, auto-replies, bounces, list mail, and unknown recipients before anything is stored.
- **L2** persists every step; a killed worker resumes without repeating a successful step.
- **L3** asks a model for structured fields, then validates them with Zod and discards any reference that is not literally present in the source text.
- **L4** writes a local work order, sends templated email, and exposes an internal JSON queue for the coordinator.

## Quickstart

Requires Node.js 24+ and Docker.

```bash
npm install
cp .env.example .env          # then fill in the values you need
npm run db:up                 # PostgreSQL 16 on port 5433
npm run db:migrate
node scripts/seed-dev.ts      # dev tenant + six units, no client data

node scripts/demo.ts          # replays fixtures/email through the real pipeline
npm run verify                # typecheck + 375 tests against a real PostgreSQL instance
npm run push                  # owner: secret check + typecheck, then the work branch goes to main on GitHub
```

The owner runs `npm run push` in the main project folder, on `main`, like a plain `git push`: it finds the work Claude sessions committed in their own folders (`.claude/worktrees/…`), checks it, and sends it; with nothing to send it catches up with GitHub like `git pull`. See `docs/working-agreements.md`. In Windows PowerShell, if `npm` is refused with "running scripts is disabled", use the Git Bash terminal or `npm.cmd`.

Operator access is per person, not one shared secret:

```bash
npm run token -- --label "Andi" --role coordinator
npm run token -- --label "Sari" --role property_manager
```

Data promises are executable, not paragraphs:

```bash
npm run retention -- --apply              # null raw payloads past 90 days
npm run erase -- --tenant tnt_x --confirm tnt_x --actor you@example.com
```

A client's property master comes in as CSV; bad rows are reported by line, the rest still load, and re-importing changes nothing:

```bash
npm run properties -- fixtures/properties-example.csv                                  # dry run
npm run properties -- client-units.csv --apply --actor you@example.com
```

Run the pieces separately:

```bash
node scripts/poll-email.ts    # IMAP (or fixture) poller
node scripts/worker.ts        # durable step runner
node scripts/serve.ts         # internal HTTP API on :8787
node scripts/alerts.ts        # exits 1 when a critical alert fires
node scripts/eval.ts          # golden-dataset evaluation (needs LLM_MODE=openai)
```

## Repository layout

```
context/                      Platform context: architecture, prd, design, rules, schema
systems/
  s1-maintenance/context/     System-level context (same five documents)
src/
  platform/                   Ingress, tenancy, orchestration, adapters, HITL, HTTP, observability
  systems/s1-maintenance/     Domain rules, pipeline steps, routes, state helpers
migrations/                   Forward-only SQL migrations (001–009)
fixtures/
  email/                      Synthetic .eml files used by tests and the demo
  golden/                     20 extraction cases for prompt evaluation
scripts/                      migrate, poller, worker, serve, seed, demo, eval, alerts
docs/
  adr/                        Architecture decision records 0001–0018
  plans/                      The phase 1a implementation plan
  reports/                    What was built, what was verified, what is missing
  runbooks/                   Operational procedures (English)
```

Rule of thumb: documents live in `systems/<key>/context/`, code lives in `src/systems/<key>/`. A system may use the platform; the platform never imports a system.

## What is deliberately not here

WhatsApp (phase 1b), a web UI, vendor assignment automation, scheduling, cost approval, invoicing, PMS write access, OCR of attachments, multi-language extraction, and any client data. The document that would have to change first is named in the ADR that defers it.

## How this repo is worked on

Workflow, evidence rules, completion criteria, and language conventions live in [`docs/working-agreements.md`](docs/working-agreements.md). Read that first in a new session.

The career profile is kept **outside** this repository on purpose: it is personal, shared across projects, and must not end up in git history.

## Documentation map

| Document | Answers |
|---|---|
| [`docs/README.md`](docs/README.md) | Entry point: status, reading order, language policy |
| [`docs/architecture-overview.md`](docs/architecture-overview.md) | The architecture in one page (English) |
| [`docs/decisions-summary.md`](docs/decisions-summary.md) | The decisions and what was rejected (English) |
| [`context/prd.md`](context/prd.md) | Why the platform exists, for whom, scope, roadmap, success criteria |
| [`context/architecture.md`](context/architecture.md) | Layers, shared components, stack and the reasons behind it |
| [`context/design.md`](context/design.md) | Event envelope, state machine, error taxonomy, HITL, testing strategy |
| [`context/rules.md`](context/rules.md) | Non-negotiable engineering, security, and AI rules |
| [`context/schema.md`](context/schema.md) | Core data model and integrity rules |
| [`systems/s1-maintenance/context/`](systems/s1-maintenance/context/) | The first system, specified end to end |
| [`docs/plans/`](docs/plans/) | Implementation plan for the current phase |
| [`docs/adr/`](docs/adr/) | Decisions, with the alternatives that were rejected |
| [`docs/reports/s1-email-fase-1a.md`](docs/reports/s1-email-fase-1a.md) | What phase 1a actually does, with evidence and gaps |
| [`docs/runbooks/s1-email-operations.md`](docs/runbooks/s1-email-operations.md) | How to operate and recover it |

Documentation is treated as part of the engineering: if a document and the code disagree, one of them is a bug.

## Roadmap

| # | System | Status |
|---|---|---|
| S1 | Maintenance Request-to-Resolution | Phase 1a (email) implemented locally — not deployed |
| S1b | WhatsApp channel | Specified as deferred (ADR-0003) |
| S2 | Invoice / AP capture & reconciliation | Phase 1 built; laptop resilience phase on simulated invoices passed with conditions (owner approved, 20 Nov 2026) ([report](docs/reports/s2-laptop-resilience.md)); not deployed |
| S3 | Leasing lead intake & response (prospective tenants) | Phase 1 built and tested locally (12 Dec 2026, [ADR-0012](docs/adr/0012-s3-leasing-lead-intake-fase-1.md), [plan](docs/plans/s3-leasing-fase-1.md)); laptop resilience phase on simulated prospects passed with conditions (owner approved, 14 Dec 2026) ([report](docs/reports/s3-laptop-resilience.md), [system](systems/s3-leasing/)); not deployed |
| S4 | Vendor quotes & purchase orders (RFQ/PO) | Phase 1 scope accepted 13 Dec 2026 ([ADR-0016](docs/adr/0016-s4-permintaan-harga-dan-po-fase-1.md)); **phase 1 built** (started before the S3 milestone, [ADR-0018](docs/adr/0018-kode-s4-sebelum-milestone-s3.md); the S3 laptop phase was approved 14 Dec 2026). All tests and the real-model eval pass; the first simulated email wave passed 14 Dec 2026; laptop phase in progress ([plan](docs/plans/s4-procurement-fase-1.md), [system](systems/s4-procurement/)) |

One system at a time in front of a client. The next system may be built while the previous one is in pilot, but it is not piloted, sold, or deployed until the previous one has handled enough real volume to prove it is reliable (at least 100 real requests and 14 days — [ADR-0006](docs/adr/0006-pilot-berbasis-volume-dan-vps-di-akhir.md)). Until there is a real user, each system is first load- and chaos-tested on a laptop with generated tenant emails, then runs a steady simulated pilot on the VPS, all labelled as simulation ([ADR-0009](docs/adr/0009-pilot-simulasi-di-laptop.md)). The VPS is rented once S3 and S4 have also passed their laptop phase, or as soon as there is a real user ([ADR-0013](docs/adr/0013-sistem-sebelum-vps-s1-s4.md)).

## Guiding decisions

- **PostgreSQL first.** Transactions and unique constraints are the idempotency mechanism, not an afterthought.
- **Node.js + TypeScript.** One language, native type stripping, no build step, `node --test` for everything.
- **n8n only as a connector**, isolated per tenant, never as the orchestration core and never exposed to clients.
- **Modular monolith.** Separate services only when a real operational reason appears.
- **Tenant isolation from day one**, even while the first deployment serves a single client.

## License

Not chosen yet. Until a license is added, all rights are reserved by the author.

## Author

Built in Indonesia, aimed at remote contract work with operators abroad.
