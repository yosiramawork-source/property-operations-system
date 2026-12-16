# S1 Go-Live Checklist (T-F1)

Work through this on the production server before the first client email is
processed. Every line needs **evidence** (a command and its output, a header, a
screenshot reference), not a tick. The pilot starts only when every line is done
and the sign-off at the bottom is filled in.

Status as of 14 November 2026: every technical item was **rehearsed on a laptop**
with the production compose files (Docker Desktop, fixture mail, Mailpit as the
inbox, DeepSeek-V4.1-Flash through the local gateway). Rehearsal evidence is in
`docs/reports/s1-stage2-pilot-readiness.md`. The column "On the server" is still
empty everywhere: that is the go-live work.

Legend: ✅ proven in the rehearsal or by tests · ⚠️ partly · ❌ needs the server,
the client, or you.

## A. Host, HTTPS and access

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| A1 | All services up; `api` and `db` healthy | `docker compose ... ps` | ✅ | |
| A2 | Only ports 80 and 443 reachable from outside | port scan from another network; `docker compose ... config` shows ports on `caddy` only | ✅ (compose config) | |
| A3 | Valid public certificate for `SITE_ADDRESS` | `curl -sI https://<site>/healthz` without `-k` | ⚠️ local CA only | |
| A4 | HTTP redirects to HTTPS | `curl -sI http://<site>/healthz` → 308 | ✅ | |
| A5 | An address outside `ALLOWED_IPS` gets 403 | request from a phone on mobile data | ✅ | |
| A6 | External uptime monitor watches `/healthz` and emails you | trigger: stop `caddy` for 5 min | ❌ not possible locally | |

## B. Mail

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| B1 | Mailbox credentials work (IMAP app password); the mailbox is dedicated to the system and nobody reads it in Gmail (the poller takes unread mail only) | poller log: `email.ingested`, no `poller.tick_failed` | ✅ real Gmail test account, 15 Nov (`reports/s1-real-mailbox-test.md`) | |
| B2 | SPF, DKIM and DMARC pass for `SMTP_FROM` | headers of a received reply: `spf=pass dkim=pass dmarc=pass` | ❌ | |
| B3 | A real test email gets its acknowledgement within 120 s | send from a phone; compare timestamps | ✅ real Gmail: reply 5 s after ingest, 15 Nov | |
| B4 | A reply to the acknowledgement attaches to the same request | reply from the phone; one request, two messages | ✅ real Gmail reply threaded to MR-2026-0006, 15 Nov | |
| B5 | Auto-replies open no request | send an out-of-office | ✅ fixture `05-auto-reply` skipped | |
| B6 | A bounce marks the email it is about (ADR-0019) | a request whose **From** address does not exist (S1 answers the sender and ignores Reply-To; that address must also be in `INBOUND_SENDER_ALLOWLIST` when the list is used); poller log `bounce: recorded`, alert `s1_reporter_unreachable` | ✅ live with Gmail, 16 Dec: MR-2026-0200, recorded 16 s after the reply, alert emailed | |

## C. LLM (ADR-0007)

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| C1 | The provider's terms allow business use, no training on client data, and the data location is known | written link or contract clause | ❌ | |
| C2 | The server reaches the LLM endpoint | `llm_calls` rows with `status = ok` after B3 | ✅ straight to River from inside the container (rehearsal 16 Dec) | |
| C3 | Real token prices set (`LLM_INPUT_USD_PER_MTOK`, `LLM_OUTPUT_USD_PER_MTOK`) | provider price page vs `.env.production` | ❌ defaults still in place | |
| C4 | The account's rate limit is known and above expected volume | provider dashboard | ❌ limit unknown; with River 4 of 21 calls got a 429 during a 15-email wave (16 Dec), all passed within two retries | |
| C5 | Extraction gate passes on the production configuration | `node scripts/eval.ts` exit 0, twice | ✅ twice with River, 16 Dec; repeat only if the model or provider changes | |
| C6 | The LLM API key pasted into chat on 13 November has been rotated | gateway dashboard | ❌ unconfirmed | |

## D. Data

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| D1 | Tenant created with the client's inbound address and coordinators | `npm run tenant` output; `audit_log` `tenant.created` | ✅ | |
| D2 | Property master imported with 0 failed rows | `npm run properties` output | ✅ 6/6 (example data) | |
| D3 | Retention period agreed in writing with the client | email or contract | ❌ 90 days is a proposal | |
| D4 | Tenant erasure dry run shows the expected counts | `npm run erase -- ...` without `--apply` | ✅ (tests) | |
| D5 | Daily backup runs and is copied off the server | `logs/backup.log`; the off-site copy exists | ✅ backup only, no off-site copy | |
| D6 | A restore check passes on the server | `./scripts/restore-check.sh` → "restore check passed" | ✅ 12/12 tables | |

## E. Security

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| E1 | `INTERNAL_API_TOKEN` and `POSTGRES_PASSWORD` are generated secrets | not equal to any example value; `chmod 600 .env.production` | ✅ generated | |
| E2 | Every operator has a personal token; nobody uses the bootstrap token | `api_tokens` rows, one per person | ✅ (tests) | |
| E3 | No client data in the repository | `git status` clean after the CSV import; CSV deleted | ✅ | |

## F. Operations

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| F1 | Cron schedule and log rotation installed | `crontab -l`; `/etc/logrotate.d/operator-platform` | ⚠️ commands proven by hand | |
| F2 | A deliberate alert reaches your real inbox, and its "resolved" email too | deactivate the property master for one run, then reactivate | ✅ real Gmail: CRITICAL and resolved after a real LLM outage, 15 Nov | |
| F3 | The weekly report reaches your real inbox | `weekly-report.ts` without `--dry-run` | ✅ into Mailpit | |
| F4 | Someone other than you has read the runbook and could follow §4 and §7 | their name below | ❌ | |

## G. People and the pilot

| # | Item | How to verify | Rehearsed locally | On the server (evidence) |
|---|---|---|---|---|
| G1 | The client's coordinator signed in to `/ui` with a personal token | timeline shows their name | ✅ (tests) | |
| G2 | The coordinator took one request from the queue to `closed` without your help | timeline of that request | ✅ (tests: queue → decision → assign → close) | |
| G3 | Who answers a critical alert out of hours is agreed | name and hours | ❌ | |
| G4 | Pilot acceptance criteria written and agreed with the client (ADR-0006: ≥100 real requests and ≥14 days; definition of done in the pilot plan §6) | signed document | ❌ | |

## Sign-off

| | |
|---|---|
| Server | |
| Checked by | |
| Date | |
| Pilot start date | |
| Open items accepted as risk (with reason) | |
