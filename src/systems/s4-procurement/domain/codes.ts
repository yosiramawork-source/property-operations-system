/**
 * Reference codes (design §2, §5.2): `RFQ-2026-0007` for a request,
 * `RFQ-2026-0007-B` for one vendor's invitation, `PO-2026-0003` for a purchase
 * order. A vendor only ever sees its own invitation code.
 */

export const SUFFIXES = ['A', 'B', 'C'] as const;
export type Suffix = (typeof SUFFIXES)[number];

const pad = (value: number): string => String(value).padStart(4, '0');

export function rfqCode(year: number, value: number): string {
  return `RFQ-${year}-${pad(value)}`;
}

export function invitationCode(rfqReference: string, suffix: Suffix): string {
  return `${rfqReference}-${suffix}`;
}

export function poCode(year: number, value: number): string {
  return `PO-${year}-${pad(value)}`;
}

/** The suffix of the n-th invited vendor (0-based); there is no fourth. */
export function suffixAt(index: number): Suffix {
  const suffix = SUFFIXES[index];
  if (!suffix) throw new Error('a request invites at most three vendors');
  return suffix;
}

/**
 * Invitation and PO codes written in a subject or a text, canonical, each once,
 * in order. Case and the number of leading zeros do not matter; a bare request
 * code without a vendor suffix is not an invitation code.
 */
export function findCodes(text: string): { invitations: string[]; purchaseOrders: string[] } {
  const invitations: string[] = [];
  const purchaseOrders: string[] = [];
  for (const match of text.matchAll(/\bRFQ-(\d{4})-(\d{4,})-([A-C])\b/gi)) {
    const code = `RFQ-${match[1]}-${pad(Number(match[2]))}-${match[3]!.toUpperCase()}`;
    if (!invitations.includes(code)) invitations.push(code);
  }
  for (const match of text.matchAll(/\bPO-(\d{4})-(\d{4,})\b/gi)) {
    const code = `PO-${match[1]}-${pad(Number(match[2]))}`;
    if (!purchaseOrders.includes(code)) purchaseOrders.push(code);
  }
  return { invitations, purchaseOrders };
}
