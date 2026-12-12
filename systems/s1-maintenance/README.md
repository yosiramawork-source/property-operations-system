# S1 — Maintenance Request-to-Resolution

Turns inbound repair requests into deduplicated, traceable work orders across the systems a property operator already uses.

**Status:** phase 1a (email only) implemented and verified locally — 373 tests passing against real PostgreSQL (platform, S1, S2 and S3 together, 12 December 2026). Production stack rehearsed on a laptop; no server or client yet.

## Where things are

| What | Where |
|---|---|
| Specification (5 documents, Indonesian) | [`context/`](context/) |
| Code | [`src/systems/s1-maintenance/`](../../src/systems/s1-maintenance/) |
| Shared platform code it depends on | [`src/platform/`](../../src/platform/) |
| Database migrations | [`migrations/`](../../migrations/) |
| Implementation plan | [`docs/plans/s1-maintenance-email-mvp.md`](../../docs/plans/s1-maintenance-email-mvp.md) |
| Report: what works, what does not | [`docs/reports/s1-email-fase-1a.md`](../../docs/reports/s1-email-fase-1a.md) |
| Operations runbook | [`docs/runbooks/s1-email-operations.md`](../../docs/runbooks/s1-email-operations.md) |
| Decisions that shaped it | [`docs/adr/0003`](../../docs/adr/0003-email-only-fase-1a-imap.md), [`0004`](../../docs/adr/0004-orkestrasi-outbox-worker.md), [`0005`](../../docs/adr/0005-kanal-hitl-fase-1a.md) |

## Why the specification and the code are in different folders

Documents for every system live under `systems/<key>/context/`; code for every system lives under `src/systems/<key>/`. One `src/` tree means one TypeScript configuration, one test command, and one build — a system-specific code root would require its own tooling.

The rule is one-directional: a system may import the platform, the platform never imports a system.

## Scope in one line

Inbound email → extraction → property match → deterministic urgency → duplicate detection → triage gate → work order → idempotent acknowledgement. Humans assign and close; the system stops at `triage_ready`.

Out of scope for phase 1a: WhatsApp, auto-dispatch, scheduling, cost approval, billing, tenant portal.
