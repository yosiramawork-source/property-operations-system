-- 018_s4_procurement — S4, vendor quotes and purchase orders (ADR-0016, ADR-0017).
--
-- Tables as specified in systems/s4-procurement/context/schema.md. The guards
-- that matter most are constraints, not code, because two people or two
-- workers can pass the same check in code at the same moment:
--   * s4_pos_one_active: one active purchase order per work order (AC-1)
--   * s4_rfqs_one_per_work_order: one request for quotes that is not cancelled
--     per work order (AC-1)
--   * s4_purchase_orders_two_people: above the approval limit only an admin
--     with another token than the selector's approves (AC-3)
--   * s4_notifications_requested_by: every email but the automatic reminder
--     names the person who pressed the button (AC-2)
--   * s4_quotes_conditional_by_human: a conditional price is never recorded by
--     the system on its own
--   * s4_quotes_one_active: one active quote per invited vendor
--   * suffix A-C with UNIQUE (rfq_id, suffix): at most three vendors
-- S4 keeps no foreign key into s1_* or s2_* tables (ADR-0011): a work order and
-- a vendor are stored as ids plus snapshots of the contract views.
--
-- Rollback (manual): DROP TABLE s4_events, s4_notifications, then
-- ALTER TABLE s4_messages DROP COLUMN purchase_order_id, then DROP TABLE
-- s4_purchase_orders, s4_quotes, s4_message_checks, s4_extractions,
-- s4_message_documents, s4_messages, s4_rfq_vendors, s4_rfqs,
-- s4_reference_counters.

CREATE TABLE s4_reference_counters (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('rfq','po')),
  year       INTEGER NOT NULL,
  last_value INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, kind, year)
);

CREATE TABLE s4_rfqs (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference_code      TEXT NOT NULL,
  work_order_id       TEXT NOT NULL,
  request_id          TEXT NOT NULL,
  request_reference   TEXT NOT NULL,
  work_order_snapshot JSONB NOT NULL,
  property_snapshot   JSONB,
  scope_text          TEXT NOT NULL CHECK (length(scope_text) BETWEEN 20 AND 4000),
  status              TEXT NOT NULL CHECK (status IN ('draft','open','completed','cancelled')),
  deadline_at         TIMESTAMPTZ,
  opened_at           TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  cancel_reason       TEXT,
  created_by          TEXT NOT NULL,
  opened_by           TEXT,
  cancelled_by        TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference_code),
  CONSTRAINT s4_rfqs_opened CHECK (status NOT IN ('open','completed') OR (deadline_at IS NOT NULL AND opened_at IS NOT NULL AND opened_by IS NOT NULL)),
  CONSTRAINT s4_rfqs_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CONSTRAINT s4_rfqs_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT s4_rfqs_cancel_reason CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND cancelled_by IS NOT NULL))
);

CREATE UNIQUE INDEX s4_rfqs_one_per_work_order ON s4_rfqs (tenant_id, work_order_id) WHERE status <> 'cancelled';
CREATE INDEX s4_rfqs_status_idx ON s4_rfqs (tenant_id, status, deadline_at);

CREATE TABLE s4_rfq_vendors (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_id         TEXT NOT NULL REFERENCES s4_rfqs(id),
  vendor_id      TEXT NOT NULL,
  vendor_name    TEXT NOT NULL,
  vendor_email   TEXT NOT NULL CHECK (vendor_email = lower(vendor_email) AND vendor_email LIKE '%@%'),
  suffix         CHAR(1) NOT NULL CHECK (suffix IN ('A','B','C')),
  code           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('draft','sent','undeliverable','quoted','declined')),
  sent_at        TIMESTAMPTZ,
  first_reply_at TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (rfq_id, suffix),
  UNIQUE (rfq_id, vendor_id),
  UNIQUE (rfq_id, vendor_email),
  CONSTRAINT s4_rfq_vendors_sent CHECK (status NOT IN ('sent','quoted','declined') OR sent_at IS NOT NULL)
);

CREATE INDEX s4_rfq_vendors_email_idx ON s4_rfq_vendors (tenant_id, vendor_email);

CREATE TABLE s4_messages (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id             TEXT NOT NULL REFERENCES workflow_runs(id),
  event_id           TEXT REFERENCES events(id),
  source_external_id TEXT NOT NULL,
  message_id         TEXT,
  in_reply_to        TEXT,
  from_address       TEXT NOT NULL CHECK (from_address = lower(from_address)),
  subject            TEXT,
  body_text          TEXT,
  attachments_meta   JSONB NOT NULL DEFAULT '[]',
  rfq_vendor_id      TEXT REFERENCES s4_rfq_vendors(id),
  rfq_vendor_source  TEXT CHECK (rfq_vendor_source IN ('thread','code','address','human')),
  sender_verified    BOOLEAN NOT NULL DEFAULT false,
  purchase_order_id  TEXT,
  message_kind       TEXT CHECK (message_kind IN ('quote','decline','question','po_answer','other')),
  is_late            BOOLEAN NOT NULL DEFAULT false,
  status             TEXT NOT NULL CHECK (status IN ('received','needs_review','recorded','handled','dismissed')),
  review_reasons     TEXT[] NOT NULL DEFAULT '{}',
  overridden_checks  TEXT[] NOT NULL DEFAULT '{}',
  resolution         TEXT CHECK (resolution IN ('vendor_declined','vendor_question','po_answer','late_quote','not_related')),
  resolution_note    TEXT,
  decided_by         TEXT,
  received_at        TIMESTAMPTZ NOT NULL,
  processed_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_external_id),
  UNIQUE (run_id),
  CONSTRAINT s4_messages_recorded_verified CHECK (status <> 'recorded' OR (rfq_vendor_id IS NOT NULL AND sender_verified)),
  CONSTRAINT s4_messages_decided CHECK (status NOT IN ('handled','dismissed') OR (resolution IS NOT NULL AND decided_by IS NOT NULL)),
  CONSTRAINT s4_messages_processed CHECK (status = 'received' OR processed_at IS NOT NULL)
);

CREATE INDEX s4_messages_status_idx ON s4_messages (tenant_id, status, received_at DESC);
CREATE INDEX s4_messages_invitation_idx ON s4_messages (rfq_vendor_id, received_at);

CREATE TABLE s4_message_documents (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id     TEXT NOT NULL REFERENCES s4_messages(id),
  filename       TEXT,
  bytes          INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  storage_path   TEXT,
  text_status    TEXT NOT NULL CHECK (text_status IN ('ok','no_text','encrypted','corrupt','too_large','too_long')),
  page_count     INTEGER,
  extracted_text TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, sha256)
);

CREATE TABLE s4_extractions (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id           TEXT NOT NULL REFERENCES s4_messages(id),
  attempt              INTEGER NOT NULL,
  provider             TEXT NOT NULL,
  model                TEXT NOT NULL,
  prompt_version       TEXT NOT NULL,
  raw_output           JSONB,
  validated_output     JSONB,
  schema_valid         BOOLEAN NOT NULL,
  per_field_confidence JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, attempt)
);

CREATE TABLE s4_message_checks (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id    TEXT NOT NULL REFERENCES s4_messages(id),
  round         INTEGER NOT NULL CHECK (round >= 1),
  check_key     TEXT NOT NULL,
  result        TEXT NOT NULL CHECK (result IN ('pass','fail','skip')),
  review_reason TEXT,
  detail        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, round, check_key)
);

CREATE TABLE s4_quotes (
  id                        TEXT PRIMARY KEY,
  tenant_id                 TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_vendor_id             TEXT NOT NULL REFERENCES s4_rfq_vendors(id),
  message_id                TEXT NOT NULL REFERENCES s4_messages(id),
  total_minor               BIGINT NOT NULL CHECK (total_minor > 0),
  currency                  CHAR(3) NOT NULL,
  currency_assumed          BOOLEAN NOT NULL DEFAULT false,
  total_as_written          TEXT,
  total_source              TEXT NOT NULL CHECK (total_source IN ('model','human')),
  subtotal_minor            BIGINT,
  tax_minor                 BIGINT,
  tax_status                TEXT NOT NULL CHECK (tax_status IN ('included','excluded','not_stated')),
  available_from            DATE,
  available_from_as_written TEXT,
  valid_until               DATE,
  valid_until_as_written    TEXT,
  is_conditional            BOOLEAN NOT NULL DEFAULT false,
  condition_as_written      TEXT,
  is_late                   BOOLEAN NOT NULL DEFAULT false,
  status                    TEXT NOT NULL CHECK (status IN ('active','superseded','withdrawn')),
  recorded_by               TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id),
  CONSTRAINT s4_quotes_model_written CHECK (total_source <> 'model' OR total_as_written IS NOT NULL),
  CONSTRAINT s4_quotes_human_named CHECK (total_source <> 'human' OR recorded_by IS NOT NULL),
  CONSTRAINT s4_quotes_conditional_by_human CHECK (NOT is_conditional OR recorded_by IS NOT NULL)
);

CREATE UNIQUE INDEX s4_quotes_one_active ON s4_quotes (rfq_vendor_id) WHERE status = 'active';

CREATE TABLE s4_purchase_orders (
  id                      TEXT PRIMARY KEY,
  tenant_id               TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference_code          TEXT NOT NULL,
  rfq_id                  TEXT NOT NULL REFERENCES s4_rfqs(id),
  rfq_vendor_id           TEXT NOT NULL REFERENCES s4_rfq_vendors(id),
  quote_id                TEXT NOT NULL REFERENCES s4_quotes(id),
  work_order_id           TEXT NOT NULL,
  request_reference       TEXT NOT NULL,
  vendor_id               TEXT NOT NULL,
  vendor_name             TEXT NOT NULL,
  vendor_email            TEXT NOT NULL CHECK (vendor_email = lower(vendor_email)),
  vendor_names_normalized TEXT[] NOT NULL,
  scope_text              TEXT NOT NULL,
  property_snapshot       JSONB,
  amount_minor            BIGINT NOT NULL CHECK (amount_minor > 0),
  currency                CHAR(3) NOT NULL,
  tax_basis               TEXT NOT NULL CHECK (tax_basis IN ('included','not_applicable')),
  start_date              DATE,
  approval_limit_minor    BIGINT NOT NULL,
  selection_reason        TEXT,
  selection_facts         JSONB NOT NULL,
  selected_by             TEXT NOT NULL,
  selected_by_token       TEXT NOT NULL,
  selected_at             TIMESTAMPTZ NOT NULL,
  approved_by             TEXT,
  approved_by_token       TEXT,
  approved_by_role        TEXT CHECK (approved_by_role IN ('admin','coordinator')),
  approved_at             TIMESTAMPTZ,
  status                  TEXT NOT NULL CHECK (status IN ('pending_approval','approved','sent','accepted','refused','cancelled')),
  sent_at                 TIMESTAMPTZ,
  answered_at             TIMESTAMPTZ,
  answered_by             TEXT,
  answer_note             TEXT,
  cancelled_at            TIMESTAMPTZ,
  cancelled_by            TEXT,
  cancel_reason           TEXT,
  mismatch_handled_at     TIMESTAMPTZ,
  mismatch_handled_by     TEXT,
  mismatch_note           TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference_code),
  CONSTRAINT s4_purchase_orders_approved CHECK (status IN ('pending_approval','cancelled')
    OR (approved_by IS NOT NULL AND approved_by_token IS NOT NULL AND approved_by_role IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT s4_purchase_orders_two_people CHECK (approved_by_token IS NULL OR amount_minor <= approval_limit_minor
    OR (approved_by_role = 'admin' AND approved_by_token <> selected_by_token)),
  CONSTRAINT s4_purchase_orders_sent CHECK (status NOT IN ('sent','accepted','refused') OR sent_at IS NOT NULL),
  CONSTRAINT s4_purchase_orders_answered CHECK (status NOT IN ('accepted','refused') OR (answered_at IS NOT NULL AND answered_by IS NOT NULL)),
  CONSTRAINT s4_purchase_orders_cancelled CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);

CREATE UNIQUE INDEX s4_pos_one_active ON s4_purchase_orders (tenant_id, work_order_id)
  WHERE status IN ('pending_approval','approved','sent','accepted');
CREATE INDEX s4_purchase_orders_status_idx ON s4_purchase_orders (tenant_id, status, updated_at);
CREATE INDEX s4_purchase_orders_rfq_idx ON s4_purchase_orders (rfq_id);

ALTER TABLE s4_messages
  ADD CONSTRAINT s4_messages_purchase_order_fk FOREIGN KEY (purchase_order_id) REFERENCES s4_purchase_orders(id);

CREATE TABLE s4_notifications (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id            TEXT NOT NULL,
  rfq_vendor_id       TEXT NOT NULL REFERENCES s4_rfq_vendors(id),
  purchase_order_id   TEXT REFERENCES s4_purchase_orders(id),
  template_key        TEXT NOT NULL CHECK (template_key IN ('rfq_invite','rfq_reminder','po_issue','po_cancel','rfq_closed')),
  requested_by        TEXT,
  channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel = 'email'),
  to_ref              TEXT NOT NULL CHECK (to_ref = lower(to_ref)),
  status              TEXT NOT NULL CHECK (status IN ('queued','sent','delivered','failed','undeliverable')),
  provider_message_id TEXT,
  error               TEXT,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, owner_id, template_key, to_ref),
  CONSTRAINT s4_notifications_po_template CHECK ((template_key IN ('po_issue','po_cancel')) = (purchase_order_id IS NOT NULL)),
  CONSTRAINT s4_notifications_owner CHECK (owner_id = COALESCE(purchase_order_id, rfq_vendor_id)),
  CONSTRAINT s4_notifications_requested_by CHECK (template_key = 'rfq_reminder' OR requested_by IS NOT NULL)
);

CREATE UNIQUE INDEX s4_notifications_message_id ON s4_notifications (tenant_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX s4_notifications_invitation_idx ON s4_notifications (rfq_vendor_id, created_at);

CREATE TABLE s4_events (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_id            TEXT REFERENCES s4_rfqs(id),
  rfq_vendor_id     TEXT REFERENCES s4_rfq_vendors(id),
  message_id        TEXT REFERENCES s4_messages(id),
  purchase_order_id TEXT REFERENCES s4_purchase_orders(id),
  event_type        TEXT NOT NULL CHECK (event_type IN (
                      'rfq_created','rfq_opened','deadline_changed','email_sent','email_undeliverable',
                      'reminder_scheduled','reminder_skipped','message_received','message_checked','review_opened',
                      'message_decided','quote_recorded','quote_replaced','quote_withdrawn','vendor_selected',
                      'po_approved','po_held','po_answered','po_cancelled','rfq_completed','rfq_reopened',
                      'rfq_cancelled','mismatch_handled')),
  actor_type        TEXT NOT NULL CHECK (actor_type IN ('system','human')),
  actor_id          TEXT,
  reason            TEXT,
  payload           JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT s4_events_subject CHECK (rfq_id IS NOT NULL OR message_id IS NOT NULL),
  CONSTRAINT s4_events_human_named CHECK (actor_type <> 'human' OR actor_id IS NOT NULL)
);

CREATE INDEX s4_events_rfq_idx ON s4_events (rfq_id, created_at);
CREATE INDEX s4_events_po_idx ON s4_events (purchase_order_id, created_at);
CREATE INDEX s4_events_message_idx ON s4_events (message_id, created_at);
