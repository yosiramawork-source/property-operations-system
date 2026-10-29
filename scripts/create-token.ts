import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { issueToken, type OperatorRole } from '../src/platform/http/auth.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const label = arg('label');
const role = (arg('role') ?? 'coordinator') as OperatorRole;
const tenantId = arg('tenant') ?? loadConfig().tenantId;

if (!label) {
  console.error('usage: node scripts/create-token.ts --label "Andi" [--role coordinator|property_manager|admin] [--tenant tnt_...]');
  process.exit(2);
}
if (!['admin', 'coordinator', 'property_manager'].includes(role)) {
  console.error(`unknown role: ${role}`);
  process.exit(2);
}

const db = createDb(loadConfig().databaseUrl);
try {
  const issued = await issueToken(db, { tenantId, label, role });
  // Printed once, to the operator creating it. Only the hash is stored.
  console.log(JSON.stringify({ id: issued.id, label, role, tenant_id: tenantId, token: issued.token }, null, 2));
} finally {
  await db.close();
}
