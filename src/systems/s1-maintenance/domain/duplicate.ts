import { similarity, tokens } from '../../../shared/text.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { IssueCategory } from './extraction-schema.ts';

export type DuplicateCandidate = { requestId: string; score: number };

export const DUPLICATE_WINDOW_HOURS = 72;
export const DUPLICATE_THRESHOLD = 0.72;

/** Below this many distinct words, "contained in the other text" says too little. */
const MIN_CONTAINED_TOKENS = 6;

/**
 * How alike two problem descriptions are, 0..1: the general text similarity,
 * or, when the shorter description has enough words, the share of its words
 * that appear in the longer one.
 *
 * A tenant who resends a request wraps the same report in new words ("Sorry,
 * sending this again", a signature), and the extraction does not always strip
 * them. In the first load test (18 November 2026) a resent "crack in the wall"
 * scored 0.68 on plain similarity, below the threshold: two work orders for one
 * crack. Containment catches that. It only ever proposes a candidate; a person
 * still decides (design §5).
 */
export function descriptionSimilarity(a: string, b: string): number {
  const plain = similarity(a, b);
  const setA = new Set(tokens(a));
  const setB = new Set(tokens(b));
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  if (small.size < MIN_CONTAINED_TOKENS) return plain;
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return Number(Math.max(plain, shared / small.size).toFixed(4));
}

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
    const score = descriptionSimilarity(input.description, row.description_normalized ?? row.description_raw);
    if (score >= threshold) scored.push({ requestId: row.id, score });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, 3);
}
