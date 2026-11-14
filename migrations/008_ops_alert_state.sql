-- 008_ops_alert_state — remembers which operational alerts the operator has
-- already been emailed about (T-C6).
--
-- scripts/alerts.ts --notify runs every 15 minutes. Without memory it would
-- email the same alert four times an hour for as long as it lasts. With this
-- table it emails when an alert appears, reminds every few hours while it is
-- still active, and sends one "resolved" email when it is gone.
--
-- Alerts are about the deployment (a stale worker, an empty property master,
-- unresolved DLQ items), not about one tenant, so like worker_heartbeats this
-- table has no tenant_id.

CREATE TABLE ops_alert_state (
  code              TEXT PRIMARY KEY,
  severity          TEXT NOT NULL CHECK (severity IN ('warn', 'critical')),
  detail            TEXT NOT NULL,
  first_seen_at     TIMESTAMPTZ NOT NULL,
  last_notified_at  TIMESTAMPTZ NOT NULL,
  resolved_at       TIMESTAMPTZ
);
