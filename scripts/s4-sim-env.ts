/**
 * Fills the S4 simulator settings in .env for the owner (runbook S4 §7), so
 * nobody copies a token by hand and no secret is ever shown on screen.
 *
 *   npm run s4:sim-env                 write .env in this folder
 *   npm run s4:sim-env -- --dry-run    show what would change; no database, no write
 *   npm run s4:sim-env -- --env <path> another .env file
 *
 * - SIM_VENDOR_ALIASES: four "Send mail as" aliases of the simulator account
 *   (SIM_TENANT_EMAIL), +vendora to +vendord. Kept when already set.
 * - INBOUND_SENDER_ALLOWLIST: those aliases added; every entry already there stays.
 * - SIM_COORDINATOR_TOKEN and SIM_ADMIN_TOKEN: created in the database for two
 *   made-up people and written straight into .env, never printed. Kept when already set.
 *
 * The old file is kept next to it as .env.backup-<time> (git-ignored). The
 * output names addresses, keys and token ids only.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createDb } from '../src/platform/state/db.ts';
import { issueToken, type OperatorRole } from '../src/platform/http/auth.ts';
import { baseAddress, listOf, mergeList, plusAddress, readEnvValue, setEnvValue } from '../src/dev/env-file.ts';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const dryRun = process.argv.includes('--dry-run');
const envPath = path.resolve(arg('env') ?? '.env');
const VENDOR_TAGS = ['vendora', 'vendorb', 'vendorc', 'vendord'];
const TOKENS: { key: string; role: OperatorRole; label: string }[] = [
  { key: 'SIM_COORDINATOR_TOKEN', role: 'coordinator', label: 'Sim Koordinator' },
  { key: 'SIM_ADMIN_TOKEN', role: 'admin', label: 'Sim Admin' },
];

function fail(message: string): never {
  console.error(`stopped, nothing changed: ${message}`);
  process.exit(1);
}

let content: string;
try {
  content = readFileSync(envPath, 'utf8');
} catch {
  fail(`no .env file at ${envPath}. Run this in the main project folder, or pass --env <path>.`);
}

const need = (key: string): string => readEnvValue(content, key) || fail(`${key} is empty in .env`);
const operator = need('IMAP_USER').toLowerCase();
const simulator = need('SIM_TENANT_EMAIL').toLowerCase();
if (!operator.includes('@') || !simulator.includes('@')) fail('IMAP_USER and SIM_TENANT_EMAIL must be email addresses');
if (baseAddress(operator) === baseAddress(simulator)) {
  fail('SIM_TENANT_EMAIL is the operator mailbox itself; the simulator must be a different Gmail account');
}

const procurement = plusAddress(operator, 'procurement');
const leasing = plusAddress(operator, 'leasing');
const existingAliases = listOf(readEnvValue(content, 'SIM_VENDOR_ALIASES'));
const aliases = existingAliases.length > 0 ? existingAliases.map((a) => a.toLowerCase()) : VENDOR_TAGS.map((tag) => plusAddress(simulator, tag));
for (const alias of aliases) {
  if (baseAddress(alias) === baseAddress(operator) || alias === leasing) fail(`vendor alias ${alias} belongs to the operator mailbox`);
}

const report: string[] = [];
let next = content;

if (existingAliases.length === 0) {
  next = setEnvValue(next, 'SIM_VENDOR_ALIASES', aliases.join(','));
  report.push(`SIM_VENDOR_ALIASES: set to ${aliases.length} aliases`);
} else {
  report.push(`SIM_VENDOR_ALIASES: already set (${aliases.length} aliases), kept`);
}

const allow = mergeList(readEnvValue(next, 'INBOUND_SENDER_ALLOWLIST'), aliases);
if (allow.added.length > 0) {
  next = setEnvValue(next, 'INBOUND_SENDER_ALLOWLIST', allow.value);
  report.push(`INBOUND_SENDER_ALLOWLIST: added ${allow.added.length} (${listOf(allow.value).length} entries in all; nothing removed)`);
} else {
  report.push('INBOUND_SENDER_ALLOWLIST: already has every alias, kept');
}

const missingTokens = TOKENS.filter((t) => !readEnvValue(next, t.key));
for (const t of TOKENS.filter((t) => !missingTokens.includes(t))) report.push(`${t.key}: already set, kept`);

if (dryRun) {
  for (const t of missingTokens) report.push(`${t.key}: would be created (role ${t.role}, label "${t.label}")`);
} else if (missingTokens.length > 0) {
  const db = createDb(need('DATABASE_URL'));
  const tenantId = need('TENANT_ID');
  try {
    for (const t of missingTokens) {
      const issued = await issueToken(db, { tenantId, label: t.label, role: t.role });
      next = setEnvValue(next, t.key, issued.token);
      report.push(`${t.key}: created ${issued.id} (role ${t.role}, label "${t.label}"); written to .env, not shown`);
    }
  } finally {
    await db.close();
  }
}

if (!dryRun && next !== content) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${envPath}.backup-${stamp}`;
  writeFileSync(backup, content);
  writeFileSync(`${envPath}.tmp`, next);
  renameSync(`${envPath}.tmp`, envPath);
  report.push(`old file kept as ${path.basename(backup)}`);
}

console.log(dryRun ? 'DRY RUN: nothing written, no token created.' : `Updated ${envPath}`);
for (const line of report) console.log(`  - ${line}`);
console.log('');
console.log('Gmail "Send mail as" aliases still to add by hand:');
console.log(`  operator account ${baseAddress(operator)}:`);
console.log(`    ${procurement}`);
console.log(`  simulator account ${baseAddress(simulator)}:`);
for (const alias of aliases) console.log(`    ${alias}`);
console.log('');
console.log(`Never sent to: ${leasing}`);
