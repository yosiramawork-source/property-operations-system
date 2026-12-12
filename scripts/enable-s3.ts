import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { enableS3 } from '../src/systems/s3-leasing/state/tenant-setup.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/**
 * Switches S3 on for TENANT_ID (S3 plan task 2). Without --address the leasing
 * address is the mailbox's plus address: IMAP_USER (or the first
 * SELF_ADDRESSES) with "+leasing". The simulated portal sender comes from
 * --portal, or SIM_PORTAL_EMAIL when set. Run it again after creating the
 * portal account: it adds the portal and changes nothing else.
 *
 *   npm run s3:enable -- --actor "<you>" --emergency-phone "+1 555 0100" [--address leasing@client.example] [--portal portal@example.com]
 *
 * The addresses are printed so the simulator and a person know where emails
 * go; nothing else from the environment is shown.
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const actor = arg('actor');
const emergencyPhone = arg('emergency-phone');
if (!actor || !emergencyPhone) {
  console.error('usage: npm run s3:enable -- --actor "<you>" --emergency-phone "+1 555 0100" [--address leasing@client.example] [--portal portal@example.com]');
  process.exit(2);
}

const config = loadConfig();
const mailbox = config.mail.imap?.user ?? config.mail.selfAddresses[0];
const plus = (address: string, tag: string): string => {
  const [local, domain] = address.trim().toLowerCase().split('@');
  return `${local!.split('+')[0]}+${tag}@${domain}`;
};
const address = arg('address') ?? (mailbox ? plus(mailbox, 'leasing') : undefined);
if (!address) {
  console.error('no mailbox is configured (IMAP_USER or SELF_ADDRESSES): pass --address');
  process.exit(2);
}
const portal = arg('portal') ?? process.env.SIM_PORTAL_EMAIL?.trim();

const db = createDb(config.databaseUrl);
try {
  const outcome = await enableS3(db, {
    tenantId: config.tenantId,
    inboundAddresses: [address],
    emergencyPhone,
    portalSenders: portal ? [{ key: 'sim_portal', address: portal }] : [],
    actor,
  });
  console.log(
    JSON.stringify(
      {
        tenant_id: config.tenantId,
        s3: outcome.result,
        leasing_address: address,
        maintenance_redirect_address: outcome.maintenanceRedirectAddress,
        portal_sender: portal ?? null,
      },
      null,
      2,
    ),
  );
  console.log('\nnext: npm run listings -- <listings.csv>   (dry run), then add --apply --actor "<you>"');
} catch (error) {
  console.error(`enable-s3 failed: ${(error as Error).message}`);
  process.exitCode = 2;
} finally {
  await db.close();
}
