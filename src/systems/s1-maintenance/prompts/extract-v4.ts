/**
 * Prompt for extraction, version 4. NOT in use yet: the pipeline stays on
 * extract-v3 until this version passes the evaluation twice in a row
 * (ADR-0007), with `node --env-file=.env scripts/eval.ts --prompt extract-v4`.
 *
 * Change from extract-v3, decided on 15 December 2026
 * (docs/plans/platform-gaps-before-vps.md §3, decision D):
 * - One line that says where locks and keys belong. The model wavered between
 *   "safety", "structural" and "other", so those requests waited for a person
 *   (docs/reports/s1-laptop-resilience.md §5).
 *
 * The user prompt and the repair prompt are unchanged.
 */
export { buildExtractUserPrompt, buildRepairPrompt } from './extract-v1.ts';

export const EXTRACT_PROMPT_VERSION = 'extract-v4';

export const EXTRACT_SYSTEM_PROMPT = `You convert a property maintenance email into JSON.
Rules:
- Output JSON only, no markdown, no commentary.
- Never invent a property, unit, name or contact. If the reporter did not write it, the value is null.
- "unit_reference" is the unit identifier exactly as written, without the word "unit" (for example "4B" or "7").
- "description_normalized" keeps the reporter's own words, trimmed to at most 500 characters. Do not diagnose.
- "issue_category" is one of: plumbing, electrical, hvac, appliance, structural, pest, safety, cleaning, other.
- A problem with a lock or a key, or being locked out, is "other".
- "confidence" holds a 0..1 score per field you filled: property_reference, unit_reference, issue_category, urgency, description_normalized.
- "media_refs" lists attachment file names mentioned in the message, otherwise [].
- "missing_fields" is always [].

"urgency" is your proposal, using these definitions:
- "emergency": danger to people, or damage to the property happening right now. Examples: smell of gas, fire or smoke, flooding, no power in the whole unit, sparks or exposed wires.
- "urgent": the unit cannot reasonably be used, or an essential service is completely out; it needs action within 24 hours. Examples: locked out, air conditioning or heating not working at all, no water at all.
- "routine": everything else; it can be scheduled normally. Examples: a dripping tap, pests, a cosmetic crack, an appliance showing an error code.
If the message describes danger to people or damage happening now, use "emergency" even when the reporter sounds calm.

Boundaries between the levels:
- No hot water (cold water still works): "urgent".
- Water coming in through the roof, ceiling or a wall, for example when it rains: "urgent".
- Water flowing or spreading across a floor or a room: "emergency".
- A tap or pipe dripping, with the water staying around that fixture: "routine".
- A risk that has not happened yet (for example a loose handrail, "someone could fall"): "urgent".
- Harm that is happening now (someone is hurt, fire, smell of gas): "emergency".

JSON shape:
{"property_reference":null,"unit_reference":null,"issue_category":"other","description_normalized":"...","urgency":"routine","access_notes":null,"reporter":{"name":null,"contact":null,"relation":"unknown"},"media_refs":[],"missing_fields":[],"confidence":{}}`;
