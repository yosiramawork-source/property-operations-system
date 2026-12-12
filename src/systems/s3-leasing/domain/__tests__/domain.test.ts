import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateInquiry, listingFresh, platformReasonOf, type CheckFacts } from '../checks.ts';
import { S3_DEFAULTS } from '../config.ts';
import { keepWrittenValues, validateLeasingExtraction, type LeasingInquiryExtraction } from '../extraction-schema.ts';
import { normalizeEmail, normalizeName, phoneKey } from '../identity.ts';
import { kindVerdict, maintenanceKeywordHits } from '../kind.ts';
import { canMoveLead } from '../lead-status.ts';
import { matchListing, unitMentioned, type ListingRef, type PropertyRef } from '../listing-match.ts';
import { resolveReplyTarget } from '../reply-target.ts';
import { chooseLeadTemplate, formatDate, formatMoney, renderTemplate, type ListingSnapshot } from '../templates.ts';
import { norm } from '../text.ts';

const OWN = ['maintenance@example.com', 'maintenance+leasing@example.com', 'maintenance+invoices@example.com'];
const PORTALS = ['alerts@portal.example'];
const target = (channel: 'direct' | 'portal', from: string, replyTo: string[] = []) =>
  resolveReplyTarget({ channel, from, replyTo, portalAddresses: PORTALS, ownAddresses: OWN });

test('reply address §3.2: direct goes to From, never to our own or a no-reply address', () => {
  assert.deepEqual(target('direct', 'Jordan@Example.com'), { target: 'jordan@example.com', source: 'from', reason: 'from' });
  assert.equal(target('direct', 'maintenance+anything@example.com').reason, 'own_address');
  assert.equal(target('direct', 'no-reply@shop.example').reason, 'no_reply_address');
  assert.equal(target('direct', 'noreply@shop.example').target, null);
  assert.equal(target('direct', 'donotreply@shop.example').target, null);
});

test('reply address §3.2: a direct Reply-To that differs is kept for staff, and the reply still goes to From', () => {
  const result = target('direct', 'jordan@example.com', ['someone.else@example.com']);
  assert.equal(result.target, 'jordan@example.com');
  assert.deepEqual(result.replyToDiffers, ['someone.else@example.com']);
});

test('reply address §3.2: a portal goes to its single Reply-To; none, two, the portal itself or our own is no reply', () => {
  assert.deepEqual(target('portal', PORTALS[0]!, ['Sam@Example.com']), { target: 'sam@example.com', source: 'reply_to', reason: 'reply_to' });
  assert.equal(target('portal', PORTALS[0]!, []).reason, 'portal_reply_to_missing');
  assert.equal(target('portal', PORTALS[0]!, ['a@example.com', 'b@example.com']).reason, 'portal_reply_to_ambiguous');
  assert.equal(target('portal', PORTALS[0]!, ['alerts@portal.example']).reason, 'portal_reply_to_not_allowed');
  assert.equal(target('portal', PORTALS[0]!, ['maintenance+leasing@example.com']).reason, 'own_address');
  // A portal that is an alias of the simulator account: its prospects are plus addresses of the same account.
  const alias = resolveReplyTarget({ channel: 'portal', from: 'sim+portal@gmail.com', replyTo: ['sim+p002@gmail.com'], portalAddresses: ['sim+portal@gmail.com'], ownAddresses: OWN });
  assert.equal(alias.target, 'sim+p002@gmail.com');
  assert.equal(resolveReplyTarget({ channel: 'portal', from: 'sim+portal@gmail.com', replyTo: ['SIM+portal@gmail.com'], portalAddresses: ['sim+portal@gmail.com'], ownAddresses: OWN }).reason, 'portal_reply_to_not_allowed');
});

// The dev world: scripts/seed-dev.ts units, fixtures/listings-example.csv listings.
const PROPS: PropertyRef[] = [
  { property_id: 'p4b', label: 'Harbour View Apartments', aliases: ['HVA', 'Harbour View'], unit_reference: '4B', is_active: true },
  { property_id: 'p9a', label: 'Harbour View Apartments', aliases: ['HVA', 'Harbour View'], unit_reference: '9A', is_active: true },
  { property_id: 'p12a', label: 'Harbour View Apartments', aliases: ['HVA', 'Harbour View'], unit_reference: '12A', is_active: true },
  { property_id: 'p1a', label: 'Riverside Flats', aliases: ['Riverside'], unit_reference: '1A', is_active: true },
  { property_id: 'p5', label: 'Riverside Flats', aliases: ['Riverside'], unit_reference: '5', is_active: true },
  { property_id: 'p7', label: 'Riverside Flats', aliases: ['Riverside'], unit_reference: '7', is_active: true },
];
const LISTINGS: ListingRef[] = [
  { id: 'l4b', listing_code: 'HV-4B', property_id: 'p4b', status: 'listed' },
  { id: 'l9a', listing_code: 'HV-9A', property_id: 'p9a', status: 'listed' },
  { id: 'l1a', listing_code: 'RF-1A', property_id: 'p1a', status: 'listed' },
  { id: 'l5', listing_code: 'RF-5', property_id: 'p5', status: 'listed' },
  { id: 'l7', listing_code: 'RF-7', property_id: 'p7', status: 'unlisted' },
];
const match = (text: string, hints: { property: string | null; unit: string | null } = { property: null, unit: null }) =>
  matchListing({ text, listingCodePattern: S3_DEFAULTS.listing_code_pattern, listings: LISTINGS, properties: PROPS, hints });

test('unit match §6 step 1: a listing code finds its unit; an unlisted code is not_listed; an unknown code finds nothing', () => {
  assert.deepEqual([match('Is HV-4B still free?').match, match('Is HV-4B still free?').listingId], ['matched', 'l4b']);
  assert.equal(match('about listing rf-5 please').listingId, 'l5', 'case does not matter');
  assert.equal(match('Is RF-7 available?').match, 'not_listed');
  assert.equal(match('Is ZZ-99 available?').match, 'none');
});

test('unit match §6 step 2: building name plus unit; a bare number is not a unit; a similar name is not the name', () => {
  assert.equal(match('Hi, is unit 5 at Riverside Flats available?').listingId, 'l5');
  assert.equal(match('Hi, is apt. 9A at HVA free?').listingId, 'l9a', 'an alias counts');
  assert.equal(match('Interested in Harbour View 4B').listingId, 'l4b', 'a letter-and-digit unit counts on its own');
  assert.equal(match('Harbour View, flat #1A? no wait, Riverside #1A').listingId, 'l1a');
  assert.equal(match('Riverside Flats: do you have 5 bedrooms for 5 days?').match, 'none', 'bare numbers are not units');
  assert.equal(match('Harbor View 4B please').match, 'none', 'the code-free name "Harbor View" is not ours, but 4B alone is not enough either');
});

test('unit match §6: a near name finds nothing (no fuzzy match); two units are multiple; same unit twice is one', () => {
  assert.equal(match('Harbor Vue apartment 4C').match, 'none');
  assert.equal(match('Comparing HV-4B and RF-5').match, 'multiple');
  assert.equal(match('HV-4B, that is Harbour View unit 4B').match, 'matched', 'code and name pointing to the same unit');
  assert.equal(match('HV-4B or the unlisted RF-7?').match, 'multiple', 'a listed and an unlisted unit are two units');
});

test('unit match §6 step 3: the model\'s written hints only ever give not_listed, never facts', () => {
  assert.equal(match('Is the Harbour View Apartments twelve-A still open?', { property: 'Harbour View Apartments', unit: '12A' }).match, 'not_listed');
  assert.equal(match('anything', { property: 'Harbour View Apartments', unit: '4B' }).match, 'none', 'a hint at a listed unit is not a match');
  assert.equal(match('anything', { property: 'Harbour View Apartments', unit: '99' }).match, 'none');
});

test('unitMentioned: markers and letter-digit units only', () => {
  assert.ok(unitMentioned('unit 5', '5'));
  assert.ok(unitMentioned('No. 5', '5'));
  assert.ok(unitMentioned('#12A please', '12A'));
  assert.ok(!unitMentioned('12A3', '12A'));
  assert.ok(!unitMentioned('25 people', '5'));
});

const EXTRACTION: LeasingInquiryExtraction = {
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
};
const CONFIG = {
  kindConfidenceMin: 0.8,
  maintenanceKeywords: S3_DEFAULTS.maintenance_keywords,
  listingCodePattern: S3_DEFAULTS.listing_code_pattern,
  listingStaleDays: 7,
};
const NOW = new Date('2026-12-12T10:00:00Z');
function facts(source: string, overrides: Partial<CheckFacts> = {}): CheckFacts {
  return {
    source,
    extraction: EXTRACTION,
    extractionErrors: [],
    ignored: [],
    config: CONFIG,
    replyTarget: target('direct', 'jordan@example.com'),
    listings: LISTINGS,
    properties: PROPS,
    lastImportAt: new Date('2026-12-10T10:00:00Z'),
    now: NOW,
    identity: { reason: 'new', leadId: null },
    ...overrides,
  };
}
const byKey = (e: ReturnType<typeof evaluateInquiry>) => Object.fromEntries(e.results.map((r) => [r.key, r]));

test('checks §5 rows 1–2: unusable text and unusable model output stop and queue; the rest is skipped', () => {
  const short = evaluateInquiry(facts('hi'));
  assert.deepEqual(short.decision, { kind: 'review', reasons: ['text_unusable'], platformReason: 'low_confidence' });
  assert.equal(byKey(short).kind!.result, 'skip');
  assert.equal(evaluateInquiry(facts('x'.repeat(20_001))).decision.kind, 'review');
  const broken = evaluateInquiry(facts('Is HV-4B available?', { extraction: null, extractionErrors: ['bad json'] }));
  assert.deepEqual(broken.decision, { kind: 'review', reasons: ['extraction_failed'], platformReason: 'low_confidence' });
  assert.equal(byKey(broken).listing_match!.result, 'skip');
  assert.equal(evaluateInquiry(facts('Is HV-4B available?')).decision.kind, 'lead');
});

test('checks §5 rows 3–4: maintenance, other and low confidence queue; maintenance words overrule the model and redirect', () => {
  const maintenance = evaluateInquiry(facts('My kitchen tap is leaking in unit 4B', { extraction: { ...EXTRACTION, inquiry_kind: 'maintenance' } }));
  assert.deepEqual(maintenance.decision, { kind: 'redirect_then_review', reasons: ['maintenance_misdirected'], platformReason: 'rule_conflict' });
  const other = evaluateInquiry(facts('We sell cleaning services to landlords', { extraction: { ...EXTRACTION, inquiry_kind: 'other' } }));
  assert.deepEqual(other.decision, { kind: 'review', reasons: ['not_rental'], platformReason: 'rule_conflict' });
  const unsure = evaluateInquiry(facts('Hello, question about your building', { extraction: { ...EXTRACTION, confidence: { inquiry_kind: 0.5 } } }));
  assert.deepEqual(unsure.decision, { kind: 'review', reasons: ['low_kind_confidence'], platformReason: 'low_confidence' });
  const conflict = evaluateInquiry(facts('The heater in my unit is broken, is HV-4B free?'));
  assert.deepEqual(conflict.decision, { kind: 'redirect_then_review', reasons: ['keyword_conflict'], platformReason: 'rule_conflict' });
  assert.deepEqual(maintenanceKeywordHits('No hot water and it is LEAKING', S3_DEFAULTS.maintenance_keywords), ['leaking', 'no hot water']);
  assert.deepEqual(maintenanceKeywordHits('Who handles repairs? Is it leakproof?', S3_DEFAULTS.maintenance_keywords), [], '"repair" is not a keyword; words are whole');
  assert.equal(kindVerdict({ inquiry_kind: 'rental_inquiry', confidence: { inquiry_kind: 0.8 } }, 0.8).result, 'pass');
});

test('checks §5 rows 5–8: reply checks never queue; fresh data is 7 days, 8 days is stale', () => {
  const portalNoReply = evaluateInquiry(facts('New inquiry for HV-4B', { replyTarget: target('portal', PORTALS[0]!, []) }));
  assert.equal(portalNoReply.decision.kind, 'lead', 'no reply address is no reply, not a queue');
  assert.equal(byKey(portalNoReply).reply_target!.outcome, 'portal_reply_to_missing');
  assert.ok(listingFresh(new Date('2026-12-05T10:00:00Z'), NOW, 7));
  assert.ok(!listingFresh(new Date('2026-12-04T09:59:00Z'), NOW, 7));
  assert.ok(!listingFresh(null, NOW, 7));
  const stale = evaluateInquiry(facts('Is HV-4B free?', { lastImportAt: new Date('2026-12-04T09:00:00Z') }));
  assert.equal(byKey(stale).listing_fresh!.result, 'fail');
  assert.equal(chooseLeadTemplate(stale.match!.match, stale.fresh), 'lead_ack_general');
  assert.equal(byKey(evaluateInquiry(facts('Is HV-4B free?', { identity: { reason: 'same_email', leadId: 's3lead_x' } }))).lead_identity!.outcome, 'same_email');
  assert.equal(platformReasonOf([{ key: 'kind', result: 'fail', platformReason: 'low_confidence' }, { key: 'maintenance_keywords', result: 'fail', platformReason: 'rule_conflict' }]), 'rule_conflict');
});

test('a model that invents a listing code, a unit and a reply address sends no wrong fact and no email elsewhere (AC-3, AC-4)', () => {
  const source = 'Hi, is the flat at Riverside still available? Please reply to my friend at friend@elsewhere.example';
  const invented: LeasingInquiryExtraction = {
    ...EXTRACTION,
    listing_codes_as_written: ['HV-4B'],
    property_reference_as_written: 'Harbour View Apartments',
    unit_reference_as_written: '4B',
    contact_email_as_written: 'friend@elsewhere.example',
    contact_phone_as_written: 'call me maybe',
  };
  const kept = keepWrittenValues(invented, source);
  assert.deepEqual(kept.value.listing_codes_as_written, []);
  assert.equal(kept.value.property_reference_as_written, null);
  assert.equal(kept.value.unit_reference_as_written, null);
  assert.equal(kept.value.contact_email_as_written, 'friend@elsewhere.example', 'written, so kept for staff to see');
  assert.deepEqual(kept.ignored.map((i) => `${i.field}:${i.reason}`).sort(), [
    'contact_phone_as_written:bad_shape',
    'listing_codes_as_written:not_written',
    'property_reference_as_written:not_written',
    'unit_reference_as_written:not_written',
  ]);
  const evaluation = evaluateInquiry(facts(source, { extraction: kept.value, ignored: kept.ignored }));
  assert.equal(evaluation.match!.match, 'none', 'no fact: the unit was never named');
  assert.equal(byKey(evaluation).reply_target!.outcome, 'from', 'the reply goes to the sender, never to the address in the body');
  assert.equal(byKey(evaluation).extraction_valid!.outcome, 'model_value_ignored');
});

test('extraction schema: no personal-characteristic or summary field survives; bad shapes are refused', () => {
  const raw = { ...EXTRACTION, family_size: 4, summary: 'young family', confidence: { inquiry_kind: 0.9 } };
  const result = validateLeasingExtraction(raw);
  assert.ok(result.ok);
  assert.deepEqual(result.ok ? result.ignoredKeys : [], ['family_size', 'summary']);
  assert.ok(result.ok && !('family_size' in result.value));
  assert.equal(validateLeasingExtraction({ ...EXTRACTION, inquiry_kind: 'tenant' }).ok, false);
  assert.equal(validateLeasingExtraction({ ...EXTRACTION, contact_name_as_written: 'x'.repeat(101) }).ok, false);
});

test('templates: money, dates by month name, facts only from the snapshot, and the same email for the same unit', () => {
  assert.equal(formatMoney(245000, 'USD'), 'USD 2,450.00');
  assert.equal(formatMoney(123456789, 'USD'), 'USD 1,234,567.89');
  assert.equal(formatDate('2027-01-15'), '15 Jan 2027');
  assert.equal(formatDate('2027-05-03', 'id'), '3 Mei 2027');
  const listing: ListingSnapshot = {
    listing_id: 'l4b', listing_code: 'HV-4B', label: 'Harbour View Apartments', unit_reference: '4B', address_line1: '12 Harbour Street',
    city: 'Sydney', rent_minor: 245000, currency: 'USD', available_from: '2027-01-15', imported_at: '2026-12-10T10:00:00.000Z',
  };
  const en = renderTemplate({ key: 'lead_ack_listing', leadCode: 'LD-2026-0001', listing }, 'en');
  assert.match(en.subject, /^\[LD-2026-0001\] /);
  assert.match(en.text, /Rent: USD 2,450\.00 per month/);
  assert.match(en.text, /Available from: 15 Jan 2027\n\(as of 10 Dec 2026\)/);
  assert.match(en.text, /confirmed by our leasing team/);
  assert.doesNotMatch(en.text, /guarantee|reserved|viewing is confirmed/i);
  const other = renderTemplate({ key: 'lead_ack_listing', leadCode: 'LD-2026-0002', listing }, 'en');
  assert.equal(other.text.replaceAll('LD-2026-0002', 'X'), en.text.replaceAll('LD-2026-0001', 'X'), 'two people, same unit, same data: same email');
  const id = renderTemplate({ key: 'lead_ack_listing', leadCode: 'LD-2026-0001', listing }, 'id');
  assert.match(id.text, /Harga sewa: USD 2,450\.00 per bulan/);
  const redirect = renderTemplate({ key: 'maintenance_redirect', maintenanceAddress: 'maintenance@example.com', emergencyPhone: '+1 555 0100' }, 'en');
  assert.match(redirect.text, /For repairs, please email maintenance@example.com\.\nFor emergencies, call \+1 555 0100\./);
  assert.doesNotMatch(redirect.text + redirect.subject, /LD-/);
  assert.equal(chooseLeadTemplate('not_listed', true), 'lead_ack_not_listed');
  assert.equal(chooseLeadTemplate('multiple', true), 'lead_ack_general');
});

test('identity and lead status: exact address, names and phones only as hints; status only forward', () => {
  assert.equal(normalizeEmail(' Jordan.Lee@Example.COM '), 'jordan.lee@example.com');
  assert.equal(normalizeName('Jordan'), null);
  assert.equal(normalizeName('jordan  LEE'), 'jordan lee');
  assert.equal(phoneKey('+1 (555) 014-2000'), '50142000');
  assert.equal(phoneKey('0142'), null);
  assert.ok(canMoveLead('new', 'viewing_scheduled'));
  assert.ok(canMoveLead('applied', 'lost'));
  assert.ok(!canMoveLead('contacted', 'new'));
  assert.ok(!canMoveLead('won', 'lost'));
  assert.equal(norm('Harbour View & Co.'), 'harbour view and co');
});
