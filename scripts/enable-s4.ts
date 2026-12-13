import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { enableS4 } from '../src/systems/s4-procurement/state/tenant-setup.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/**
 * Switches S4 on for TENANT_ID (S4 plan task 2). Without --address the
 * procurement address is the mailbox's plus address: IMAP_USER (or the first
 * SELF_ADDRESSES) with "+procurement".
 *
 *   npm run s4:enable -- --actor "<you>" --office-name "<office>" --office-phone "+1 555 0100" --office-email office@example.com [--address procurement@client.example]
 *
 * After the alias probe of plan task 10 has passed, run it again with
 * --from-alias to send S4's emails From that address (ADR-0018 item 4):
 *
 *   npm run s4:enable -- --actor "<you>" --from-alias            (the procurement address)
 *   npm run s4:enable -- --actor "<you>" --from-alias none       (back to SMTP_FROM)
 *
 * The addresses are printed so the simulator and a person know where emails
 * go; nothing else from the environment is shown.
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? '' : value;
}

const usage =
  'usage: npm run s4:enable -- --actor "<you>" --office-name "<office>" --office-phone "+1 555 0100" --office-email office@example.com [--address procurement@client.example] [--from-alias [address|none]]';
const actor = arg('actor');
if (!actor) {
  console.error(usage);
  process.exit(2);
}

const config = loadConfig();
const mailbox = config.mail.imap?.user ?? config.mail.selfAddresses[0];
const plus = (address: string, tag: string): string => {
  const [local, domain] = address.trim().toLowerCase().split('@');
  return `${local!.split('+')[0]}+${tag}@${domain}`;
};
const address = arg('address') || (mailbox ? plus(mailbox, 'procurement') : undefined);
if (!address) {
  console.error('no mailbox is configured (IMAP_USER or SELF_ADDRESSES): pass --address');
  process.exit(2);
}
const fromArg = arg('from-alias');
const fromAlias = fromArg === undefined ? undefined : fromArg === 'none' ? null : fromArg === '' ? address : fromArg;

const db = createDb(config.databaseUrl);
try {
  const officeName = arg('office-name');
  const officePhone = arg('office-phone');
  const officeEmail = arg('office-email');
  const existing = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's4-procurement'`,
    [config.tenantId],
  );
  if (existing[0]!.n === '0' && (!officeName || !officePhone || !officeEmail)) {
    console.error(`the first run needs the office contact vendors see in every email\n${usage}`);
    process.exitCode = 2;
  } else {
    const outcome = await enableS4(db, {
      tenantId: config.tenantId,
      inboundAddresses: [address],
      officeContact: { name: officeName ?? '', phone: officePhone ?? '', email: officeEmail ?? 'unused@example.com' },
      ...(fromAlias !== undefined ? { fromAlias } : {}),
      actor,
    });
    console.log(
      JSON.stringify(
        {
          tenant_id: config.tenantId,
          s4: outcome.result,
          procurement_address: (outcome.config.inbound_addresses as string[] | undefined)?.[0] ?? address,
          from_address: outcome.config.from_address ?? null,
        },
        null,
        2,
      ),
    );
    if (outcome.result === 'created') {
      console.log('\nnext: check that currency, number format and date order match S2 for this tenant (runbook), then run the alias probe');
    }
  }
} catch (error) {
  console.error(`enable-s4 failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
