-- 015_s3_leasing — S3, leasing lead intake and response (ADR-0012, ADR-0014).
--
-- Tables as specified in systems/s3-leasing/context/schema.md. The guards
-- that matter most are constraints, not code, because two workers can pass the
-- same check in code at the same moment:
--   * s3_leads_one_open_per_contact: one open lead per reply address (AC-1)
--   * s3_notifications (tenant, inquiry, template, recipient) unique: one send
--     per email (AC-2); the 24-hour windows are held by row and advisory locks
--   * s3_listings_one_listed_per_unit: one active listing per S1 unit
--   * s3_inquiries (tenant, source_external_id) unique: one inquiry per email
-- S3 keeps no foreign key into s1_* or s2_* tables (ADR-0011): an S1 unit is
-- stored as its id plus a snapshot of s1_property_lookup_v1.
--
-- There is deliberately no column for a score, a ranking, a priority, or any
-- personal characteristic of a prospect (S3 rules §2).
--
-- Rollback (manual): DROP TABLE s3_lead_events, s3_notifications,
-- s3_inquiry_checks, s3_extractions, s3_inquiries, s3_leads, s3_listings,
-- s3_listing_imports, s3_reference_counters.

CREATE TABLE s3_reference_counters (
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  year       INTEGER NOT NULL,
  last_value INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, year)
);

CREATE TABLE s3_listing_imports (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor                TEXT NOT NULL,
  filename             TEXT,
  file_sha256          TEXT NOT NULL,
  rows_total           INTEGER NOT NULL,
  rows_valid           INTEGER NOT NULL CHECK (rows_valid > 0),
  rows_rejected        INTEGER NOT NULL,
  errors               JSONB NOT NULL DEFAULT '[]',
  listed_count         INTEGER NOT NULL,
  unlisted_count       INTEGER NOT NULL,
  unchanged_count      INTEGER NOT NULL,
  mass_unlist_override BOOLEAN NOT NULL DEFAULT false,
  applied_at           TIMESTAMPTZ NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX s3_listing_imports_applied_idx ON s3_listing_imports (tenant_id, applied_at DESC);

CREATE TABLE s3_listings (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  listing_code      TEXT NOT NULL CHECK (listing_code = upper(listing_code) AND listing_code <> ''),
  property_id       TEXT NOT NULL,
  unit_reference    TEXT NOT NULL,
  property_snapshot JSONB NOT NULL,
  rent_minor        BIGINT NOT NULL CHECK (rent_minor > 0),
  currency          CHAR(3) NOT NULL,
  available_from    DATE NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('listed','unlisted')),
  last_import_id    TEXT NOT NULL REFERENCES s3_listing_imports(id),
  listed_at         TIMESTAMPTZ NOT NULL,
  unlisted_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'unlisted') = (unlisted_at IS NOT NULL)),
  UNIQUE (tenant_id, listing_code)
);

CREATE UNIQUE INDEX s3_listings_one_listed_per_unit ON s3_listings (tenant_id, property_id) WHERE status = 'listed';
CREATE INDEX s3_listings_status_idx ON s3_listings (tenant_id, status);

CREATE TABLE s3_leads (
  id                       TEXT PRIMARY KEY,
  tenant_id                TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reference_code           TEXT NOT NULL,
  contact_email            TEXT,
  contact_email_normalized TEXT CHECK (contact_email_normalized IS NULL OR contact_email_normalized = lower(btrim(contact_email_normalized))),
  contact_email_source     TEXT CHECK (contact_email_source IS NULL OR contact_email_source IN ('from','reply_to','human')),
  contact_name             TEXT,
  contact_name_normalized  TEXT,
  contact_phone            TEXT,
  contact_phone_digits     TEXT,
  first_channel            TEXT NOT NULL CHECK (first_channel IN ('direct','portal')),
  portal_key               TEXT,
  status                   TEXT NOT NULL DEFAULT 'new'
                           CHECK (status IN ('new','contacted','viewing_scheduled','applied','won','lost')),
  lost_reason              TEXT CHECK (lost_reason IS NULL OR lost_reason IN
                             ('no_response','chose_other','unit_unavailable','withdrew','application_declined','duplicate','other')),
  lost_note                TEXT,
  duplicate_of             TEXT REFERENCES s3_leads(id),
  previous_lead_id         TEXT REFERENCES s3_leads(id),
  first_inquiry_at         TIMESTAMPTZ NOT NULL,
  last_inquiry_at          TIMESTAMPTZ NOT NULL,
  first_response_at        TIMESTAMPTZ,
  first_contact_at         TIMESTAMPTZ,
  closed_at                TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reference_code),
  CONSTRAINT s3_leads_lost_has_reason CHECK (status <> 'lost' OR (lost_reason IS NOT NULL AND lost_note IS NOT NULL)),
  CONSTRAINT s3_leads_duplicate_has_original CHECK (lost_reason IS DISTINCT FROM 'duplicate' OR duplicate_of IS NOT NULL),
  CONSTRAINT s3_leads_duplicate_not_self CHECK (duplicate_of IS NULL OR duplicate_of <> id),
  CONSTRAINT s3_leads_closed_at CHECK ((status IN ('won','lost')) = (closed_at IS NOT NULL)),
  CONSTRAINT s3_leads_contacted_at CHECK (status = 'new' OR first_contact_at IS NOT NULL)
);

-- The main guard of AC-1: two workers cannot both open a lead for one address.
CREATE UNIQUE INDEX s3_leads_one_open_per_contact ON s3_leads (tenant_id, contact_email_normalized)
  WHERE contact_email_normalized IS NOT NULL AND status IN ('new','contacted','viewing_scheduled','applied');
CREATE INDEX s3_leads_status_idx ON s3_leads (tenant_id, status, created_at);
CREATE INDEX s3_leads_name_idx ON s3_leads (tenant_id, contact_name_normalized);
CREATE INDEX s3_leads_phone_idx ON s3_leads (tenant_id, contact_phone_digits);

CREATE TABLE s3_inquiries (
  id                            TEXT PRIMARY KEY,
  tenant_id                     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id                        TEXT NOT NULL UNIQUE REFERENCES workflow_runs(id),
  event_id                      TEXT REFERENCES events(id),
  source_external_id            TEXT NOT NULL,
  message_id                    TEXT,
  in_reply_to                   TEXT,
  channel                       TEXT NOT NULL CHECK (channel IN ('direct','portal')),
  portal_key                    TEXT,
  from_address                  TEXT NOT NULL,
  reply_to_addresses            TEXT[] NOT NULL DEFAULT '{}',
  reply_target                  TEXT,
  reply_target_source           TEXT CHECK (reply_target_source IS NULL OR reply_target_source IN ('from','reply_to','human')),
  subject                       TEXT,
  body_text                     TEXT,
  attachments_meta              JSONB NOT NULL DEFAULT '[]',
  kind                          TEXT CHECK (kind IS NULL OR kind IN ('rental_inquiry','maintenance','other')),
  kind_source                   TEXT CHECK (kind_source IS NULL OR kind_source IN ('model','human')),
  listing_match                 TEXT CHECK (listing_match IS NULL OR listing_match IN ('matched','not_listed','multiple','none')),
  listing_match_source          TEXT CHECK (listing_match_source IS NULL OR listing_match_source IN ('scan','human')),
  listing_id                    TEXT REFERENCES s3_listings(id),
  listing_snapshot              JSONB,
  contact_name_as_written       TEXT,
  contact_phone_as_written      TEXT,
  contact_email_as_written      TEXT,
  move_in_as_written            TEXT,
  viewing_preference_as_written TEXT,
  same_person_hints             JSONB NOT NULL DEFAULT '[]',
  lead_id                       TEXT REFERENCES s3_leads(id),
  lead_link_reason              TEXT CHECK (lead_link_reason IS NULL OR lead_link_reason IN ('thread','same_email','new','human')),
  status                        TEXT NOT NULL DEFAULT 'received'
                                CHECK (status IN ('received','needs_review','attached','not_a_lead')),
  review_reasons                TEXT[] NOT NULL DEFAULT '{}',
  not_a_lead_reason             TEXT CHECK (not_a_lead_reason IS NULL OR not_a_lead_reason IN
                                  ('maintenance','spam','vendor_or_marketing','existing_tenant_other','other')),
  not_a_lead_note               TEXT,
  redirect_sent_at              TIMESTAMPTZ,
  received_at                   TIMESTAMPTZ NOT NULL,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_external_id),
  CONSTRAINT s3_inquiries_attached_has_lead CHECK (status <> 'attached' OR lead_id IS NOT NULL),
  CONSTRAINT s3_inquiries_not_a_lead_reason CHECK (status <> 'not_a_lead' OR (not_a_lead_reason IS NOT NULL AND lead_id IS NULL)),
  CONSTRAINT s3_inquiries_matched_has_listing CHECK (listing_match IS DISTINCT FROM 'matched' OR (listing_id IS NOT NULL AND listing_snapshot IS NOT NULL))
);

CREATE INDEX s3_inquiries_status_idx ON s3_inquiries (tenant_id, status, created_at DESC);
CREATE INDEX s3_inquiries_lead_idx ON s3_inquiries (lead_id, received_at);
CREATE INDEX s3_inquiries_from_idx ON s3_inquiries (tenant_id, from_address);

CREATE TABLE s3_extractions (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inquiry_id           TEXT NOT NULL REFERENCES s3_inquiries(id) ON DELETE CASCADE,
  attempt              INTEGER NOT NULL,
  provider             TEXT NOT NULL,
  model                TEXT NOT NULL,
  prompt_version       TEXT NOT NULL,
  raw_output           JSONB,
  validated_output     JSONB,
  schema_valid         BOOLEAN NOT NULL,
  per_field_confidence JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (inquiry_id, attempt)
);

CREATE TABLE s3_inquiry_checks (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inquiry_id    TEXT NOT NULL REFERENCES s3_inquiries(id) ON DELETE CASCADE,
  round         INTEGER NOT NULL CHECK (round >= 1),
  check_key     TEXT NOT NULL,
  result        TEXT NOT NULL CHECK (result IN ('pass','fail','skip')),
  outcome       TEXT,
  review_reason TEXT,
  detail        JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (inquiry_id, round, check_key)
);

CREATE TABLE s3_notifications (
  id                  TEXT PRIMARY KEY,
  tenant_id           TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inquiry_id          TEXT NOT NULL REFERENCES s3_inquiries(id),
  lead_id             TEXT REFERENCES s3_leads(id),
  template_key        TEXT NOT NULL CHECK (template_key IN ('lead_ack_listing','lead_ack_not_listed','lead_ack_general','maintenance_redirect')),
  channel             TEXT NOT NULL DEFAULT 'email' CHECK (channel = 'email'),
  to_ref              TEXT NOT NULL CHECK (to_ref = lower(to_ref)),
  status              TEXT NOT NULL CHECK (status IN ('queued','sent','delivered','failed','undeliverable')),
  provider_message_id TEXT,
  error               TEXT,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, inquiry_id, template_key, to_ref),
  CONSTRAINT s3_notifications_lead_reply_has_lead CHECK (template_key = 'maintenance_redirect' OR lead_id IS NOT NULL)
);

CREATE UNIQUE INDEX s3_notifications_message_id ON s3_notifications (tenant_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX s3_notifications_lead_idx ON s3_notifications (tenant_id, lead_id, sent_at DESC);
CREATE INDEX s3_notifications_redirect_idx ON s3_notifications (tenant_id, to_ref, template_key, sent_at DESC);

CREATE TABLE s3_lead_events (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id    TEXT REFERENCES s3_leads(id),
  inquiry_id TEXT REFERENCES s3_inquiries(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('received','extracted','checked','redirect_sent','review_opened','decided',
                                                 'lead_created','inquiry_attached','notified','notification_skipped',
                                                 'status_changed','note_added')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system','human')),
  actor_id   TEXT,
  reason     TEXT,
  payload    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (lead_id IS NOT NULL OR inquiry_id IS NOT NULL)
);

CREATE INDEX s3_lead_events_lead_idx ON s3_lead_events (lead_id, created_at);
CREATE INDEX s3_lead_events_inquiry_idx ON s3_lead_events (inquiry_id, created_at);
