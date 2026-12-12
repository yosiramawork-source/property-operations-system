import path from 'node:path';
import { loadConfig, type Config } from '../../../platform/config.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { routeEmail, type RouteOutcome } from '../../../platform/adapters/email/router.ts';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { emailHandlersOf, pipelinesOf } from '../../../platform/system-module.ts';
import { seedTenant, TEST_DATABASE_URL } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { SYSTEMS } from '../../registry.ts';
import { enableS3 } from '../state/tenant-setup.ts';

export const S1_ADDRESS = 'maintenance@example.com';
export const S3_ADDRESS = 'maintenance+leasing@example.com';
export const PORTAL = 'alerts@portal.example';

/** The S1 property master of every S3 test: two buildings, as in scripts/seed-dev.ts. */
export const UNITS = [
  { label: 'Harbour View Apartments', unit: '4B', aliases: ['HVA', 'Harbour View'], address: '12 Harbour Street', city: 'Sydney' },
  { label: 'Harbour View Apartments', unit: '9A', aliases: ['HVA', 'Harbour View'], address: '12 Harbour Street', city: 'Sydney' },
  { label: 'Harbour View Apartments', unit: '12A', aliases: ['HVA', 'Harbour View'], address: '12 Harbour Street', city: 'Sydney' },
  { label: 'Riverside Flats', unit: '1A', aliases: ['Riverside'], address: '99 River Road', city: 'Sydney' },
  { label: 'Riverside Flats', unit: '5', aliases: ['Riverside'], address: '99 River Road', city: 'Sydney' },
  { label: 'Riverside Flats', unit: '7', aliases: ['Riverside'], address: '99 River Road', city: 'Sydney' },
];

/** The vacancy list most tests import: three listed units. */
export const LISTINGS_CSV = [
  'listing_code,property_label,unit_reference,rent,currency,available_from',
  'HV-4B,Harbour View Apartments,4B,2450.00,USD,2027-01-15',
  'HV-9A,Harbour View Apartments,9A,2600.00,USD,2027-02-01',
  'RF-5,Riverside Flats,5,1800.00,USD,2027-01-05',
  '',
].join('\n');

export function s3TestConfig(tenantId: string, overrides: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    TENANT_ID: tenantId,
    INTERNAL_API_TOKEN: 'test-token',
    MAIL_MODE: 'fixture',
    FIXTURE_EMAIL_DIR: path.join(process.cwd(), 'fixtures', 'email'),
    ATTACHMENT_DIR: path.join(process.cwd(), 'tmp', 'attachments-s3'),
    SMTP_HOST: 'localhost',
    SMTP_FROM: S1_ADDRESS,
    SELF_ADDRESSES: S1_ADDRESS,
    COORDINATOR_EMAILS: 'coordinator@example.com',
    LLM_MODE: 'fake',
    LLM_MODEL: 'fake-model',
    ...overrides,
  });
}

/** S1 units written straight to S1's table: a test fixture, never S3 code (S3 rules §4.2). */
export async function addUnits(db: Db, tenantId: string, units = UNITS): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const unit of units) {
    const id = newId('s1prp');
    await db.query(
      `INSERT INTO s1_properties (id, tenant_id, source, label, unit_reference, address_line1, city, country, normalized_address, aliases)
       VALUES ($1,$2,'manual',$3,$4,$5,$6,'AU',$7,$8)`,
      [id, tenantId, unit.label, unit.unit, unit.address, unit.city, `${unit.address} ${unit.city}`.toLowerCase(), unit.aliases],
    );
    ids[`${unit.label}/${unit.unit}`] = id;
  }
  return ids;
}

/** A tenant with S1 (maintenance@) and its units, and S3 (maintenance+leasing@) with one registered portal. */
export async function seedS3(
  db: Db,
  tenantId: string,
  options: { s1Address?: string; s3Address?: string; portal?: string | null; locale?: string; units?: typeof UNITS } = {},
): Promise<Record<string, string>> {
  await seedTenant(db, { id: tenantId, inboundAddresses: [options.s1Address ?? S1_ADDRESS], ...(options.locale ? { locale: options.locale } : {}) });
  const ids = await addUnits(db, tenantId, options.units ?? UNITS);
  await enableS3(db, {
    tenantId,
    inboundAddresses: [options.s3Address ?? S3_ADDRESS],
    emergencyPhone: '+1 555 0100',
    portalSenders: options.portal === null ? [] : [{ key: 'sim_portal', address: options.portal ?? PORTAL }],
    actor: 'test',
  });
  return ids;
}

let messageCounter = 0;

export function leasingEmail(input: {
  text?: string | null;
  subject?: string;
  from?: string;
  fromName?: string | null;
  replyTo?: string[];
  to?: string[];
  messageId?: string;
  inReplyTo?: string | null;
  references?: string[];
  attachments?: InboundEmail['attachments'];
  date?: Date;
} = {}): InboundEmail {
  messageCounter += 1;
  return {
    messageId: input.messageId ?? `lead.${messageCounter}.${Date.now()}@mail.example`,
    from: { address: input.from ?? 'jordan.lee@example.com', name: input.fromName === undefined ? 'Jordan Lee' : input.fromName },
    to: (input.to ?? [S3_ADDRESS]).map((address) => ({ address, name: null })),
    replyTo: input.replyTo ?? [],
    subject: input.subject ?? 'Is HV-4B still available?',
    date: input.date ?? new Date(),
    text: input.text === undefined ? 'Hi, is the Harbour View unit 4B (HV-4B) still available? Could I view it this Saturday? Jordan Lee, +1 555 0142' : input.text,
    html: null,
    inReplyTo: input.inReplyTo ?? null,
    references: input.references ?? [],
    autoSubmitted: null,
    precedence: null,
    listId: null,
    contentType: null,
    attachments: input.attachments ?? [],
  };
}

/** A notification email from the registered portal, in the simulated format (design §3.1). */
export function portalEmail(input: { prospect?: string | null; name?: string; message?: string; listing?: string; messageId?: string; from?: string; replyTo?: string[] } = {}): InboundEmail {
  const prospect = input.prospect === undefined ? 'sam.taylor@example.com' : input.prospect;
  const listing = input.listing ?? 'Harbour View Unit 4B (Listing HV-4B)';
  return leasingEmail({
    from: input.from ?? PORTAL,
    fromName: 'Listing Portal',
    replyTo: input.replyTo ?? (prospect ? [prospect] : []),
    subject: `New inquiry: ${listing}`,
    text: [
      `Name: ${input.name ?? 'Sam Taylor'}`,
      `Email: ${prospect ?? '(not given)'}`,
      'Phone: +1 555 0199',
      `Message: ${input.message ?? 'Hi, is this unit still available? Could I view it this Saturday?'}`,
    ].join('\n'),
    ...(input.messageId ? { messageId: input.messageId } : {}),
  });
}

export type ExtractionSpec = Partial<{
  inquiry_kind: 'rental_inquiry' | 'maintenance' | 'other';
  listing_codes_as_written: string[];
  property_reference_as_written: string | null;
  unit_reference_as_written: string | null;
  contact_name_as_written: string | null;
  contact_phone_as_written: string | null;
  contact_email_as_written: string | null;
  move_in_as_written: string | null;
  viewing_preference_as_written: string | null;
  confidence: { inquiry_kind: number };
}>;

/** The model's answer, as a fake LLM returns it. */
export function extractionJson(spec: ExtractionSpec = {}): string {
  return JSON.stringify({
    inquiry_kind: 'rental_inquiry',
    listing_codes_as_written: [],
    property_reference_as_written: null,
    unit_reference_as_written: null,
    contact_name_as_written: null,
    contact_phone_as_written: null,
    contact_email_as_written: null,
    move_in_as_written: null,
    viewing_preference_as_written: null,
    confidence: { inquiry_kind: 0.95 },
    ...spec,
  });
}

export type S3Harness = {
  config: Config;
  llm: FakeLlmProvider;
  mail: FakeMailSender;
  send: (email: InboundEmail) => Promise<RouteOutcome>;
  drain: () => Promise<void>;
};

/** The real router and every registered pipeline, with a scripted model and a recording mail sender. */
export function s3Harness(db: Db, config: Config, llm: FakeLlmProvider, mail: FakeMailSender = new FakeMailSender()): S3Harness {
  return {
    config,
    llm,
    mail,
    send: (email) => routeEmail({ db, config }, email, emailHandlersOf(SYSTEMS)),
    async drain() {
      for (let round = 0; round < 10; round += 1) {
        const outcomes = await runOnce({ db, config, llm, mail }, pipelinesOf(SYSTEMS), { limit: 50 });
        if (outcomes.length === 0) return;
      }
      throw new Error('pipeline did not settle');
    },
  };
}

/** Moves every listing import into the past, so the data looks `days` old. */
export async function ageListings(db: Db, tenantId: string, days: number): Promise<void> {
  await db.query(`UPDATE s3_listing_imports SET applied_at = now() - make_interval(days => $2) WHERE tenant_id = $1`, [tenantId, days]);
}
