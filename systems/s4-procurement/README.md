# S4 — Vendor Quotes & Purchase Orders

For one repair job already recorded in S1, staff ask up to three vendors for a price (an RFQ), wait days for the answers, compare them side by side, and send one purchase order (PO) that a person has approved. A model copies prices out of emails and PDFs; code checks them; people choose, approve and commit the money.

**Status:** scope and acceptance criteria accepted by the owner on 13 December 2026 ([ADR-0016](../../docs/adr/0016-s4-permintaan-harga-dan-po-fase-1.md)). On the same day the owner asked for the implementation to start before the S3 laptop milestone, and the email part was reviewed against the S3 results ([ADR-0018](../../docs/adr/0018-kode-s4-sebelum-milestone-s3.md)). The owner approved the implementation plan, [`docs/plans/s4-procurement-fase-1.md`](../../docs/plans/s4-procurement-fase-1.md), the same day. **Being built**; nothing is usable yet.

## Boundary with S1 and S2

| | S1 Maintenance | S2 Invoices | S4 Procurement |
|---|---|---|---|
| Question it answers | What is broken, and where? | May this bill be paid? | Who does the work, and for how much? |
| Started by | A resident's email | A vendor's invoice email | Staff, from one S1 work order |
| Produces | A work order | An invoice ready to pay | A purchase order the vendor accepted |
| Inbound address | The S1 address | `<mailbox>+invoices@…` | `<mailbox>+procurement@…`, also the `From` of S4's emails once the alias is proven |

S4 only reads the other systems, through versioned views ([ADR-0011](../../docs/adr/0011-platform-dua-sistem.md), [ADR-0017](../../docs/adr/0017-platform-sistem-keempat.md)): work orders and addresses from S1, vendor names and emails from S2. It never writes to them. After a vendor accepts, staff assign that vendor in S1 as they do today, and S4 raises an alert if the name is missing or different.

## Where things are

| What | Where |
|---|---|
| Specification (5 documents, Indonesian) | [`context/`](context/) |
| Scope, boundaries and what was rejected | [`docs/adr/0016`](../../docs/adr/0016-s4-permintaan-harga-dan-po-fase-1.md) |
| Platform changes for a fourth system | [`docs/adr/0017`](../../docs/adr/0017-platform-sistem-keempat.md) |
| Why the documents were written before S3 finished | [`docs/adr/0015`](../../docs/adr/0015-dokumen-s4-selama-fase-laptop-s3.md) |
| Why the code starts before the S3 milestone, and what the S3 results changed | [`docs/adr/0018`](../../docs/adr/0018-kode-s4-sebelum-milestone-s3.md) |
| Implementation plan | [`docs/plans/s4-procurement-fase-1.md`](../../docs/plans/s4-procurement-fase-1.md) |
| The systems it reads from | [`../s1-maintenance/`](../s1-maintenance/), [`../s2-invoices/`](../s2-invoices/) |
| Code, commands, runbook | None yet |

## Scope in one line

S1 work order without a vendor → RFQ to 1–3 vendors → one automatic reminder → replies read from email or text PDF → comparison table → a person picks and confirms the final price → approval (a second person above USD 1,000) → PO by email → staff record the vendor's answer.

## What it will not do on its own

- Send anything except the single reminder. Every other email records who pressed the button.
- Pick, rank or recommend a vendor.
- Record a price that is not written in the vendor's message, or one that is conditional or ambiguous. Those go to a person.
- Have two active POs for one work order. The database refuses it.

Out of scope for phase 1: negotiation, buying goods or stock, reading scans and photos, sending photos to vendors, PDF purchase orders and e-signatures, several jobs in one request, changing a PO after it is sent, vendor scoring and compliance checks, scheduling visits, and accounting write-back.

**Known gap:** S2 does not read PO prices yet, so an invoice higher than the approved PO is not caught automatically. That is the first candidate for phase 2.
