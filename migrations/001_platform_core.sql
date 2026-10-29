-- 001_platform_core — platform tables needed by the email-only S1 slice.
--
-- Purpose: tenants, inbound events, durable run state, step memoization,
-- idempotency keys and the append-only audit log.
-- Rollback (manual, reverse dependency order):
--   DROP TABLE audit_log, idempotency_keys, workflow_steps, workflow_runs,
--              events, integration_connections, tenant_systems, tenants CASCADE;

CREATE TABLE tenants (
  id                        TEXT PRIMARY KEY,
  name                      TEXT NOT NULL,
  slug                      TEXT NOT NULL UNIQUE,
  timezone                  TEXT NOT NULL,
  locale                    TEXT NOT NULL DEFAULT 'en',
  status                    TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active','paused','archived')),
  monthly_llm_cost_limit_usd NUMERIC(10,2),
  settings                  JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tenant_systems (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  system_key  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active'
              CHECK (status IN ('active','paused')),
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, system_key)
);

CREATE TABLE integration_connections (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL,
  credential_ref TEXT NOT NULL,
  scopes         TEXT[] NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL DEFAULT 'connected'
                 CHECK (status IN ('connected','expired','revoked','error')),
  last_ok_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

CREATE TABLE events (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source         TEXT NOT NULL,
  type           TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  external_id    TEXT,
  occurred_at    TIMESTAMPTZ,
  received_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload        JSONB NOT NULL,
  raw_payload    JSONB,
  correlation_id TEXT,
  UNIQUE (tenant_id, source, external_id)
);

CREATE INDEX events_tenant_received_idx ON events (tenant_id, received_at DESC);

CREATE TABLE workflow_runs (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  system_key     TEXT NOT NULL,
  event_id       TEXT REFERENCES events(id),
  status         TEXT NOT NULL
                 CHECK (status IN ('RECEIVED','VALIDATING','NEEDS_HUMAN','READY','EXECUTING',
                                   'RETRY_SCHEDULED','COMPLETED','REJECTED','EXPIRED','FAILED_TERMINAL')),
  attempt        INTEGER NOT NULL DEFAULT 0,
  next_retry_at  TIMESTAMPTZ,
  resume_at      TIMESTAMPTZ,
  failure_class  TEXT CHECK (failure_class IS NULL OR
                             failure_class IN ('transient','auth','validation','business_rule','permanent')),
  failure_reason TEXT,
  started_at     TIMESTAMPTZ,
  completed_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX workflow_runs_tenant_status_idx ON workflow_runs (tenant_id, status, created_at DESC);
CREATE INDEX workflow_runs_retry_idx          ON workflow_runs (status, next_retry_at);

CREATE TABLE workflow_steps (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  step_name     TEXT NOT NULL,
  attempt       INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL CHECK (status IN ('running','succeeded','failed')),
  output        JSONB,
  error_class   TEXT,
  error_message TEXT,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  duration_ms   INTEGER,
  UNIQUE (run_id, step_name, attempt)
);

CREATE TABLE idempotency_keys (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope      TEXT NOT NULL CHECK (scope IN ('event','step','external_write','hitl')),
  key        TEXT NOT NULL,
  run_id     TEXT REFERENCES workflow_runs(id),
  result_ref JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, scope, key)
);

CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type  TEXT NOT NULL CHECK (actor_type IN ('system','human')),
  actor_id    TEXT,
  action      TEXT NOT NULL,
  object_type TEXT,
  object_id   TEXT,
  before      JSONB,
  after       JSONB,
  run_id      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_tenant_created_idx ON audit_log (tenant_id, created_at DESC);
CREATE INDEX audit_log_run_idx            ON audit_log (run_id);

-- The audit log is append-only. Application code must never rewrite history,
-- so the database refuses it (context/schema.md §4.6).
CREATE OR REPLACE FUNCTION audit_log_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (attempted %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();
