-- 002_s1_intake — master data, the request itself, its timeline, and the
-- reference-code counter that makes `MR-2026-0001` race-free.
--
-- Rollback (manual): DROP TABLE s1_reference_counters, s1_request_events,
--   s1_requests, s1_contacts, s1_properties CASCADE;

CREATE TABLE s1_properties (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source             TEXT NOT NULL CHECK (source IN ('pms','csv','manual')),
  external_provider  TEXT,
  external_id        TEXT,
  label              TEXT NOT NULL,
  unit_reference     TEXT,
  address_line1      TEXT,
  address_line2      TEXT,
  city               TEXT,
  region             TEXT,
  postal_code        TEXT,
  country            CHAR(2),
  normalized_address TEXT NOT NULL,
  aliases            TEXT[] NOT NULL DEFAULT '{}',
  is_active          BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX s1_properties_external_key
  ON s1_properties (tenant_id, external_provider, external_id)
  WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX s1_properties_label_unit_key
  ON s1_properties (tenant_id, label, COALESCE(unit_reference, ''));
CREATE INDEX s1_properties_address_idx ON s1_properties (tenant_id, normalized_address);
CREATE INDEX s1_properties_aliases_idx ON s1_properties USING GIN (aliases);

CREATE TABLE s1_contacts (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('tenant','owner','staff','vendor')),
  name       TEXT,
  phone_e164 TEXT,
  email      TEXT,
  property_id TEXT REFERENCES s1_properties(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX s1_contacts_phone_key ON s1_contacts (tenant_id, phone_e164)
  WHERE phone_e164 IS NOT NULL;
CREATE UNIQUE INDEX s1_contacts_email_key ON s1_contacts (tenant_id, lower(email))
  WHERE email IS NOT NULL;

CREATE TABLE s1_requests (
  id                     TEXT PRIMARY KEY,
  tenant_id              TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id                 TEXT UNIQUE REFERENCES workflow_runs(id),
  event_id               TEXT REFERENCES events(id),
  channel                TEXT NOT NULL DEFAULT 'email'
                         CHECK (channel IN ('email','whatsapp','manual')),
  source_external_id     TEXT,
  reference_code         TEXT NOT NULL,
  reporter_contact_id    TEXT REFERENCES s1_contacts(id),
  property_id            TEXT REFERENCES s1_properties(id),
  unit_reference         TEXT,
  issue_category         TEXT NOT NULL
                         CHECK (issue_category IN ('plumbing','electrical','hvac','appliance',
                                                   'structural','pest','safety','cleaning','other')),
  urgency                TEXT NOT NULL DEFAULT 'routine'
                         CHECK (urgency IN ('emergency','urgent','routine')),
  -- 'none' is only legal while the request is untouched baseline data: the row
  -- exists before a model or a rule has spoken (see docs/plans §1.3).
  urgency_source         TEXT NOT NULL DEFAULT 'none'
                         CHECK (urgency_source IN ('none','rule','model','human')),
  description_raw        TEXT NOT NULL,
  description_normalized TEXT,
  status                 TEXT NOT NULL DEFAULT 'new'
                         CHECK (status IN ('new','needs_info','triage_ready','awaiting_assignment',
                                           'assigned','in_progress','resolved','closed','duplicate',
                                           'rejected','cancelled')),
  confidence_score       NUMERIC(4,3),
  duplicate_of           TEXT REFERENCES s1_requests(id),
  opened_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_response_at      TIMESTAMPTZ,
  closed_at              TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT s1_requests_no_self_duplicate CHECK (duplicate_of IS NULL OR duplicate_of <> id),
  CONSTRAINT s1_requests_baseline_urgency CHECK (status <> 'new' OR urgency_source = 'none'),
  UNIQUE (tenant_id, reference_code),
  UNIQUE (tenant_id, channel, source_external_id)
);

CREATE INDEX s1_requests_status_idx    ON s1_requests (tenant_id, status, created_at DESC);
CREATE INDEX s1_requests_duplicate_idx ON s1_requests (tenant_id, property_id, issue_category, opened_at DESC);
CREATE INDEX s1_requests_emergency_idx ON s1_requests (tenant_id, urgency, status);

CREATE TABLE s1_request_events (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL REFERENCES s1_requests(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('received','extracted','property_matched',
                                                 'urgency_raised','duplicate_flagged','status_changed',
                                                 'notified','assigned','note_added','closed')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system','human')),
  actor_id   TEXT,
  reason     TEXT,
  payload    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX s1_request_events_timeline_idx ON s1_request_events (request_id, created_at);

CREATE TABLE s1_reference_counters (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  year       INTEGER NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, year)
);
