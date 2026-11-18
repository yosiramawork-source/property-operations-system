-- 011_inbound_addresses_per_system — an inbound address belongs to one
-- (tenant, system) pair, not to a tenant (ADR-0011).
--
-- Until now tenants.settings.inbound_addresses held the addresses, and the
-- resolver accepted any tenant that had the asked-for system active. With a
-- second system on the same tenant (S2, invoices), the S1 address would also
-- resolve to S2. The addresses move to tenant_systems.config.inbound_addresses,
-- one list per system; the email router (src/platform/adapters/email/router.ts)
-- sends each message to the system that owns its recipient address.
--
-- Data: each tenant's existing list is copied to its s1-maintenance row (the
-- only system so far) unless that row already has a list, and is then removed
-- from tenants.settings, so there is one place to look. A tenant without an S1
-- row keeps its list where it is; the old resolver ignored such a tenant too.
-- Like every migration this file runs once, inside a transaction.
--
-- Rollback (manual): copy the s1-maintenance row's config->'inbound_addresses'
-- back into tenants.settings, then deploy the previous code.

UPDATE tenant_systems ts
   SET config = ts.config || jsonb_build_object('inbound_addresses', t.settings -> 'inbound_addresses')
  FROM tenants t
 WHERE t.id = ts.tenant_id
   AND ts.system_key = 's1-maintenance'
   AND jsonb_typeof(t.settings -> 'inbound_addresses') = 'array'
   AND NOT (ts.config ? 'inbound_addresses');

UPDATE tenants t
   SET settings = t.settings - 'inbound_addresses'
 WHERE t.settings ? 'inbound_addresses'
   AND EXISTS (
     SELECT 1
       FROM tenant_systems ts
      WHERE ts.tenant_id = t.id
        AND ts.system_key = 's1-maintenance'
        AND ts.config ? 'inbound_addresses'
   );
