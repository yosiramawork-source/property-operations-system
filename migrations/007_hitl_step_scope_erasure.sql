-- 007_hitl_step_scope_erasure — two fixes found in the repository review.
--
-- 1. hitl_tasks: a task now records which step asked for the human. The old
--    UNIQUE (run_id, reason) had two failure modes: a decision taken for one
--    step was read as the answer to a later step of the same run, and a run
--    that needed a human twice for the same reason got no second task and sat
--    in NEEDS_HUMAN with nothing in the queue. The invariant that matters is
--    "at most one OPEN task per run"; decided tasks are history.
--    Tasks created before this migration keep step_name NULL.
--
-- 2. audit_log: stays append-only, with one exception. Tenant erasure
--    (src/platform/state/erasure.ts) deletes through the cascade from
--    `tenants`, which the delete trigger rejected, so erasure could never
--    succeed for a tenant that had run anything. Deletes are now allowed only
--    inside a transaction that names the tenant being erased.
--
-- Rollback (manual):
--   DROP INDEX hitl_tasks_one_open_per_run, hitl_tasks_run_step_idx;
--   ALTER TABLE hitl_tasks DROP COLUMN step_name;
--   ALTER TABLE hitl_tasks ADD CONSTRAINT hitl_tasks_run_id_reason_key UNIQUE (run_id, reason);
--   and restore audit_log_reject_mutation() from 001_platform_core.sql.

ALTER TABLE hitl_tasks ADD COLUMN step_name TEXT;

ALTER TABLE hitl_tasks DROP CONSTRAINT hitl_tasks_run_id_reason_key;

CREATE UNIQUE INDEX hitl_tasks_one_open_per_run ON hitl_tasks (run_id)
  WHERE decision IS NULL AND decided_at IS NULL;

CREATE INDEX hitl_tasks_run_step_idx ON hitl_tasks (run_id, step_name, created_at DESC);

CREATE OR REPLACE FUNCTION audit_log_reject_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.erasing_tenant', true) = OLD.tenant_id THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;
