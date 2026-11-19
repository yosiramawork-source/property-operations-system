-- 013_s2_invoices — S2, invoice capture and work-order matching (ADR-0010).
--
-- Tables as specified in systems/s2-invoices/context/schema.md. The guards
-- that matter most are constraints, not code, because two workers can pass
-- the same check in code at the same moment:
--   * s2_invoices_one_payable: one vendor + invoice number is payable once (AC-1)
--   * s2_invoice_matches_one_per_work_order: one active invoice per work order (AC-3)
--   * s2_invoices_payable_complete: nothing is payable without the fields a
--     payment needs
-- S2 keeps no foreign key into s1_* tables (ADR-0011): a work order is stored
-- as its id plus a snapshot of s1_work_order_lookup_v1 at match time.
--
-- Rollback (manual): DROP TABLE s2_invoice_events, s2_invoice_matches,
-- s2_invoice_checks, s2_extractions, s2_invoice_documents, s2_invoices,
-- s2_export_batches, s2_vendor_emails, s2_vendors.

CREATE TABLE s2_vendors (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name               TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  normalized_name    TEXT NOT NULL CHECK (normalized_name <> ''),
  aliases            TEXT[] NOT NULL DEFAULT '{}',
  normalized_aliases TEXT[] NOT NULL DEFAULT '{}',
  source             TEXT NOT NULL CHECK (source IN ('csv','manual')),
  external_ref       TEXT,
  is_active          BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, normalized_name)
);

CREATE INDEX s2_vendors_aliases_idx ON s2_vendors USING GIN (normalized_aliases);

CREATE TABLE s2_vendor_emails (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vendor_id  TEXT NOT NULL REFERENCES s2_vendors(id) ON DELETE CASCADE,
  email      TEXT NOT NULL CHECK (email = lower(email) AND email LIKE '%@%'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);

CREATE TABLE s2_export_batches (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by    TEXT NOT NULL,
  invoice_count INTEGER NOT NULL CHECK (invoice_count > 0),
  totals        JSONB NOT NULL,
  csv_sha256    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE s2_invoices (
  id                        TEXT PRIMARY KEY,
  tenant_id                 TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id                    TEXT NOT NULL UNIQUE REFERENCES workflow_runs(id),
  event_id                  TEXT REFERENCES events(id),
  source_external_id        TEXT NOT NULL,
  sender_email              TEXT,
  vendor_id                 TEXT REFERENCES s2_vendors(id),
  vendor_name_raw           TEXT,
  invoice_number            TEXT,
  invoice_number_normalized TEXT,
  invoice_date              DATE,
  due_date                  DATE,
  currency                  CHAR(3),
  subtotal_minor            BIGINT,
  tax_minor                 BIGINT,
  total_minor               BIGINT CHECK (total_minor IS NULL OR total_minor > 0),
  amounts_source            TEXT NOT NULL DEFAULT 'extracted' CHECK (amounts_source IN ('extracted','human')),
  mr_reference              TEXT,
  status                    TEXT NOT NULL DEFAULT 'received'
                            CHECK (status IN ('received','needs_review','matched','exported','duplicate','rejected')),
  review_reasons            TEXT[] NOT NULL DEFAULT '{}',
  rejected_reason_code      TEXT CHECK (rejected_reason_code IS NULL OR
                                        rejected_reason_code IN ('not_an_invoice','out_of_scope','duplicate','wrong_vendor','other')),
  rejected_note             TEXT,
  duplicate_of              TEXT REFERENCES s2_invoices(id),
  export_batch_id           TEXT REFERENCES s2_export_batches(id),
  matched_at                TIMESTAMPTZ,
  exported_at               TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_external_id),
  CONSTRAINT s2_invoices_payable_complete CHECK (
    status NOT IN ('matched','exported') OR (
      vendor_id IS NOT NULL AND invoice_number_normalized IS NOT NULL AND invoice_date IS NOT NULL
      AND currency IS NOT NULL AND total_minor IS NOT NULL AND matched_at IS NOT NULL)),
  CONSTRAINT s2_invoices_duplicate_has_original CHECK (status <> 'duplicate' OR duplicate_of IS NOT NULL),
  CONSTRAINT s2_invoices_duplicate_not_self CHECK (duplicate_of IS NULL OR duplicate_of <> id),
  CONSTRAINT s2_invoices_exported_has_batch CHECK ((status = 'exported') = (export_batch_id IS NOT NULL)),
  CONSTRAINT s2_invoices_rejected_has_reason CHECK (status <> 'rejected' OR rejected_reason_code IS NOT NULL)
);

CREATE UNIQUE INDEX s2_invoices_one_payable
  ON s2_invoices (tenant_id, vendor_id, invoice_number_normalized)
  WHERE status IN ('matched','exported');
CREATE INDEX s2_invoices_status_idx ON s2_invoices (tenant_id, status, created_at DESC);
CREATE INDEX s2_invoices_number_idx ON s2_invoices (tenant_id, vendor_id, invoice_number_normalized);
CREATE INDEX s2_invoices_amount_idx ON s2_invoices (tenant_id, vendor_id, total_minor, invoice_date);

CREATE TABLE s2_invoice_documents (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id        TEXT NOT NULL REFERENCES s2_invoices(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('pdf','email_body','other')),
  is_invoice_source BOOLEAN NOT NULL,
  filename          TEXT,
  mime_type         TEXT,
  storage_ref       TEXT,
  bytes             INTEGER,
  checksum_sha256   TEXT,
  page_count        INTEGER,
  text_status       TEXT NOT NULL
                    CHECK (text_status IN ('ok','no_text','encrypted','corrupt','too_large','too_long','not_read')),
  extracted_text    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX s2_invoice_documents_one_source ON s2_invoice_documents (invoice_id) WHERE is_invoice_source;
CREATE INDEX s2_invoice_documents_checksum_idx ON s2_invoice_documents (tenant_id, checksum_sha256);

CREATE TABLE s2_extractions (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id       TEXT NOT NULL REFERENCES s2_invoices(id) ON DELETE CASCADE,
  attempt          INTEGER NOT NULL,
  provider         TEXT NOT NULL,
  model            TEXT NOT NULL,
  prompt_version   TEXT NOT NULL,
  raw_output       JSONB,
  validated_output JSONB,
  schema_valid     BOOLEAN NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, attempt)
);

CREATE TABLE s2_invoice_checks (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id    TEXT NOT NULL REFERENCES s2_invoices(id) ON DELETE CASCADE,
  round         INTEGER NOT NULL CHECK (round >= 1),
  check_key     TEXT NOT NULL,
  result        TEXT NOT NULL CHECK (result IN ('pass','fail','skip')),
  review_reason TEXT,
  detail        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, round, check_key),
  CHECK ((result = 'fail') = (review_reason IS NOT NULL))
);

CREATE TABLE s2_invoice_matches (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id        TEXT NOT NULL REFERENCES s2_invoices(id) ON DELETE CASCADE,
  work_order_id     TEXT NOT NULL,
  mr_reference      TEXT NOT NULL,
  wo_snapshot       JSONB NOT NULL,
  matched_by        TEXT NOT NULL CHECK (matched_by IN ('system','human')),
  decided_by        TEXT,
  overridden_checks TEXT[] NOT NULL DEFAULT '{}',
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released')),
  released_by       TEXT,
  released_reason   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at       TIMESTAMPTZ,
  CHECK (matched_by <> 'human' OR decided_by IS NOT NULL),
  CHECK ((status = 'released') = (released_at IS NOT NULL))
);

CREATE UNIQUE INDEX s2_invoice_matches_one_per_work_order
  ON s2_invoice_matches (tenant_id, work_order_id) WHERE status = 'active';
CREATE UNIQUE INDEX s2_invoice_matches_one_per_invoice
  ON s2_invoice_matches (invoice_id) WHERE status = 'active';

CREATE TABLE s2_invoice_events (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES s2_invoices(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('received','text_read','extracted','checked','review_opened',
                                                 'decided','matched','duplicate_detected','rejected',
                                                 'match_released','exported')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system','human')),
  actor_id   TEXT,
  reason     TEXT,
  payload    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX s2_invoice_events_invoice_idx ON s2_invoice_events (invoice_id, created_at);
