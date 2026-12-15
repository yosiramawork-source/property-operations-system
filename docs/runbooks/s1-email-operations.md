# S1 Email Operations Runbook (phase 1a)

System: `s1-maintenance`, email channel only.
Audience: the person on call, who may not have read the code.

Keep this file in English on purpose: operational procedures are shared with
contractors and clients (`docs/working-agreements.md` §6).

---

## 1. What the system consists of

| Process | Command | Job |
|---|---|---|
| Poller | `node scripts/poll-email.ts` | Pulls unseen mail, filters, writes `events` + `workflow_runs`, then marks settled mail `\Seen` |
| Worker | `node scripts/worker.ts` | Claims runs, executes steps, retries, quarantines |
| HTTP | `node scripts/serve.ts` | Internal coordinator API on `INTERNAL_API_PORT` |
| Alerts | `node scripts/alerts.ts` | One-shot check; cron/Task Scheduler runs it |
| Migrations | `npm run db:migrate` | Forward-only, safe to re-run |

All three long-running processes are safe to restart. Nothing is held only in
memory: a run resumes from `workflow_steps`.

## 2. Health checks

```bash
curl -s localhost:8787/healthz
curl -s -H "authorization: Bearer $INTERNAL_API_TOKEN" localhost:8787/internal/kpi
node scripts/alerts.ts        # exit code 1 = at least one critical alert
```

Database view of the queue:

```sql
SELECT status, count(*) FROM workflow_runs GROUP BY status ORDER BY 1;
SELECT status, count(*) FROM s1_requests GROUP BY status ORDER BY 1;
SELECT count(*) FROM hitl_tasks WHERE decision IS NULL AND decided_at IS NULL;
```

## 3. Coordinator tasks

### 3.0 The pages (normal way of working, ADR-0008)

Open `https://<host>/ui` (locally `http://localhost:8787/ui`) and sign in with your
**personal** operator token (`npm run token`, below). The shared bootstrap token is
refused on the pages.

- **Queue** shows decisions waiting for a person (emergencies first) and the latest
  requests, with a status filter.
- **A request** shows the message, what the model extracted, the work order, the
  timeline and every message sent. The forms on that page approve, edit or reject a
  decision, assign the work, and close it.
- "Approve as proposed" ignores the edit fields. "Apply my changes" sends only the
  fields you set. "Reject" ends the request.
- A request without a property cannot be approved or changed until you choose the
  property: the page answers "choose a property first", because the next step is a
  work order and it needs a location. Rejecting is always possible.
- A decision can also come from the reporter's reply (the reply run). The queue
  links it to its request like any other.
- A `property_manager` token can read everything and change nothing.
- The session lasts 8 hours. Log out on a shared computer. Revoking a token ends
  its session immediately.
- The pages need HTTPS outside `localhost`, because the cookie is `Secure`.

The `curl` recipes below remain for scripts and for when the pages are unavailable.

### 3.1 curl recipes

Two kinds of credential exist:

- `INTERNAL_API_TOKEN` from `.env` — bootstrap credential for local work. Treat it as yours alone.
  The value shipped in `.env.example` is refused at startup when `MAIL_MODE=imap`; set a real secret
  before connecting a client mailbox.
- Per-operator tokens — create with:

```bash
npm run token -- --label "Andi" --role coordinator
npm run token -- --label "Sari" --role property_manager
```

The token is printed **once**; only its hash is stored. Revoke it with:

```sql
UPDATE api_tokens SET revoked_at = now() WHERE label = 'Andi';
```

Roles: `coordinator` and `admin` can assign, close, and decide exceptions; `property_manager` is read-only.

Set once per shell:

```bash
export API=http://localhost:8787
export AUTH="authorization: Bearer $OPERATOR_TOKEN"
```

See the exception queue:

```bash
curl -s -H "$AUTH" "$API/internal/hitl" | jq
```

Read one request with its full trail:

```bash
curl -s -H "$AUTH" "$API/internal/requests/<REQUEST_ID>" | jq
```

Approve / edit / reject:

```bash
curl -s -X POST -H "$AUTH" -H 'content-type: application/json' \
  -d '{"decision":"approve"}' \
  "$API/internal/hitl/<TASK_ID>/decision"

curl -s -X POST -H "$AUTH" -H 'content-type: application/json' \
  -d '{"decision":"edit","payload":{"property_id":"s1prp_...","unit_reference":"4B"}}' \
  "$API/internal/hitl/<TASK_ID>/decision"

curl -s -X POST -H "$AUTH" -H 'content-type: application/json' \
  -d '{"decision":"reject","payload":{"reason":"not maintenance"}}' \
  "$API/internal/hitl/<TASK_ID>/decision"
```

The operator identity is taken from the token, never from a `decidedBy` field or an `x-operator` header.

After an approve/edit, the worker picks the run up on its next tick (default 2 s).

Assign and close:

```bash
curl -s -X POST -H "$AUTH" -H 'content-type: application/json' \
  -d '{"assigneeType":"vendor","assigneeRef":"Bright Plumbing"}' \
  "$API/internal/requests/<REQUEST_ID>/assign"

curl -s -X POST -H "$AUTH" -H 'content-type: application/json' \
  -d '{"completionNote":"Replaced washer, verified no leak."}' \
  "$API/internal/requests/<REQUEST_ID>/close"
```

A HITL decision is checked before it is recorded. `400 invalid_body` means nothing was decided and
the task is still open: `issue_category` and `urgency` must be one of the known values,
`property_id` must exist, and `merge_into` must be one of the duplicate candidates shown in the
task's `proposed.duplicates`.

`403 wrong_tenant` means the token belongs to a different tenant than this deployment serves.

Close works from `assigned`, `in_progress` or `resolved`. There is no endpoint for `in_progress` in phase 1a, so an assigned request is closed directly.

If one message cannot be ingested, the poller logs `email.ingest_failed` with its `message_id`, keeps processing the rest, and offers that message again on the next tick. A message that cannot be parsed at all is logged once per poller process as `imap.message_unreadable`.

## 4. Incident playbook

### 4.1 Mailbox authentication fails
Symptom: poller logs `poller.tick_failed` with `AUTH`/`authentication`.
1. Confirm the app password / OAuth token on the host.
2. Update `.env`, restart the poller.
3. No data is lost: the poller marks mail `\Seen` only after ingest, so whatever arrived during the outage is still unseen and is picked up after the restart.

### 4.2 Mailbox grows without being processed
Symptom: `events` count flat, mailbox count rising.
1. Check the poller is running and pointed at the right mailbox (`MAIL_MODE`, `IMAP_*`).
2. Run a manual tick: stop the poller, run `node scripts/poll-email.ts`, watch the log.
3. Repeated fetches are expected and harmless: ingest deduplicates on `Message-ID`.

### 4.3 Master property list is empty
Symptom: alert `master_property_empty`; every request ends `needs_info`.
1. Load the client's property/unit export with `npm run properties` (§5.3).
2. Requests already parked in `needs_info` are not retried automatically; decide per request
   whether to reopen (`status = 'new'`) or let the reporter reply.

### 4.4 HITL queue is piling up
Symptom: alert `hitl_backlog`.
1. `GET /internal/hitl`; work oldest first.
2. If the queue is full of the same reason, the fix is a threshold change in
   `tenant_systems.config`, not faster clicking. Record the change.

### 4.5 SMTP is rejecting mail
Symptom: `s1_notifications.status = 'failed'`, alert `notification_failure_rate`.
- `failed` means transient; the worker retries after 30 s, 1, 2, 5 and 10 minutes (§4.6).
- `undeliverable` (550/551/553) means the address is wrong; fix the contact, then
  re-send manually:

```sql
UPDATE s1_notifications SET status = 'queued', error = NULL WHERE id = 's1ntf_...';
-- then touch the request so the notify step can run again
```

#### An email bounced (alerts `s1_office_unreachable`, `s1_reporter_unreachable`)
Gmail accepts an email to a mistyped address and returns it later. Since 15 December 2026 the
poller reads that report and marks the email it is about `undeliverable` (ADR-0019); the
request's timeline shows `email_bounced`.
- `s1_office_unreachable` (critical): a coordinator did not get our email. Open the named
  requests now, then correct `COORDINATOR_EMAILS`. It stays on for 24 hours.
- `s1_reporter_unreachable` (warn): the tenant did not get our answer. Call them. It clears
  once the request is assigned.
- The poller log line `email.ingested` carries `bounce`: `recorded`, `already_recorded`,
  `not_final` (the server is still trying; nothing changed) or `unmatched`. `bounce_detail`
  says why an unmatched one was ignored; look for "Mail Delivery Subsystem" in the mailbox.

### 4.6 LLM provider is down
Symptom: runs in `RETRY_SCHEDULED`, `workflow_steps.error_class = 'transient'`.
- Nothing to do for the first 18 minutes: retries after 30 s, 1, 2, 5 and 10 minutes
  (`RETRY_DELAYS_MS`, ADR-0019). The same schedule covers a network outage.
- After the fifth retry fails the run becomes `FAILED_TERMINAL` and a row lands in `dlq_items`.
- Replay after recovery:

```bash
npm run dlq                                                   # what still needs a person
npm run dlq -- replay <run_id|all> --actor you@example.com    # run it again after the fix
npm run dlq -- close <run_id> --actor you@example.com --reason "why"   # never run it again
```

A replayed run gets all five retries again, so replaying while the provider is still
down is safe. Each replay and close is written to `audit_log` with the actor, and `npm run dlq` closes
the items of replayed runs that have finished. The same by hand, if the script cannot run:

```sql
UPDATE workflow_runs SET status = 'READY', attempt = 0, failure_class = NULL, failure_reason = NULL,
       next_retry_at = NULL WHERE id = 'run_...';
UPDATE dlq_items SET replayed_at = now(), replay_count = replay_count + 1 WHERE run_id = 'run_...';
```

While a row sits in `dlq_items` with neither `replayed_at` nor `resolved_at`, `scripts/alerts.ts`
reports `dlq_unresolved` as critical. If the run should not be replayed, close the item instead
(`npm run dlq -- close`, or by hand):

```sql
UPDATE dlq_items SET resolved_at = now() WHERE run_id = 'run_...';
```

A database blip inside a step (dropped connection, statement timeout, deadlock) is treated as
transient and retried on the same schedule; it no longer goes straight to the DLQ.

### 4.7 Worker died
Runs stuck in `EXECUTING` are reclaimable after 2 minutes by design: start the
worker again and it will pick them up.

### 4.8 Duplicate suspicion
```sql
SELECT request_id, candidate_id, score, decision, decided_by
  FROM s1_duplicate_links ORDER BY decided_at DESC LIMIT 20;
```
Merging is never automatic. If two live requests describe the same problem, the
coordinator decides via HITL, not SQL.

### 4.9 Work is waiting and the worker looks dead (alert `worker_stale`)
Symptom: runs in `RECEIVED`/`READY` older than two minutes, and no heartbeat in the last five.

```sql
SELECT * FROM worker_heartbeats ORDER BY last_seen_at DESC;
SELECT status, count(*) FROM workflow_runs GROUP BY status;
```
Restart the worker and confirm the alert clears on the next `scripts/alerts.ts` run. If the worker is alive but not claiming, check the tenant is `active` and the run's `next_retry_at` is in the past.

### 4.10 `429 rate_limited`
The limiter is per API process and per token: 120 requests per minute by default
(`createServer(..., { rateLimit })`). A coordinator who hits it is usually a
script in a loop, not a person. Honour `Retry-After` before retrying; do not
raise the limit to make a runaway script pass.

## 5. Data handling

- `events.raw_payload` retention: 90 days (proposal, must be agreed with the client).
- Attachments live under `ATTACHMENT_DIR/<tenant>/<sha256>`; the database stores only the reference.
- Logs redact emails and phone numbers; `raw_payload` is never sent to the LLM.
- No client data in this repository, ever (`context/rules.md` §5.6).

### 5.1 Enforcing retention

```bash
npm run retention                        # dry run: reports counts, deletes nothing
npm run retention -- --apply             # nulls raw_payload past RETENTION_RAW_PAYLOAD_DAYS
npm run retention -- --apply --attachments  # also removes old attachment files and rows
```

Run it daily from cron. A dry run is the default because deleting data should
never be the accidental result of a typo. Event rows survive; only their payload
is nulled, so the audit trail keeps its shape. A stored file that another request,
S2 or S4 still points to is kept (`filesKeptShared`); the last one to let go deletes it.

### 5.2 Erasing a tenant on request

```bash
npm run erase -- --tenant tnt_x --confirm tnt_x --actor "you@example.com"          # dry run
npm run erase -- --tenant tnt_x --confirm tnt_x --actor "you@example.com" --apply  # erase
```

This deletes every row for that tenant, its attachment directory, and writes one
`erasure_log` row (which has no FK, so it survives). Counts per table are stored
in that row: that is the proof handed to the client, not a promise.

### 5.3 Importing the property master from CSV

```bash
npm run properties -- client-units.csv                                       # dry run: checks and counts
npm run properties -- client-units.csv --apply --actor "you@example.com"     # import
npm run properties -- client-units.csv --tenant tnt_x --apply --actor "you@example.com"
```

Columns (header row required, any order): `label` and `address` are required,
`unit` and `aliases` are optional; aliases are separated by `;`. See
`fixtures/properties-example.csv`. Quote a field that contains a comma.

- A bad row (empty label or address, wrong number of fields, a unit or label
  that is too long, the same label and unit twice in one file) is reported with
  its line number and skipped. The other rows are still imported, and the script
  exits with code 1 so the bad rows are not missed.
- Rows are keyed by tenant + label + unit. Importing the same file again changes
  nothing; a corrected address or alias list updates the existing row. A row
  that was deactivated is reactivated.
- The import never deletes or deactivates a property that is missing from the
  file. Do that by hand, on purpose.
- Labels are matched exactly in the database. "Harbour View" and "harbour view"
  in two different imports become two rows; keep the client's spelling consistent.
- Every applied import writes one `audit_log` row (`s1.properties.imported`) with
  the actor and the counts. The client file itself is client data: keep it out
  of this repository (`context/rules.md` §5.6).

### 5.4 Backups and restore

`scripts/backup.sh` (daily from cron, §7.4) writes a `pg_dump`, an attachments
archive and a checksum file into `backups/`, and deletes sets older than 14 days.
**Copy `backups/` off the server** (another machine or object storage): a backup
on the same disk does not survive that disk.

`scripts/restore-check.sh` (weekly from cron) restores the newest dump into a
scratch database `restore_check`, compares the row counts of 12 core tables with
the live database, checks the attachment archive, and drops the scratch database.
It exits 1 on a checksum mismatch, a restore error, or a table that lost rows.

Full recovery after losing the database:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production stop api worker poller
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db \
  psql -U operator -d postgres -c 'DROP DATABASE operator_platform' -c 'CREATE DATABASE operator_platform'
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db \
  pg_restore -U operator -d operator_platform --no-owner < backups/db-<stamp>.dump
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm --no-deps -T api \
  sh -c 'rm -rf /data/attachments/* && tar -xzf - -C /data' < backups/attachments-<stamp>.tar.gz
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

Messages that arrived after the backup are still in the mailbox; the poller
ingests them again and `Message-ID` deduplication keeps that safe.

## 6. Weekly checks

`scripts/weekly-report.ts` emails these numbers every Monday (§7.4); run it by
hand with `--dry-run` to print without sending. The queries below remain for
digging into one number.

```sql
-- first response distribution
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - opened_at))) AS p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_response_at - opened_at))) AS p95
  FROM s1_requests WHERE first_response_at IS NOT NULL;

-- LLM spend this month
SELECT sum(cost_usd) FROM llm_calls WHERE created_at >= date_trunc('month', now());
```

`cost_usd` is computed from `LLM_INPUT_USD_PER_MTOK` / `LLM_OUTPUT_USD_PER_MTOK`, and the monthly
budget is enforced against it. The defaults are gpt-4o-mini prices: when `LLM_MODEL` changes, change
both, or the spend recorded here (and the budget) will be wrong.

Report the six metrics in `systems/s1-maintenance/context/prd.md` §7. Numbers, not narrative.

## 7. Deployment (T-C1 to T-C6, ADR-0006)

One host runs everything for one tenant: `db`, `migrate` (runs once per start),
`api`, `worker`, `poller`, and `caddy` (the only service with open ports).

### 7.1 First install on a new server

1. Install Docker Engine with the compose plugin. Point the DNS name for
   `SITE_ADDRESS` at the server; open ports 80 and 443 only.
2. Put the repository in `/opt/operator-platform` and create the env file:
   ```bash
   cp .env.production.example .env.production && chmod 600 .env.production
   ```
   Fill every value. Generate `POSTGRES_PASSWORD` and `INTERNAL_API_TOKEN`
   (`openssl rand -base64 32`). Never reuse a value from an example file.
3. Start, then check that every service is up and `api` is healthy:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
   docker compose -f docker-compose.prod.yml --env-file .env.production ps
   curl -s https://<SITE_ADDRESS>/healthz      # from an allowed IP: {"ok":true}
   ```
4. Create the tenant, load the property master, issue operator tokens:
   ```bash
   DC="docker compose -f docker-compose.prod.yml --env-file .env.production"
   $DC run --rm --no-deps -T api node scripts/create-tenant.ts --name "Client Pty Ltd" --slug client \
     --timezone Australia/Sydney --queue-url https://<SITE_ADDRESS>/ui --actor you@example.com
   $DC run --rm --no-deps -T -v "$PWD/import:/app/import:ro" api \
     node scripts/import-properties.ts import/units.csv --apply --actor you@example.com
   $DC run --rm --no-deps -T api node scripts/create-token.ts --label "Andi" --role coordinator
   ```
   Keep the client's CSV in `import/` on the server only, and delete it after the import.
5. Install the schedule and log rotation (§7.4), then work through
   `docs/runbooks/s1-go-live-checklist.md`.

### 7.2 Updating

```bash
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

`migrate` applies new migrations before the app services start. Migrations are
forward-only: to roll back code, check out the previous commit and rebuild; never
roll back a migration by hand. Take a backup (`./scripts/backup.sh`) before an
update that adds a migration.

### 7.3 Reaching the pages and the API

Only Caddy listens publicly. It serves HTTPS for `SITE_ADDRESS` (certificate
obtained automatically) and answers 403 to any address outside `ALLOWED_IPS`.
Coordinators open `https://<SITE_ADDRESS>/ui`. To check the API from the server
itself: `docker compose ... exec -T api wget -qO- http://127.0.0.1:8787/healthz`.

### 7.4 Scheduled jobs

`deploy/crontab.example` holds the schedule: alerts every 15 minutes (with
email), backup daily, retention daily, restore check weekly, weekly report on
Monday. Install it with `crontab deploy/crontab.example`, and the log rotation
with `sudo cp deploy/logrotate.conf /etc/logrotate.d/operator-platform`.
Container logs are rotated by Docker (5 x 10 MB per container).

What the alert job cannot see: the host itself being down, or the database
being unreachable (the job fails instead of emailing). Watch
`https://<SITE_ADDRESS>/healthz` from an external uptime monitor that emails you.

### 7.5 Rehearsing on a laptop

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file <local env file> up -d --build
```

`docker-compose.local.yml` adds Mailpit (every email lands at
http://localhost:8025 instead of reaching anyone), publishes the API on
127.0.0.1:18787, and feeds the poller the fixture emails. Use
`SITE_ADDRESS=localhost`, `ALLOWED_IPS=private_ranges`, `HTTP_PORT=8080`,
`HTTPS_PORT=8443`, `MAIL_MODE=fixture`, `SMTP_HOST=mailpit`, `SMTP_PORT=1025`,
and `LLM_BASE_URL=http://host.docker.internal:20128/v1` for a gateway on the laptop.

## 8. Laptop resilience testing (ADR-0009)

While there is no real user, each system is first proven on the laptop under load
and under failure, before any VPS exists:

- at least 100 requests, sent in waves (§8.1), plus at least one hand-written
  email per session;
- every experiment in the chaos catalogue (§8.2), at least once;
- one continuous 24 to 72 hour run (§8.3);
- the production rehearsal (§7.5), including backup and restore;
- a written report, `docs/reports/<system>-laptop-resilience.md`, and a milestone
  decision.

There is no minimum number of days; expect about a week per system. The steady,
realistic daily pilot comes later, on the VPS (§8.4). Everything these tests
produce is labelled as simulation, never as client use.

### 8.1 A session with a wave of email

```bash
npm run session                                   # Docker, database, migrations, checks, then poller + worker + pages
npm run simulate -- send --count 30 --delay 10    # in a second terminal: a wave of 30 tenant emails, 10 s apart
npm run simulate -- reply                         # later: tenants answer "A few details we still need"
npm run simulate -- report                        # expected vs actual, and the count towards 100
```

Work the queue at http://localhost:8787/ui as the coordinator while the wave
arrives: decide, assign, close. About one request in five lands in the queue.
Write at least one email by hand each session as well: the simulator is a guess
at tenant behaviour, and hand-written mail is where it is wrong. Stop the session
with Ctrl+C.

Gmail sets the limits, not the system:

- At most about **30 emails per wave**, at least **10 seconds apart**, and about
  **100 requests a day**. The operator account also sends two or three emails per
  request (the confirmation, the coordinator notice), and Gmail can lock an
  account whose sending jumps suddenly.
- Larger load tests need a local mail server instead of Gmail. It does not exist
  yet; build it only when a test needs it.

For each wave note how long it takes until the queue is empty and nothing is
waiting in the worker, and whether the report's agreement rate holds up.

- Tenants write from a second test Gmail account (`SIM_TENANT_EMAIL`,
  `SIM_TENANT_PASSWORD`), never from a personal or client address.
- If the operator mailbox is an older account that also gets other mail, set
  `INBOUND_SENDER_ALLOWLIST` to the tenant account (and your own address for
  hand-written mail). Every other sender is skipped (`sender_not_allowed` in the
  poller log) and never stored, sent to the LLM or answered. Mark old unread mail
  as read first: the poller only fetches unread mail, and an allowlist keeps the
  rest out but does not tidy the inbox. `npm run session` prints the list it uses.
- `logs/simulation.jsonl` records every simulated email with what was expected;
  `--seed` replays the same batch.
- The report's "Disagreements" list is the work: for each line decide whether the
  system or the expectation is wrong, and fix the one that is.

### 8.2 Chaos catalogue (each experiment at least once per system)

Each experiment breaks one thing on purpose while email is flowing. "Must hold" is
the claim being tested. When it does not hold, that is a finding, not a failed
session: write it down, fix it (or decide in writing to defer it), and run the
experiment again.

| # | Break | How | Must hold |
|---|---|---|---|
| C1 | LLM down | stop the gateway, send 2 emails, wait 25 minutes (the retries take about 18, plus the calls), start it, replay the DLQ (§4.6) | retries, DLQ, a CRITICAL alert email, nothing lost |
| C2 | Worker stopped mid-run | Ctrl+C the session while a wave is arriving, start it again; once more by closing the terminal window instead (a hard stop) | runs resume; no step is repeated; no tenant gets a reply twice; no duplicate work order |
| C3 | Database restart | `docker restart operator-platform-db` during a wave | poller and worker log errors, then carry on; nothing lost |
| C4 | Database down for 5 minutes | `docker stop operator-platform-db`, wait 5 minutes, `docker start operator-platform-db` | as C3; email that arrived meanwhile is picked up afterwards |
| C5 | Internet down | turn Wi-Fi off for 5 minutes while emails are waiting | errors while offline; afterwards everything is processed exactly once |
| C6 | Mailbox login fails | put a wrong `IMAP_PASSWORD` in `.env`, restart the session, send 2 emails; restore it and restart | the failure is visible within 15 minutes; after the fix both emails are processed. There is no alert yet for a poller that cannot log in: expect this to be a finding |
| C7 | Outgoing mail fails | put a wrong `SMTP_PASSWORD` in `.env`, restart, send 2 emails; restore, restart, replay the DLQ | notify retries, then the DLQ; the alert shows in the session log (it cannot be emailed while SMTP is down); after the replay each tenant has exactly one confirmation |
| C8 | Same message again | `npm run simulate -- send --count 3 --seed <a seed from logs/simulation.jsonl>` | same Message-IDs: nothing new appears in `/ui` |
| C9 | Same text, three emails | send one email by hand three times within a minute (copy and paste, three sends) | one request; the other two are recognised as duplicates; no three work orders |
| C10 | Auto-reply loop | turn on the Gmail vacation responder on the tenant account, send a wave of 3, turn it off | the tenant's auto-replies are skipped (`auto_submitted`); no ping-pong |
| C11 | Odd emails | by hand: empty body; only a photo; an attachment over 10 MB; HTML only; a long thread with quoted history; English and Indonesian mixed | every one becomes a request or a question to the tenant; an attachment over `MAX_ATTACHMENT_BYTES` is named in the timeline but not stored; nothing crashes |
| C12 | Laptop sleeps or restarts | close the lid for 10 minutes during a wave; once, restart Windows mid-wave and run `npm run session` again | work continues where it stopped; nothing lost or repeated |
| C13 | Mailbox read by a person | open a new tenant email in Gmail before the poller sees it | it is missed: confirms why the mailbox must be dedicated |

Record each run in the report: date, what was broken, what happened, held or
not, and the fix or decision.

### 8.3 Continuous run (once per system)

Turn sleep off and leave `npm run session` running for 24 to 72 hours, with one
email about every 30 minutes:

```bash
npm run simulate -- send --count 48 --delay 1800   # 48 emails over about 24 hours
```

Do not watch it at night: the point is what happens when nobody does. The
session checks alerts every 15 minutes and emails `OPS_ALERT_EMAILS`, like the
server's cron. This is the only way the 24-hour HITL expiry, reminders for alerts
that stay active, and alerts while nobody watches get exercised before a server
exists. Afterwards check that queue items older than 24 hours expired as designed
and that every alert email that should have arrived did.

Backups and retention are not scheduled by the session: they run against the
production stack. Drill them in the production rehearsal (§7.5) with
`scripts/backup.sh` and `scripts/restore-check.sh`.

### 8.4 Later: the steady pilot on the VPS

When every planned system has finished its laptop tests, or a real user appears,
the VPS is rented (ADR-0009). Each system then runs a steady simulated pilot there
for at least 14 days, with a realistic daily volume and the weekly report. Its
details (volume per day, schedule, who writes the hand-written emails) are set
when the VPS is rented.
