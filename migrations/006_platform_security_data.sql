-- 006_platform_security_data — operator identity, erasure log, worker heartbeat.
--
-- Purpose:
--   api_tokens        per-operator credentials so audit_log.actor_id comes from a
--                     token, not from a forgeable header (D1, D2).
--   erasure_log       proof that a tenant's data was deleted after the tenant row
--                     is gone; deliberately has no FK to tenants (D3, D4).
--   worker_heartbeats liveness signal for alert layer 3 (C5).
--
-- Rollback (manual): DROP TABLE worker_heartbeats, erasure_log, api_tokens CASCADE;

CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('admin','coordinator','property_manager')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);

CREATE INDEX api_tokens_tenant_idx ON api_tokens (tenant_id, created_at DESC);

CREATE TABLE erasure_log (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  actor      TEXT NOT NULL,
  erased_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  counts     JSONB NOT NULL
);

CREATE TABLE worker_heartbeats (
  worker_id    TEXT PRIMARY KEY,
  last_seen_at TIMESTAMPTZ NOT NULL,
  note         TEXT
);
