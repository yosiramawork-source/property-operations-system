-- 003_s1_pipeline — extraction attempts, outbound notifications, the local
-- work order (source of truth in phase 1), duplicate decisions, attachments.
--
-- Rollback (manual): DROP TABLE s1_attachments, s1_duplicate_links,
--   s1_work_orders, s1_notifications, s1_extractions CASCADE;

CREATE TABLE s1_extractions (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id          TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  attempt             INTEGER NOT NULL,
  provider            TEXT NOT NULL,
  model               TEXT NOT NULL,
  prompt_version      TEXT NOT NULL,
  raw_output          JSONB,
  validated_output    JSONB,
  schema_valid        BOOLEAN NOT NULL,
  per_field_confidence JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (request_id, attempt)
);

CREATE TABLE s1_notifications (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id          TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  template_key        TEXT NOT NULL CHECK (template_key IN ('request_ack','needs_info',
                                                            'coordinator_alert','emergency_alert')),
  channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email','whatsapp')),
  to_ref              TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('queued','sent','delivered','failed','undeliverable')),
  provider_message_id TEXT,
  error               TEXT,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Anti-spam guard (AC-7): one template per request per recipient, ever.
  UNIQUE (tenant_id, request_id, template_key, to_ref),
  UNIQUE (tenant_id, provider_message_id)
);

CREATE INDEX s1_notifications_request_idx ON s1_notifications (request_id, created_at);

CREATE TABLE s1_work_orders (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id         TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  status             TEXT NOT NULL DEFAULT 'created'
                     CHECK (status IN ('created','assigned','in_progress','completed','cancelled')),
  assignee_type      TEXT CHECK (assignee_type IS NULL OR
                                 assignee_type IN ('vendor','technician','internal')),
  assignee_ref       TEXT,
  scheduled_for      TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ,
  completion_note    TEXT,
  external_provider  TEXT,
  external_id        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (request_id)
);

CREATE INDEX s1_work_orders_status_idx ON s1_work_orders (tenant_id, status, scheduled_for);

CREATE TABLE s1_duplicate_links (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id   TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  candidate_id TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  score        NUMERIC(4,3) NOT NULL,
  decision     TEXT NOT NULL CHECK (decision IN ('merged','separate')),
  decided_by   TEXT NOT NULL,
  decided_at   TIMESTAMPTZ NOT NULL,
  UNIQUE (request_id, candidate_id),
  CONSTRAINT s1_duplicate_links_no_self CHECK (request_id <> candidate_id)
);

CREATE TABLE s1_attachments (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id        TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('image','pdf','audio','other')),
  storage_ref       TEXT NOT NULL,
  mime_type         TEXT,
  bytes             INTEGER,
  checksum_sha256   TEXT,
  provider_media_id TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, checksum_sha256)
);
