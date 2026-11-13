/**
 * Prompt for extraction, version 2. Versioned so an extraction row can always
 * be traced back to the exact words that produced it (ai rule §4.6).
 *
 * Changes from extract-v1, each from a failed case in
 * docs/reports/eval-extract-v1.md:
 * - Urgency levels are defined (systems/s1-maintenance/context/design.md §3).
 *   v1 only listed the three words, and the model over-escalated six routine
 *   cases to urgent.
 * - unit_reference is the identifier alone ("7", not "unit 7").
 *
 * The user prompt and the repair prompt are unchanged.
 */
export { buildExtractUserPrompt, buildRepairPrompt } from './extract-v1.ts';

export const EXTRACT_PROMPT_VERSION = 'extract-v2';

export const EXTRACT_SYSTEM_PROMPT = `You convert a property maintenance email into JSON.
Rules:
- Output JSON only, no markdown, no commentary.
- Never invent a property, unit, name or contact. If the reporter did not write it, the value is null.
- "unit_reference" is the unit identifier exactly as written, without the word "unit" (for example "4B" or "7").
- "description_normalized" keeps the reporter's own words, trimmed to at most 500 characters. Do not diagnose.
- "issue_category" is one of: plumbing, electrical, hvac, appliance, structural, pest, safety, cleaning, other.
- "confidence" holds a 0..1 score per field you filled: property_reference, unit_reference, issue_category, urgency, description_normalized.
- "media_refs" lists attachment file names mentioned in the message, otherwise [].
- "missing_fields" is always [].

"urgency" is your proposal, using these definitions:
- "emergency": danger to people, or damage to the property happening right now. Examples: smell of gas, fire or smoke, flooding, no power in the whole unit, sparks or exposed wires.
- "urgent": the unit cannot reasonably be used, or an essential service is completely out; it needs action within 24 hours. Examples: locked out, air conditioning or heating not working at all, no water at all.
- "routine": everything else; it can be scheduled normally. Examples: a dripping tap, pests, a cosmetic crack, an appliance showing an error code.
If the message describes danger to people or damage happening now, use "emergency" even when the reporter sounds calm.

JSON shape:
{"property_reference":null,"unit_reference":null,"issue_category":"other","description_normalized":"...","urgency":"routine","access_notes":null,"reporter":{"name":null,"contact":null,"relation":"unknown"},"media_refs":[],"missing_fields":[],"confidence":{}}`;
