import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { newId } from '../src/shared/ids.ts';
import { normalizeAddress } from '../src/shared/text.ts';
import { DEFAULT_THRESHOLDS } from '../src/systems/s1-maintenance/domain/system-config.ts';
import { S1_SYSTEM_KEY } from '../src/systems/s1-maintenance/system-key.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

const properties = [
  { label: 'Harbour View Apartments', unit: '4B', address: '12 Harbour Street, Sydney' },
  { label: 'Harbour View Apartments', unit: '9A', address: '12 Harbour Street, Sydney' },
  { label: 'Harbour View Apartments', unit: '12A', address: '12 Harbour Street, Sydney' },
  { label: 'Riverside Flats', unit: '1A', address: '99 River Road, Sydney' },
  { label: 'Riverside Flats', unit: '5', address: '99 River Road, Sydney' },
  { label: 'Riverside Flats', unit: '7', address: '99 River Road, Sydney' },
];

try {
  await db.query(
    `INSERT INTO tenants (id, name, slug, timezone, locale, monthly_llm_cost_limit_usd)
     VALUES ($1, 'Development tenant', 'development', 'Australia/Sydney', 'en', 25)
     ON CONFLICT (id) DO NOTHING`,
    [config.tenantId],
  );

  // Inbound addresses belong to the system, not the tenant (ADR-0011).
  await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, system_key) DO NOTHING`,
    [
      newId('tns'),
      config.tenantId,
      S1_SYSTEM_KEY,
      JSON.stringify({
        inbound_addresses: config.mail.selfAddresses.length > 0 ? config.mail.selfAddresses : ['maintenance@example.com'],
        thresholds: DEFAULT_THRESHOLDS,
        queue_url: `http://localhost:${config.internalApiPort}/internal/hitl`,
        coordinator_emails: config.mail.coordinatorEmails,
      }),
    ],
  );

  for (const property of properties) {
    await db.query(
      `INSERT INTO s1_properties (id, tenant_id, source, label, unit_reference, normalized_address, city, country)
       VALUES ($1, $2, 'manual', $3, $4, $5, 'Sydney', 'AU')
       ON CONFLICT DO NOTHING`,
      [newId('s1prp'), config.tenantId, property.label, property.unit, normalizeAddress(property.address)],
    );
  }

  console.log(`seeded tenant ${config.tenantId} with ${properties.length} units`);
} finally {
  await db.close();
}
