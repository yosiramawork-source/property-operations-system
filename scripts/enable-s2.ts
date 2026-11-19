import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { enableS2, plusAddress } from '../src/systems/s2-invoices/state/tenant-setup.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/**
 * Switches S2 on for TENANT_ID (ADR-0010 D1). Without --address the invoice
 * address is the mailbox's plus address: IMAP_USER (or the first SELF_ADDRESSES)
 * with "+invoices". The address is printed so the vendor simulator and a person
 * know where invoices go; nothing else from the environment is shown.
 *
 *   npm run s2:enable -- --actor "you@example.com" [--address ap@client.example] [--limit 100000]
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const actor = arg('actor');
if (!actor) {
  console.error('usage: npm run s2:enable -- --actor "you@example.com" [--address ap@client.example] [--limit <minor units>]');
  process.exit(2);
}

const config = loadConfig();
const mailbox = config.mail.imap?.user ?? config.mail.selfAddresses[0];
const address = arg('address') ?? (mailbox ? plusAddress(mailbox) : undefined);
if (!address) {
  console.error('no mailbox is configured (IMAP_USER or SELF_ADDRESSES): pass --address');
  process.exit(2);
}
const limit = arg('limit') ? Number(arg('limit')) : undefined;

const db = createDb(config.databaseUrl);
try {
  const result = await enableS2(db, {
    tenantId: config.tenantId,
    inboundAddresses: [address],
    ...(limit ? { autoMatchLimitMinor: limit } : {}),
    actor,
  });
  console.log(JSON.stringify({ tenant_id: config.tenantId, s2: result, invoice_address: address }, null, 2));
  console.log('\nnext: npm run vendors -- <vendors.csv> --apply --actor "<you>"');
} catch (error) {
  console.error(`enable-s2 failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
