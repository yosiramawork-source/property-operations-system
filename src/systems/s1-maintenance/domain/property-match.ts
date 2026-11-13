import { normalizeAddress, similarity } from '../../../shared/text.ts';
import type { LocationMentions } from './location-mentions.ts';

export type PropertyRow = {
  id: string;
  label: string;
  unit_reference: string | null;
  normalized_address: string;
  aliases: string[];
  is_active: boolean;
};

export type ContactRow = {
  id: string;
  email: string | null;
  property_id: string | null;
  role: string;
};

export type MatchMethod = 'contact' | 'unit_exact' | 'label_exact' | 'address' | 'fuzzy';

export type MatchCandidate = { propertyId: string; score: number; method: MatchMethod };

export type PropertyMatchResult = {
  propertyId: string | null;
  score: number;
  method: MatchMethod | null;
  candidates: MatchCandidate[];
  conflict: boolean;
  /** Set when the message names more than one building or unit; forces a human. */
  locations?: LocationMentions;
};

export type MatchThresholds = { accept: number; conflictGap: number };

/**
 * design §4. Four attempts in order; the winner is the highest score. A score
 * below `accept` yields `propertyId: null` — guessing is forbidden
 * (systems/s1-maintenance/context/rules.md §2.1).
 */
export function matchProperty(input: {
  refs: { property: string | null; unit: string | null; contactEmail: string | null };
  properties: PropertyRow[];
  contacts: ContactRow[];
  thresholds: MatchThresholds;
}): PropertyMatchResult {
  const propertyRef = input.refs.property ? normalizeAddress(input.refs.property) : '';
  const unitRef = input.refs.unit ? normalizeAddress(input.refs.unit) : '';
  const email = input.refs.contactEmail ? input.refs.contactEmail.trim().toLowerCase() : '';

  const contactPropertyIds = new Set(
    input.contacts
      .filter((contact) => email !== '' && contact.email !== null && contact.email.toLowerCase() === email)
      .map((contact) => contact.property_id)
      .filter((id): id is string => id !== null),
  );

  const candidates: MatchCandidate[] = [];

  for (const property of input.properties) {
    if (!property.is_active) continue;

    let score = 0;
    let method: MatchMethod | null = null;

    const propertyUnit = property.unit_reference ? normalizeAddress(property.unit_reference) : '';
    const labels = [property.label, ...property.aliases].map((value) => normalizeAddress(value));

    if (unitRef !== '' && propertyUnit !== '' && unitRef === propertyUnit) {
      score = 1;
      method = 'unit_exact';
    } else if (propertyRef !== '' && labels.includes(propertyRef)) {
      score = 0.98;
      method = 'label_exact';
    } else if (propertyRef !== '' && property.normalized_address === propertyRef) {
      score = 0.95;
      method = 'address';
    } else if (propertyRef !== '') {
      const fuzzy = Math.max(
        ...labels.map((label) => similarity(propertyRef, label)),
        similarity(propertyRef, property.normalized_address),
      );
      if (fuzzy > 0.4) {
        score = Number(fuzzy.toFixed(3));
        method = 'fuzzy';
      }
    }

    // Sibling units share the building label. When the reporter named a unit,
    // a property with a different unit is a weak candidate, never a near-tie
    // that turns a clean request into a manual conflict.
    if (unitRef !== '' && propertyUnit !== '' && unitRef !== propertyUnit && method !== null) {
      score = Math.min(score, 0.6);
    }

    if (contactPropertyIds.has(property.id) && score < 0.9) {
      score = 0.9;
      method = 'contact';
    }

    if (method !== null) candidates.push({ propertyId: property.id, score, method });
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  const second = candidates[1];

  if (!top) {
    return { propertyId: null, score: 0, method: null, candidates: [], conflict: false };
  }

  const conflict =
    second !== undefined && second.score >= 0.5 && top.score - second.score < input.thresholds.conflictGap;

  const accepted = !conflict && top.score >= input.thresholds.accept;
  return {
    propertyId: accepted ? top.propertyId : null,
    score: top.score,
    method: accepted ? top.method : null,
    candidates: candidates.slice(0, 5),
    conflict,
  };
}
