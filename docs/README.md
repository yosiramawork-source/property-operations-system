# Documentation

Entry point for anyone reading this repository — recruiter, reviewer, or future session. Written in English so the evidence is legible outside Indonesia; the detailed specifications are in Indonesian by choice (see [Language policy](#language-policy)).

## Status

**Phase 1a (email only) is implemented and verified locally.** No client deployment, no production traffic.

| Check | Result |
|---|---|
| Typecheck (`tsc --noEmit`) | clean |
| Tests (`npm test`) | 375 passing, 0 failing, against real PostgreSQL 16 (13 Dec 2026, platform and S1–S3) |
| Migrations | 15, forward-only |
| Code | 207 TypeScript files, ~22,700 lines in `src/` |
| Commits | Full history in git; no batch is waiting in a script |

## Start here

| If you want to know… | Read |
|---|---|
| What this project is and why it exists | [`../README.md`](../README.md) |
| The architecture in one page | [`architecture-overview.md`](architecture-overview.md) |
| The decisions and the alternatives rejected | [`decisions-summary.md`](decisions-summary.md) |
| Full decision records (Indonesian) | [`adr/`](adr/) |
| What was actually built, with evidence and gaps | [`reports/s1-email-fase-1a.md`](reports/s1-email-fase-1a.md) |
| How to operate and recover it | [`runbooks/s1-email-operations.md`](runbooks/s1-email-operations.md) |
| What must be proven on the server before real use | [S1](runbooks/s1-go-live-checklist.md), [S2](runbooks/s2-go-live-checklist.md), [S3](runbooks/s3-go-live-checklist.md), [S4](runbooks/s4-go-live-checklist.md) |
| How work is done in this repo | [`working-agreements.md`](working-agreements.md) |
| The detailed specification of S1 (Indonesian) | [`../systems/s1-maintenance/context/`](../systems/s1-maintenance/context/) |
| The specification of S2, invoice matching (Indonesian; built, laptop resilience phase passed with conditions, approved 20 Nov 2026) | [`../systems/s2-invoices/context/`](../systems/s2-invoices/context/) |
| The specification of S3, leasing leads from prospective tenants (Indonesian; built 12 Dec 2026, laptop resilience phase passed with conditions, approved 14 Dec 2026: [report](reports/s3-laptop-resilience.md)) | [`../systems/s3-leasing/context/`](../systems/s3-leasing/context/) |
| The specification of S4, vendor quotes and purchase orders (Indonesian; scope accepted 13 Dec 2026, being built; plan approved 13 Dec 2026) | [`../systems/s4-procurement/context/`](../systems/s4-procurement/context/) |
| Platform-level specification (Indonesian) | [`../context/`](../context/) |

## Language policy

Three layers, split by function rather than by time:

| Layer | Language | Why |
|---|---|---|
| Working specifications, plans, reports, runbooks | Indonesian | Written to be understood quickly by the person building and operating the system |
| Entry documents — root README, this file, architecture overview, decision summary | English | Written for readers outside Indonesia |
| Commit messages, identifiers, code comments | English | Permanent, and read by anyone opening the code |

The Indonesian documents are the source of truth for detail. The English documents are the door into them. If the two ever disagree, the Indonesian document is correct and the English summary is the bug.

## Repository state

- **History is complete.** Phase 1a, the hardening batch (identity, retention, erasure, heartbeat) and two rounds of fixes from a repository review (13 November 2026) are all committed on `main`.
- **No CI.** Tests must be run manually; a push cannot be verified automatically.
- **No license.** Until one is added, all rights are reserved.
- **No server deployment yet.** The production stack (`docker-compose.prod.yml`), HTTPS, backups, alerts and the weekly report are built and were rehearsed on a laptop; the go-live checklist lists what only a server can prove.

These are listed here rather than hidden because a repository is judged by what it admits, not by what it claims.
