import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { importVendors } from '../src/systems/s2-invoices/state/vendor-import.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const file = process.argv[2];
const apply = process.argv.includes('--apply');
const actor = arg('actor');

if (!file || file.startsWith('--') || (apply && !actor)) {
  console.error(
    'usage: npm run vendors -- <vendors.csv> [--tenant tnt_x] [--apply --actor "you@example.com"]\n' +
      '  columns: name (required), aliases, emails, external_ref; lists separated by ";"\n' +
      '  without --apply the file is checked against the database and nothing is written',
  );
  process.exit(2);
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await importVendors(db, {
    tenantId: arg('tenant') ?? config.tenantId,
    csv: await readFile(file, 'utf8'),
    apply,
    actor: actor ?? 'dry-run',
  });
  console.log(JSON.stringify(result, null, 2));
  if (!apply) console.log('\ndry run: nothing was written. Re-run with --apply --actor "<you>" to import.');
  if (result.failed.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`import failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
