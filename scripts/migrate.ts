import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { applyMigrations } from '../src/platform/state/migrations.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await applyMigrations(db);
  for (const file of result.applied) console.log(`applied  ${file}`);
  for (const file of result.skipped) console.log(`skipped  ${file}`);
  console.log(`done: ${result.applied.length} applied, ${result.skipped.length} skipped`);
} finally {
  await db.close();
}
