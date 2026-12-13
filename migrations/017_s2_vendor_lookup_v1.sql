-- 017_s2_vendor_lookup_v1 — the read contract S2 publishes for S4.
--
-- S4 invites vendors from S2's vendor master and checks, right before a
-- purchase order is approved, that the vendor is still active and the address
-- still registered (S4 design §2, §10.3; ADR-0017 item 2). Same rules as S1's
-- contracts (ADR-0011 item 5): owned by S2, read only through this view and
-- always with tenant_id, no foreign key into s2_* tables, no writes. A change of
-- shape is a new view (_v2). S4's contract test checks the columns and types.
--
-- emails is every registered address, sorted, '{}' when there is none: a vendor
-- without an address appears, so staff see why it cannot be invited.
--
-- Rollback (manual): DROP VIEW s2_vendor_lookup_v1 (S4 then refuses to send and
-- raises s4_contract_broken).

CREATE VIEW s2_vendor_lookup_v1 AS
  SELECT v.tenant_id,
         v.id                                   AS vendor_id,
         v.name,
         v.normalized_name,
         v.normalized_aliases,
         COALESCE(
           (SELECT array_agg(e.email ORDER BY e.email)
              FROM s2_vendor_emails e
             WHERE e.vendor_id = v.id AND e.tenant_id = v.tenant_id),
           '{}'::text[])                        AS emails,
         v.is_active
    FROM s2_vendors v;
