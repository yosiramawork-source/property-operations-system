import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { createTenant } from '../src/platform/tenancy/onboarding.ts';
import { enableS1 } from '../src/systems/s1-maintenance/state/tenant-setup.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const name = arg('name');
const slug = arg('slug');
const timezone = arg('timezone');
const queueUrl = arg('queue-url');
const actor = arg('actor');
const llmLimit = Number(arg('llm-limit') ?? '25');

if (!name || !slug || !timezone || !queueUrl || !actor || !Number.isFinite(llmLimit) || llmLimit <= 0) {
  console.error(
    'usage: node scripts/create-tenant.ts --name "Client Pty Ltd" --slug client --timezone Australia/Sydney \\\n' +
      '         --queue-url https://ops.example.com/ui --actor "you@example.com" [--llm-limit 25] [--pm-emails a@x.com,b@x.com]\n' +
      '  The tenant id is TENANT_ID; inbound and coordinator addresses come from SELF_ADDRESSES and COORDINATOR_EMAILS.',
  );
  process.exit(2);
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await db.tx(async (tx) => {
    const tenant = await createTenant(tx, {
      id: config.tenantId,
      name,
      slug,
      timezone,
      monthlyLlmCostUsd: llmLimit,
      actor,
    });
    const s1 = await enableS1(tx, {
      tenantId: config.tenantId,
      inboundAddresses: config.mail.selfAddresses,
      queueUrl,
      coordinatorEmails: config.mail.coordinatorEmails,
      propertyManagerEmails: (arg('pm-emails') ?? '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean),
      selfAddresses: config.mail.selfAddresses,
      actor,
    });
    return { tenant, s1 };
  });
  console.log(JSON.stringify({ tenant_id: config.tenantId, ...result }, null, 2));
  console.log('\nnext: npm run properties -- <client-units.csv> --apply --actor "<you>"');
} catch (error) {
  console.error(`create-tenant failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
