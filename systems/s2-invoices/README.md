# S2 — Invoice Capture & Work-Order Matching

Reads vendor invoices that arrive by email and checks each one against the work orders S1 created: was the work ordered, is it finished, is this the vendor who did it, and has this invoice been seen before.

**Status:** specification accepted by the owner on 18 November 2026 ([ADR-0010](../../docs/adr/0010-s2-invoice-matching-fase-1.md)). Built and tested on 19 November 2026; laptop resilience phase finished on 20 November 2026 with a proposed "passed with conditions" (109 simulated invoices, the full S2 chaos catalogue, a shortened continuous run, a production-stack rehearsal with backup and restore) — [report](../../docs/reports/s2-laptop-resilience.md). The milestone decision is the owner's. Runbook: [`docs/runbooks/s2-invoice-operations.md`](../../docs/runbooks/s2-invoice-operations.md).

## Where things are

| What | Where |
|---|---|
| Specification (5 documents, Indonesian) | [`context/`](context/) |
| Implementation plan | [`docs/plans/s2-invoices-fase-1.md`](../../docs/plans/s2-invoices-fase-1.md) |
| Scope decision | [`docs/adr/0010`](../../docs/adr/0010-s2-invoice-matching-fase-1.md) |
| Platform changes for a second system | [`docs/adr/0011`](../../docs/adr/0011-platform-dua-sistem.md) |
| Code | [`src/systems/s2-invoices/`](../../src/systems/s2-invoices/) |
| The system it reads from | [`../s1-maintenance/`](../s1-maintenance/) |

## Scope in one line

Invoice email (text PDF or email body) → text → extraction → deterministic checks (arithmetic, vendor, duplicates, MR reference, closed work order, value threshold) → `matched` or a human review queue → CSV export.

The system never pays, never writes to an accounting system, and never emails a vendor.

Out of scope for phase 1: scanned or photographed invoices (they go to a human as unreadable), comparing the amount with an approved cost (S1 stores no cost), accounting write-back, payment approval, messages to vendors, credit notes, and one invoice covering several work orders.
