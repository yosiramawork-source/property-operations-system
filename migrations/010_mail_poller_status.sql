-- 010_mail_poller_status — whether the mailbox is actually being read.
--
-- Found by chaos test C6 (18 November 2026, ADR-0009): with a wrong mailbox
-- password the poller logged "Command failed" every 30 seconds and no alert
-- noticed, because every alert is computed from what reached the database and
-- nothing did. A broken mailbox looked exactly like a quiet day.
--
-- One row per mailbox (not per process), updated on every poll: when it last
-- tried, when it last succeeded, and the last error. scripts/alerts.ts reports
-- `mailbox_unreachable` when the poller keeps trying but has not succeeded for
-- a while, and `poller_stale` when nobody has tried at all. Like
-- worker_heartbeats and ops_alert_state it is about the deployment, so it has
-- no tenant_id.

CREATE TABLE mail_poller_status (
  mailbox          TEXT PRIMARY KEY,
  last_attempt_at  TIMESTAMPTZ NOT NULL,
  last_success_at  TIMESTAMPTZ,
  last_error       TEXT
);
