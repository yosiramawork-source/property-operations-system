import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { applyRetention } from '../src/platform/state/retention.ts';
import { SYSTEMS } from '../src/systems/registry.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const includeAttachments = args.includes('--attachments');

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const result = await applyRetention(db, {
    rawPayloadDays: config.retention.rawPayloadDays,
    attachmentDays: config.retention.attachmentDays,
    attachmentDir: config.mail.attachmentDir,
    includeAttachments,
    apply,
  });
  // Each system clears its own documents too (S2: PDFs and their text, schema §13).
  const systems: Record<string, Record<string, number>> = {};
  if (includeAttachments) {
    for (const system of SYSTEMS) {
      if (system.applyRetention) systems[system.key] = await system.applyRetention(db, { apply, attachmentDir: config.mail.attachmentDir });
    }
  }
  console.log(JSON.stringify({ ...result, systems }, null, 2));
  if (!apply) {
    console.log('\ndry run: nothing was deleted. Re-run with --apply to enforce retention.');
  }
} finally {
  await db.close();
}
