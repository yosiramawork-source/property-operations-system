import { similarity } from '../../../shared/text.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { IssueCategory } from './extraction-schema.ts';

export type DuplicateCandidate = { requestId: string; score: number };

export const DUPLICATE_WINDOW_HOURS = 72;
export const DUPLICATE_THRESHOLD = 0.72;

/**
 * design §5. A candidate is only a candidate: nothing is merged without a
 * human decision, and a missing property is never a match (cross-property
 * fuzzy matching is how one broken tap becomes three work orders).
 */
export async function findDuplicateCandidates(
  db: Db,
  input: {
    tenantId: string;
    propertyId: string | null;
    category: IssueCategory;
    description: string;
    excludeRequestId?: string;
    now?: Date;
    windowHours?: number;
    threshold?: number;
  },
): Promise<DuplicateCandidate[]> {
  if (!input.propertyId) return [];

  const windowHours = input.windowHours ?? DUPLICATE_WINDOW_HOURS;
  const threshold = input.threshold ?? DUPLICATE_THRESHOLD;
  const since = new Date((input.now ?? new Date()).getTime() - windowHours * 3600 * 1000);

  const rows = await db.query<{ id: string; description_normalized: string | null; description_raw: string }>(
    `SELECT id, description_normalized, description_raw
       FROM s1_requests
      WHERE tenant_id = $1
        AND property_id = $2
        AND issue_category = $3
        AND opened_at >= $4
        AND status NOT IN ('closed','rejected','duplicate')
        AND ($5::text IS NULL OR id <> $5)
      ORDER BY opened_at DESC
      LIMIT 50`,
    [input.tenantId, input.propertyId, input.category, since, input.excludeRequestId ?? null],
  );

  const scored: DuplicateCandidate[] = [];
  for (const row of rows) {
    const score = similarity(input.description, row.description_normalized ?? row.description_raw);
    if (score >= threshold) scored.push({ requestId: row.id, score });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, 3);
}
