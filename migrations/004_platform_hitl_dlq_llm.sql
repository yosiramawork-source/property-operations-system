-- 004_platform_hitl_dlq_llm — human queue, quarantine, and the cost ledger.
--
-- Rollback (manual): DROP TABLE llm_calls, dlq_items, hitl_tasks CASCADE;

CREATE TABLE hitl_tasks (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id           TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  reason           TEXT NOT NULL CHECK (reason IN ('low_confidence','threshold_exceeded',
                                                   'possible_duplicate','master_data_change','rule_conflict')),
  summary          TEXT NOT NULL,
  proposed         JSONB NOT NULL,
  decision         TEXT CHECK (decision IS NULL OR decision IN ('approve','edit','reject')),
  decision_payload JSONB,
  decided_by       TEXT,
  decided_at       TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ NOT NULL,
  channel          TEXT CHECK (channel IS NULL OR channel IN ('slack','whatsapp','web')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, reason)
);

CREATE INDEX hitl_tasks_open_idx ON hitl_tasks (tenant_id, created_at)
  WHERE decision IS NULL;

CREATE TABLE dlq_items (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id        TEXT REFERENCES workflow_runs(id),
  failure_class TEXT NOT NULL,
  payload       JSONB NOT NULL,
  reason        TEXT NOT NULL,
  replayed_at   TIMESTAMPTZ,
  replay_count  INTEGER NOT NULL DEFAULT 0,
  resolved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE llm_calls (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id        TEXT,
  step_id       TEXT,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  purpose       TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_usd      NUMERIC(10,6) NOT NULL,
  latency_ms    INTEGER,
  status        TEXT NOT NULL CHECK (status IN ('ok','error','timeout')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX llm_calls_tenant_month_idx ON llm_calls (tenant_id, created_at DESC);
