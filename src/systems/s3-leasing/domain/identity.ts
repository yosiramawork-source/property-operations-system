/**
 * Who a prospect is (design §7, S3-A3): the reply address, exactly. Names and
 * phone numbers are only hints for staff, never a reason to merge.
 */
import { norm } from './text.ts';

/** Lower case, no spaces: the form `contact_email_normalized` is stored in. */
export function normalizeEmail(address: string | null | undefined): string | null {
  if (!address) return null;
  const value = address.replace(/\s+/g, '').toLowerCase();
  return value.includes('@') ? value : null;
}

/** A name worth comparing: at least two words after `norm` ("Jordan Lee"), else null. */
export function normalizeName(name: string | null | undefined): string | null {
  if (!name) return null;
  const value = norm(name);
  return value.split(' ').filter(Boolean).length >= 2 ? value : null;
}

/** The last 8 digits of a phone number, or null when it has fewer than 8. */
export function phoneKey(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-8) : null;
}
