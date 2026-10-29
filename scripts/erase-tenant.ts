import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { eraseTenant } from '../src/platform/state/erasure.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const tenantId = arg('tenant');
const confirm = arg('confirm');
const actor = arg('actor');
const apply = process.argv.includes('--apply');

if (!tenantId || !confirm || !actor) {
  console.error(
    'usage: node scripts/erase-tenant.ts --tenant tnt_x --confirm tnt_x --actor "you@example.com" [--apply]',
  );
  process.exit(2);
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await eraseTenant(db, {
    tenantId,
    confirm,
    actor,
    attachmentDir: config.mail.attachmentDir,
    apply,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!apply) {
    console.log('\ndry run: nothing was deleted. Re-run with --apply to erase the tenant.');
  }
} finally {
  await db.close();
}
