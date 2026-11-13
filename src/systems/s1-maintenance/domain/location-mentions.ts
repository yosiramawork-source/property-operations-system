import { normalizeAddress } from '../../../shared/text.ts';
import type { PropertyRow } from './property-match.ts';

export type LocationMentions = {
  /** Building labels the reporter named, as stored in the property master. */
  buildings: string[];
  /** Unit identifiers the reporter named, upper-cased for display. */
  units: string[];
  /** True when the message points at more than one building or unit. */
  multiple: boolean;
};

// A unit written with an explicit marker: "unit 4B", "apt 12A", "flat 5".
// The identifier must contain a digit, so "kamar mandi" or "flat roof" never
// count as a unit.
const MARKED_UNIT = /\b(?:unit|flat|apartment|apartemen)\s+([0-9]+[a-z]?|[a-z][0-9]+[a-z]?)\b/g;

// A unit identifier from the master that mixes letters and digits ("4B",
// "12A") is distinctive enough to count without a marker. Plain numbers ("5")
// are not: "5 days" or "since 7am" would look like units.
const DISTINCTIVE_UNIT = /^(?=.*[a-z])(?=.*[0-9])[a-z0-9]+$/;

type Span = { key: string; label: string; start: number; end: number };

function findPhrase(haystack: string, phrase: string): number[] {
  const positions: number[] = [];
  if (phrase === '') return positions;
  const padded = ` ${haystack} `;
  const needle = ` ${phrase} `;
  let from = 0;
  for (;;) {
    const index = padded.indexOf(needle, from);
    if (index === -1) return positions;
    positions.push(index);
    from = index + 1;
  }
}

/**
 * Which buildings and units does the message itself name? Deterministic, so a
 * request about two locations is never silently reduced to one by a model that
 * picked the first (docs/reports/eval-extract-v3.md §4).
 *
 * Only names from the tenant's own property master count as buildings; a unit
 * counts when it is written with a marker ("unit 4B") or is a distinctive
 * master unit identifier.
 */
export function findLocationMentions(sourceText: string, properties: readonly PropertyRow[]): LocationMentions {
  const text = normalizeAddress(sourceText);

  const spans: Span[] = [];
  for (const property of properties) {
    if (!property.is_active) continue;
    const key = normalizeAddress(property.label);
    const phrases = new Set([key, ...property.aliases.map((alias) => normalizeAddress(alias)), property.normalized_address]);
    for (const phrase of phrases) {
      for (const start of findPhrase(text, phrase)) {
        spans.push({ key, label: property.label, start, end: start + phrase.length });
      }
    }
  }
  // "Harbour View" inside "Harbour View Apartments" is the same mention, not a
  // second building: drop any span that sits inside a longer one.
  const kept = spans.filter(
    (span) =>
      !spans.some(
        (other) =>
          other !== span &&
          other.start <= span.start &&
          other.end >= span.end &&
          other.end - other.start > span.end - span.start,
      ),
  );
  const buildings = new Map<string, string>();
  for (const span of kept) buildings.set(span.key, span.label);

  const units = new Set<string>();
  for (const match of text.matchAll(MARKED_UNIT)) units.add(match[1]!);
  const tokens = new Set(text.split(' '));
  for (const property of properties) {
    if (!property.is_active || !property.unit_reference) continue;
    const unit = normalizeAddress(property.unit_reference);
    if (DISTINCTIVE_UNIT.test(unit) && tokens.has(unit)) units.add(unit);
  }

  return {
    buildings: [...buildings.values()].sort(),
    units: [...units].map((unit) => unit.toUpperCase()).sort(),
    multiple: buildings.size > 1 || units.size > 1,
  };
}
