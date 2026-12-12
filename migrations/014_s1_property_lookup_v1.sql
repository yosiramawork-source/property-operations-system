-- 014_s1_property_lookup_v1 — the second read contract S1 publishes, for S3.
--
-- S3 (leasing leads) checks each vacant-unit CSV row against S1's property
-- master and matches the units a prospect names (ADR-0014 item 4). Same rules
-- as s1_work_order_lookup_v1 (ADR-0011 item 5): owned by S1, read by S3 only
-- through this view and always with tenant_id, no foreign key into s1_*
-- tables, no writes. A change of shape is a new view (_v2); v1 stays until S3
-- moves. S3's contract test checks the columns and types
-- (systems/s3-leasing/context/schema.md §11).
--
-- Rollback (manual): DROP VIEW s1_property_lookup_v1 (S3 then cannot import
-- listings or match units: its matching step fails permanently and raises
-- s3_contract_broken; it never treats a missing view as "no unit found").

CREATE VIEW s1_property_lookup_v1 AS
  SELECT p.tenant_id,
         p.id                          AS property_id,
         p.label,
         COALESCE(p.aliases, '{}')     AS aliases,
         p.unit_reference,
         p.address_line1,
         p.city,
         p.is_active
    FROM s1_properties p;
