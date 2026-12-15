import { collapseWhitespace } from '../../../shared/text.ts';
import type { IssueCategory, Urgency } from './extraction-schema.ts';

export type UrgencyRule = { ruleId: string; keywords: string[]; minUrgency: Urgency };

/**
 * design §3. Rules may only raise urgency. A model (or a tenant config) can
 * never lower an `emergency` (systems/s1-maintenance/context/rules.md §1.1).
 * "asap" and "bocor" have one exception each, below.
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

/**
 * Two keywords that also turn up in ordinary requests (owner's decision of
 * 15 December 2026, ADR-0019 item 5). Both exceptions are narrow on purpose: a
 * sentence nobody thought of stays an emergency, and the model may still call
 * the exempt ones an emergency. They belong to the default rules only: a
 * tenant that adds one of these words itself gets it without an exception.
 */

/** "asap" is smoke in Indonesian and "as soon as possible" in English. */
const ASAP = /(?<![a-z0-9])asap(?![a-z0-9])/g;
/** "fix it ASAP": the words that stand right before the English meaning. Not "is", "the" or "of": those precede a noun. */
const BEFORE_ENGLISH_ASAP =
  /(?<![a-z0-9])(?:fix|fixed|repair|repaired|replace|replaced|resolve|resolved|sort|sorted|done|it|this|me|us|someone|somebody|help|please|call|come|reply|respond|response|attention|assistance|visit|technician|plumber|electrician|out|over|here|back|up|check|checked|look|looked|need|needed) asap(?![a-z0-9])/g;
const ENGLISH_WORDS = new Set(
  'the please is are was my our your i we you it this that and to for in on of at with has have not no can could would need needs fix repair someone send help thanks thank there since when from'.split(' '),
);
/** One of these and the text may be Indonesian. Words that are also English (air, unit, panel) are left out. */
const INDONESIAN_WORDS = new Set(
  (
    'ada dari di ke dan atau yang ini itu saya kami kita aku tolong mohon minta dengan sudah udah belum tidak tak gak ga nggak enggak bukan lagi masih juga sekali sangat ' +
    'keluar muncul masuk penuh tebal hitam putih bau banyak api terbakar kebakaran berasap asapnya mengepul listrik kabel lampu kompor mesin dapur kamar rumah ruang lantai gedung pintu jendela atap plafon ' +
    'pak bu bapak ibu mas mbak segera cepat bisa mau harus karena kalau sejak tadi sekarang pagi siang sore malam hari'
  ).split(' '),
);

/** Whether every "asap" in the text clearly means "as soon as possible". */
function asapIsEnglish(text: string): boolean {
  const words = new Set(text.split(/[^a-z0-9]+/));
  if ([...words].some((word) => INDONESIAN_WORDS.has(word))) return false;
  if ([...words].filter((word) => ENGLISH_WORDS.has(word)).length < 2) return false;
  return (text.match(ASAP) ?? []).length === (text.match(BEFORE_ENGLISH_ASAP) ?? []).length;
}

/** "AC bocor", "AC saya bocor", "AC-nya sudah bocor": nothing but small words in between, and no comma. */
const AC_LEAK = /(?<![a-z0-9])(?:ac|aircon|air conditioner)(?:[ -](?:nya|saya|kami|ini|itu|kamar|ruang|tamu|tidur|juga|sudah|masih|lagi|mulai|agak|sedikit|terus))*[ -]bocor(?![a-z0-9])/g;
const ANY_LEAK = /(?<![a-z0-9])bocor(?![a-z0-9])/;
/** Near electricity, or a lot of water: then a leaking AC is dangerous after all. */
const LEAK_DANGER = /listrik|kabel|stop ?kontak|colokan|ko[rn]slet|percik|setrum|nyetrum|lampu|genang|deras|mengalir|jebol|ambruk|runtuh|plafon|pipa|atap/;

/** Whether the only thing that leaks is an air conditioner, without a sign of danger. */
function onlyAcLeaks(text: string): boolean {
  return !LEAK_DANGER.test(text) && !ANY_LEAK.test(text.replace(AC_LEAK, ' '));
}

/** Default rule and keyword -> when it does not count, and what the text gets at least instead. */
const EXCEPTIONS: Readonly<Record<string, { applies: (text: string) => boolean; instead?: { urgency: Urgency; reason: string } }>> = {
  'gas_fire:asap': { applies: asapIsEnglish },
  'water:bocor': { applies: onlyAcLeaks, instead: { urgency: 'urgent', reason: 'rule:keyword:ac bocor' } },
};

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
      if (!new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(haystack)) return false;
      const exception = DEFAULT_URGENCY_RULES.includes(rule) ? EXCEPTIONS[`${rule.ruleId}:${needle}`] : undefined;
      if (!exception?.applies(haystack)) return true;
      if (exception.instead) raise(exception.instead.urgency, exception.instead.reason);
      return false;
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
