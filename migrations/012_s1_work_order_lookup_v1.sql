-- 012_s1_work_order_lookup_v1 — the read contract S1 publishes for S2.
--
-- S2 (invoices) matches a vendor invoice to an S1 work order by its MR
-- reference. ADR-0011: one system reads another only through a versioned view
-- owned by the system that has the data, always filtered on tenant_id, with no
-- foreign key into the other system's tables and no writes. S1 may change its
-- tables freely as long as this view keeps its columns; a change of shape is a
-- new view (_v2), and v1 stays until its readers move. S2's contract test
-- (systems/s2-invoices/context/schema.md §10) checks the columns and types.
--
-- Only requests that have a work order appear: an invoice for a request that
-- never became a work order has nothing to be matched to.
--
-- Rollback (manual): DROP VIEW s1_work_order_lookup_v1 (S2 then cannot match).

CREATE VIEW s1_work_order_lookup_v1 AS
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
         w.completed_at                              AS work_order_completed_at
    FROM s1_requests r
    JOIN s1_work_orders w ON w.request_id = r.id AND w.tenant_id = r.tenant_id
    LEFT JOIN s1_properties p ON p.id = r.property_id AND p.tenant_id = r.tenant_id;
