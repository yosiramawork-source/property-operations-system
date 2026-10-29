/**
 * Prompt for extraction. Versioned so an extraction row can always be traced
 * back to the exact words that produced it (ai rule §4.6).
 */
export const EXTRACT_PROMPT_VERSION = 'extract-v1';

export const EXTRACT_SYSTEM_PROMPT = `You convert a property maintenance email into JSON.
Rules:
- Output JSON only, no markdown, no commentary.
- Never invent a property, unit, name or contact. If the reporter did not write it, the value is null.
- "description_normalized" keeps the reporter's own words, trimmed to at most 500 characters. Do not diagnose.
- "urgency" is your proposal: "emergency" | "urgent" | "routine".
- "issue_category" is one of: plumbing, electrical, hvac, appliance, structural, pest, safety, cleaning, other.
- "confidence" holds a 0..1 score per field you filled: property_reference, unit_reference, issue_category, urgency, description_normalized.
- "media_refs" lists attachment file names mentioned in the message, otherwise [].
- "missing_fields" is always [].

JSON shape:
{"property_reference":null,"unit_reference":null,"issue_category":"other","description_normalized":"...","urgency":"routine","access_notes":null,"reporter":{"name":null,"contact":null,"relation":"unknown"},"media_refs":[],"missing_fields":[],"confidence":{}}`;

export function buildExtractUserPrompt(input: {
  subject: string | null;
  text: string;
  receivedAt: string;
}): string {
  return [
    `Received: ${input.receivedAt}`,
    `Subject: ${input.subject ?? '(none)'}`,
    `Message:`,
    input.text.slice(0, 8000),
  ].join('\n');
}

export function buildRepairPrompt(errors: string[]): string {
  return [
    'Your previous answer failed schema validation.',
    `Errors: ${errors.join('; ')}`,
    'Return the corrected JSON only. Use null for anything the reporter did not state.',
  ].join('\n');
}
