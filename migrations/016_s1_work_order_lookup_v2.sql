-- 016_s1_work_order_lookup_v2 — S1's work order contract, second version, for S4.
--
-- S4 (vendor quotes and purchase orders) shows staff the work orders that can
-- be sent for quotes and checks S1 again right before a purchase order goes
-- out (S4 design §2, §10.4). It needs the issue category, the urgency and the
-- description, which v1 does not have (ADR-0017 item 3). Same rules as v1
-- (ADR-0011 item 5): owned by S1, read only through this view and always with
-- tenant_id, no foreign key into s1_* tables, no writes. v1 is unchanged and
-- stays for S2.
--
-- description_normalized can hold a tenant's own words: S4 only shows it to
-- staff next to the scope they write; it is never copied into s4_* tables and
-- never sent to a vendor (S4 schema §13).
--
-- Rollback (manual): DROP VIEW s1_work_order_lookup_v2 (S4 then refuses to
-- send and raises s4_contract_broken; it never treats a missing view as "no
-- work order").

CREATE VIEW s1_work_order_lookup_v2 AS
  SELECT r.tenant_id,
         r.id                                        AS request_id,
         r.reference_code,
         r.status                                    AS request_status,
         r.opened_at                                 AS request_opened_at,
         r.property_id,
         p.label                                     AS property_label,
         COALESCE(r.unit_reference, p.unit_reference) AS unit_reference,
         w.id                                        AS work_order_id,
         w.status                                    AS work_order_status,
         w.assignee_type,
         w.assignee_ref,
         w.completed_at                              AS work_order_completed_at,
         r.issue_category,
         r.urgency,
         r.description_normalized
    FROM s1_requests r
    JOIN s1_work_orders w ON w.request_id = r.id AND w.tenant_id = r.tenant_id
    LEFT JOIN s1_properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id;
