import { collapseWhitespace } from '../../../shared/text.ts';
import type { IssueCategory, Urgency } from './extraction-schema.ts';

export type UrgencyRule = { ruleId: string; keywords: string[]; minUrgency: Urgency };

/**
 * design §3. Rules may only raise urgency. A model (or a tenant config) can
 * never lower an `emergency` (systems/s1-maintenance/context/rules.md §1.1).
 */
export const DEFAULT_URGENCY_RULES: readonly UrgencyRule[] = [
  {
    ruleId: 'gas_fire',
    keywords: ['gas', 'smell of gas', 'kebakaran', 'fire', 'asap', 'smoke'],
    minUrgency: 'emergency',
  },
  {
    ruleId: 'water',
    keywords: ['flood', 'banjir', 'bocor', 'leak', 'water everywhere'],
    minUrgency: 'emergency',
  },
  {
    ruleId: 'power',
    keywords: ['no power', 'listrik mati', 'sparks', 'percikan', 'exposed wire'],
    minUrgency: 'emergency',
  },
  { ruleId: 'climate', keywords: ['no heat', 'no cooling', 'tidak dingin'], minUrgency: 'urgent' },
  { ruleId: 'access', keywords: ['lock', 'kunci', 'tidak bisa masuk', 'no access'], minUrgency: 'urgent' },
];

const RANK: Record<Urgency, number> = { routine: 0, urgent: 1, emergency: 2 };

export type UrgencyDecision = {
  urgency: Urgency;
  source: 'rule' | 'model';
  raisedBy: string[];
};

export function decideUrgency(input: {
  text: string;
  modelUrgency: Urgency;
  category: IssueCategory;
  rules?: readonly UrgencyRule[];
}): UrgencyDecision {
  const haystack = collapseWhitespace(input.text).toLowerCase();
  const rules = input.rules ?? DEFAULT_URGENCY_RULES;

  let urgency = input.modelUrgency;
  let source: 'rule' | 'model' = 'model';
  const raisedBy: string[] = [];

  const raise = (to: Urgency, reason: string): void => {
    if (RANK[to] > RANK[urgency]) {
      urgency = to;
      source = 'rule';
      raisedBy.push(reason);
    }
  };

  if (input.category === 'safety') raise('urgent', 'rule:category:safety');

  for (const rule of rules) {
    const hit = rule.keywords.find((keyword) => {
      const needle = keyword.toLowerCase();
      return new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(haystack);
    });
    if (hit) raise(rule.minUrgency, `rule:keyword:${hit}`);
  }

  return { urgency, source, raisedBy };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Tenant-provided keywords may only add rules, never remove defaults. */
export function mergeUrgencyRules(extra: readonly UrgencyRule[] | undefined): UrgencyRule[] {
  if (!extra || extra.length === 0) return [...DEFAULT_URGENCY_RULES];
  return [...DEFAULT_URGENCY_RULES, ...extra];
}
