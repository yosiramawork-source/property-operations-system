/**
 * Money as integers (context/schema.md §1.5, S2 rules §1). The model copies an
 * amount exactly as written; this code turns it into minor units, or refuses.
 * No floating point anywhere: digits are joined as strings and read as BigInt.
 * Moved from S2 for S4 (ADR-0017 item 5); behaviour unchanged.
 */

/** ISO 4217 minor-unit exponents for the currencies a tenant can be configured with. */
export const CURRENCY_EXPONENT = {
  USD: 2,
  AUD: 2,
  NZD: 2,
  CAD: 2,
  SGD: 2,
  EUR: 2,
  GBP: 2,
  IDR: 2,
  JPY: 0,
} as const;

export type Currency = keyof typeof CURRENCY_EXPONENT;
export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_EXPONENT) as [Currency, ...Currency[]];

const DOLLAR_CURRENCIES = new Set<string>(['USD', 'AUD', 'NZD', 'CAD', 'SGD']);

export type NumberFormat = { decimal: '.' | ','; group: ',' | '.' | ' ' | "'" | '' };

export type AmountResult =
  | { ok: true; minor: number }
  | { ok: false; reason: 'empty' | 'negative' | 'not_a_number' | 'too_many_decimals' | 'too_large' };

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function exponentOf(currency: string): number {
  return CURRENCY_EXPONENT[currency as Currency] ?? 2;
}

/**
 * "1,250.00" → 125000 (USD, decimal "."). Currency symbols and codes around
 * the number are ignored; a minus sign or brackets mean a negative amount,
 * which S2 never treats as an ordinary invoice line.
 */
export function parseAmount(written: string, format: NumberFormat, exponent: number): AmountResult {
  let value = written.trim();
  if (value === '') return { ok: false, reason: 'empty' };
  if (/^\(.*\)$/.test(value) || /^-|-$|^[^\d]*-\s*\d/.test(value) || /\bCR\b/i.test(value)) {
    return { ok: false, reason: 'negative' };
  }
  // Strip what can surround a number: currency codes and symbols, spaces.
  value = value.replace(/^[A-Za-z$€£¥\s]*?(?=\d)/, '').replace(/(?<=\d)[A-Za-z$€£¥\s]*$/, '');
  if (format.group === ' ') value = value.replace(/\s/g, ' ');

  // Grouping must look like grouping: "1,250.00" yes, "1,25" no. Without this
  // check a European "1,25" would silently become 125.00 under a US format.
  const g = escapeRegex(format.group);
  const d = escapeRegex(format.decimal);
  const plain = new RegExp(`^\\d+(${d}\\d+)?$`);
  const grouped = format.group === '' ? null : new RegExp(`^\\d{1,3}(${g}\\d{3})+(${d}\\d+)?$`);
  if (!plain.test(value) && !(grouped?.test(value) ?? false)) return { ok: false, reason: 'not_a_number' };
  if (format.group !== '') value = value.split(format.group).join('');
  if (format.decimal === ',') value = value.replace(',', '.');

  const [whole, fraction = ''] = value.split('.') as [string, string?];
  if (fraction.length > exponent) return { ok: false, reason: 'too_many_decimals' };
  const minor = BigInt(whole + fraction.padEnd(exponent, '0'));
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: 'too_large' };
  return { ok: true, minor: Number(minor) };
}

/** 125000 → "1250.00": the form used in CSV and on the pages (no grouping, "." as decimal). */
export function formatMinor(minor: number, exponent: number): string {
  const negative = minor < 0;
  const digits = String(Math.abs(minor)).padStart(exponent + 1, '0');
  const whole = exponent === 0 ? digits : digits.slice(0, -exponent);
  const fraction = exponent === 0 ? '' : `.${digits.slice(-exponent)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

export type CurrencyResult =
  | { ok: true; currency: string; assumed: boolean }
  | { ok: false; written: string };

/**
 * What currency the invoice is in. A bare "$" means the tenant's own dollar;
 * no currency at all means the tenant's currency, recorded as an assumption.
 */
export function resolveCurrency(written: string | null, tenantCurrency: string): CurrencyResult {
  const value = (written ?? '').trim();
  if (value === '') return { ok: true, currency: tenantCurrency, assumed: true };
  const code = value.toUpperCase().match(/\b[A-Z]{3}\b/)?.[0];
  if (code && code in CURRENCY_EXPONENT) return { ok: true, currency: code, assumed: false };
  if (/^US\s?\$$/i.test(value)) return { ok: true, currency: 'USD', assumed: false };
  if (/^A\s?\$$/i.test(value)) return { ok: true, currency: 'AUD', assumed: false };
  if (value === '$') {
    return DOLLAR_CURRENCIES.has(tenantCurrency) ? { ok: true, currency: tenantCurrency, assumed: false } : { ok: false, written: value };
  }
  if (value === '€') return { ok: true, currency: 'EUR', assumed: false };
  if (value === '£') return { ok: true, currency: 'GBP', assumed: false };
  if (/^rp\.?$/i.test(value)) return { ok: true, currency: 'IDR', assumed: false };
  return { ok: false, written: value };
}

/**
 * quantity × unit price, compared with the line amount. Exact arithmetic on
 * scaled integers; a difference of up to `toleranceMinor` (rounding) passes.
 */
export function lineProductMatches(quantity: string, unitPriceMinor: number, amountMinor: number, toleranceMinor = 1): boolean | null {
  const match = quantity.trim().replace(/,/g, '').match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const decimals = match[2] ?? '';
  const scale = 10n ** BigInt(decimals.length);
  const scaledQuantity = BigInt(match[1]! + decimals);
  const product = scaledQuantity * BigInt(unitPriceMinor);
  const expected = BigInt(amountMinor) * scale;
  const difference = product > expected ? product - expected : expected - product;
  return difference <= BigInt(toleranceMinor) * scale;
}
