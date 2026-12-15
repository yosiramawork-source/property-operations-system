/**
 * Why an item went to the review queue, in the system's own words. Timeline
 * rows from before 15 December 2026 hold the platform's broad category in
 * `reason` (for example `low_confidence`); their payload already had the real
 * reasons, so old rows read correctly as well.
 */
export function timelineReason(event: { event_type: string; reason: string | null; payload: { reasons?: string[] } | null }): string {
  const own = event.event_type === 'review_opened' ? event.payload?.reasons : undefined;
  return own && own.length > 0 ? own.join(', ') : (event.reason ?? '');
}
