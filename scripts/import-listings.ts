import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { importListings, LISTING_COLUMNS } from '../src/systems/s3-leasing/state/listing-import.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/**
 * S3's vacancy list (design §12). The file is the complete list of units
 * available now: listed units missing from it become unlisted.
 *
 *   npm run listings -- fixtures/listings-example.csv                    dry run: nothing is written
 *   npm run listings -- fixtures/listings-example.csv --apply --actor "<you>"
 *   ... --allow-mass-unlist     when more than half of the listed units really should go
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const file = process.argv[2];
const apply = process.argv.includes('--apply');
const actor = arg('actor');

if (!file || file.startsWith('--') || (apply && !actor)) {
  console.error(
    'usage: npm run listings -- <listings.csv> [--tenant tnt_x] [--apply --actor "<you>"] [--allow-mass-unlist]\n' +
      `  columns: ${LISTING_COLUMNS.join(', ')}; rent like 2450.00, dates like 2027-01-15\n` +
      '  without --apply the file is checked against the database and nothing is written',
  );
  process.exit(2);
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await importListings(db, {
    tenantId: arg('tenant') ?? config.tenantId,
    csv: await readFile(file, 'utf8'),
    filename: path.basename(file),
    apply,
    actor: actor ?? 'dry-run',
    allowMassUnlist: process.argv.includes('--allow-mass-unlist'),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.refused) {
    console.error(`\nREFUSED: ${result.refused}. Nothing was written.`);
    process.exitCode = 2;
  } else if (!apply) {
    console.log('\ndry run: nothing was written. Re-run with --apply --actor "<you>" to import.');
  }
  if (!result.refused && result.errors.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`import failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
