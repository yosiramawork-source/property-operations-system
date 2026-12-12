/**
 * Which unit the email is about, decided by code scanning the email's own
 * text against the tenant's listings (design §6, S3-A1). The model's choice
 * never decides a fact that is sent; it only helps find a unit that is not
 * listed (step 3). No fuzzy matching: a name that is only similar is a name
 * that was not mentioned (rules §1.6).
 */
import { containsPhrase, norm } from './text.ts';

export type ListingRef = { id: string; listing_code: string; property_id: string; status: 'listed' | 'unlisted' };

export type PropertyRef = { property_id: string; label: string; aliases: string[]; unit_reference: string | null; is_active: boolean };

export type ListingMatch = {
  match: 'matched' | 'not_listed' | 'multiple' | 'none';
  /** The listed listing, when `matched`. */
  listingId: string | null;
  detail: {
    codes_found: string[];
    codes_listed: string[];
    codes_unlisted: string[];
    by_name: string[];
    hint_unit: string | null;
    units: number;
  };
};

const MARKERS = ['unit', 'apt', 'apartment', 'flat', 'no'];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether the unit number is mentioned: after a marker ("unit 5", "apt. 4B",
 * "#12A"), or on its own when it mixes letters and digits ("4B"). A bare number
 * ("2 bedrooms", "5 days") is not a unit.
 */
export function unitMentioned(text: string, unit: string): boolean {
  const u = unit.trim().toLowerCase();
  if (u === '') return false;
  const lower = text.toLowerCase();
  const tail = `(?![\\p{L}\\p{N}])`;
  const head = `(?<![\\p{L}\\p{N}])`;
  const marked = new RegExp(`${head}(?:${MARKERS.join('|')})\\.?\\s*#?\\s*${escapeRegex(u)}${tail}|#\\s*${escapeRegex(u)}${tail}`, 'u');
  if (marked.test(lower)) return true;
  const mixed = /\p{L}/u.test(u) && /\p{N}/u.test(u);
  return mixed && new RegExp(`${head}${escapeRegex(u)}${tail}`, 'u').test(lower);
}

/** Whether the building is named: its label or one of its aliases as whole words. */
export function propertyNamed(normalizedText: string, property: Pick<PropertyRef, 'label' | 'aliases'>): boolean {
  return [property.label, ...property.aliases].some((name) => containsPhrase(normalizedText, norm(name)));
}

/** The listing codes written in the text, upper case, each once (step 1). */
export function findListingCodes(text: string, pattern: string): string[] {
  const found = text.match(new RegExp(pattern, 'gi')) ?? [];
  return [...new Set(found.map((code) => code.toUpperCase()))];
}

export function matchListing(input: {
  text: string;
  listingCodePattern: string;
  listings: readonly ListingRef[];
  properties: readonly PropertyRef[];
  /** Model hints, already checked to be written in the email; used only in step 3. */
  hints: { property: string | null; unit: string | null };
}): ListingMatch {
  const active = input.properties.filter((p) => p.is_active);
  const propertyById = new Map(active.map((p) => [p.property_id, p]));
  const byCode = new Map(input.listings.map((l) => [l.listing_code.toUpperCase(), l]));

  // Step 1: listing codes.
  const codesFound = findListingCodes(input.text, input.listingCodePattern);
  const codesListed: string[] = [];
  const codesUnlisted: string[] = [];
  const units = new Map<string, ListingRef | null>(); // property_id -> its listed listing, or null
  for (const code of codesFound) {
    const listing = byCode.get(code);
    if (!listing) continue;
    if (listing.status === 'listed') {
      codesListed.push(code);
      units.set(listing.property_id, listing);
    } else {
      codesUnlisted.push(code);
      if (!units.has(listing.property_id)) units.set(listing.property_id, null);
    }
  }

  // Step 2: building name plus unit, for each listed unit.
  const normalized = norm(input.text);
  const byName: string[] = [];
  for (const listing of input.listings) {
    if (listing.status !== 'listed') continue;
    const property = propertyById.get(listing.property_id);
    if (!property || !property.unit_reference) continue;
    if (propertyNamed(normalized, property) && unitMentioned(input.text, property.unit_reference)) {
      byName.push(listing.listing_code);
      units.set(listing.property_id, listing);
    }
  }

  const detail = { codes_found: codesFound, codes_listed: codesListed, codes_unlisted: codesUnlisted, by_name: byName, hint_unit: null as string | null, units: units.size };
  if (units.size > 1) return { match: 'multiple', listingId: null, detail };
  if (units.size === 1) {
    const listing = [...units.values()][0];
    return listing ? { match: 'matched', listingId: listing.id, detail } : { match: 'not_listed', listingId: null, detail };
  }

  // Step 3: the model's hints, both written in the email, naming exactly one active unit with no listed listing.
  if (input.hints.property && input.hints.unit) {
    const wantedName = norm(input.hints.property);
    const wantedUnit = input.hints.unit.trim().toLowerCase().replace(/^(?:unit|apt|apartment|flat|no|#)\.?\s*#?\s*/i, '');
    const listedUnits = new Set(input.listings.filter((l) => l.status === 'listed').map((l) => l.property_id));
    const candidates = active.filter(
      (p) =>
        [p.label, ...p.aliases].some((name) => norm(name) === wantedName) &&
        (p.unit_reference ?? '').trim().toLowerCase() === wantedUnit,
    );
    if (candidates.length === 1 && !listedUnits.has(candidates[0]!.property_id)) {
      detail.hint_unit = `${candidates[0]!.label} ${candidates[0]!.unit_reference}`;
      return { match: 'not_listed', listingId: null, detail };
    }
  }
  return { match: 'none', listingId: null, detail };
}
