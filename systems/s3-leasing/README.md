# S3 — Leasing Lead Intake & Response

Reads emails from prospective tenants (people who do not rent yet and ask about a vacant unit), answers each within minutes with a templated reply whose facts come from the vacancy list, and puts the lead in a leasing queue where staff move it from new to won or lost.

**Status:** specification accepted by the owner on 11 December 2026 ([ADR-0012](../../docs/adr/0012-s3-leasing-lead-intake-fase-1.md)). **Phase 1 built on 12 December 2026** (plan tasks 0–10: platform changes, schema, listing import, intake, checks, pipeline, pages, alerts, simulator), verified with tests against real PostgreSQL and a fake model. **Not yet verified live:** the S1 email wave after the platform change, the evaluation with the real model, and the laptop resilience phase (task 11). Task 0 found that Gmail rewrites a plus-address sender, so simulated portal prospects differ by Reply-To and direct emails share one identity.

## Boundary with S1

| | S1 Maintenance | S3 Leasing |
|---|---|---|
| Sender | Someone who already lives in the unit | Someone who does **not** rent yet |
| Asks for | A repair | Unit information, a viewing |
| Produces | A work order | A lead |
| Inbound address | The S1 address | `<mailbox>+leasing@…` |

The split is made by the recipient address, through the platform's email router ([ADR-0011](../../docs/adr/0011-platform-dua-sistem.md)), not by a model guessing what an email is about. A repair request sent to the leasing address gets a fixed redirect template and goes to a human queue; S3 never hands work to S1. S1's behaviour is unchanged, so a prospect who writes to the maintenance address is still handled by S1 as a repair request. This is a known gap.

## Where things are

| What | Where |
|---|---|
| Specification (5 documents, Indonesian) | [`context/`](context/) |
| Implementation plan (approved 11 December 2026; status per task) | [`docs/plans/s3-leasing-fase-1.md`](../../docs/plans/s3-leasing-fase-1.md) |
| How to operate and recover it | [`docs/runbooks/s3-leasing-operations.md`](../../docs/runbooks/s3-leasing-operations.md) |
| Scope and boundary decision | [`docs/adr/0012`](../../docs/adr/0012-s3-leasing-lead-intake-fase-1.md) |
| Systems planned before the VPS (S1–S4) | [`docs/adr/0013`](../../docs/adr/0013-sistem-sebelum-vps-s1-s4.md) |
| Platform changes for a third system | [`docs/adr/0014`](../../docs/adr/0014-platform-sistem-ketiga.md) |
| Code | [`src/systems/s3-leasing/`](../../src/systems/s3-leasing/); simulator `src/dev/leasing-scenarios.ts`, `scripts/simulate-leasing.ts` |
| Commands | `npm run s3:enable`, `npm run listings`, `npm run eval:leasing`, `npm run simulate:leasing` |
| The system it reads from | [`../s1-maintenance/`](../s1-maintenance/) (property master, through the view `s1_property_lookup_v1`) |

## Scope in one line

Prospect email (direct, or a notification from one simulated listing portal) → extraction → deterministic checks (is it a rental inquiry, which listed unit, is the vacancy list fresh, where may a reply go, is this person already a lead) → one templated reply → lead queue with manual statuses and a 4-hour "not contacted yet" alert.

The system never scores, ranks or filters prospects, never stores personal characteristics, never sends a fact the model chose, and never replies to an address that did not write to it.

Out of scope for phase 1: WhatsApp and chat, booking viewings, applications and screening, lead scoring, suggesting other units, back-and-forth conversation by a model, CRM/PMS write-back, real portal APIs, business hours in alerts, and storing prospects' attachments.
