/**
 * Guards on what S4 writes to a vendor (design §2, rules §4.6, AC-8). Code can
 * see an email address or a phone number in the scope of work; it cannot see a
 * tenant's name, which is why staff always see the email before it is sent.
 */
import { isNoReply, isOwnAddress } from '../../../platform/adapters/email/addresses.ts';

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
/** Seven digits or more, separated by at most two of: space, dot, dash, brackets. */
const PHONE = /\+?(?:\d[\s.\-()]{0,2}){6,}\d/;
/** Our own codes carry eight digits; they are not phone numbers. */
const CODES = /\b(?:MR|RFQ|PO)-\d{4}-\d{4,}(?:-[A-C])?\b/gi;

export type TenantDataFinding = 'email_address' | 'phone_number';

/** What in a scope of work looks like a tenant's contact details; empty when nothing does. */
export function tenantDataFindings(text: string): TenantDataFinding[] {
  const findings: TenantDataFinding[] = [];
  const withoutCodes = text.replace(CODES, ' ');
  if (EMAIL.test(withoutCodes)) findings.push('email_address');
  if (PHONE.test(withoutCodes)) findings.push('phone_number');
  return findings;
}

export type ScopeProblem = 'too_short' | 'too_long' | TenantDataFinding;

/** The scope of work a vendor will read: 20 to 4,000 characters, no contact details (design §2). */
export function scopeProblems(scope: string): ScopeProblem[] {
  const text = scope.trim();
  const problems: ScopeProblem[] = [];
  if (text.length < 20) problems.push('too_short');
  if (text.length > 4000) problems.push('too_long');
  return [...problems, ...tenantDataFindings(text)];
}

export type AddressProblem = 'invalid' | 'own_address' | 'no_reply' | 'duplicate';

/**
 * Whether a vendor address may receive an invitation (design §2): a real
 * address, not one of ours, not a no-reply box, and not already invited in
 * the same request.
 */
export function vendorAddressProblem(
  address: string,
  context: { ownAddresses: readonly string[]; invitedAddresses: readonly string[] },
): AddressProblem | null {
  const value = address.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return 'invalid';
  if (isOwnAddress(value, context.ownAddresses)) return 'own_address';
  if (isNoReply(value)) return 'no_reply';
  if (context.invitedAddresses.some((invited) => invited.trim().toLowerCase() === value)) return 'duplicate';
  return null;
}
