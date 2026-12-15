/**
 * Simulated tenants for the laptop pilot (ADR-0009). Pure and deterministic:
 * the same seed and property master give the same emails, so a surprising
 * result can be replayed.
 *
 * Each scenario carries what we expect the system to do with it. Those are
 * expectations, not truths: they make disagreements visible in the simulation
 * report, where a person decides whether the system or the scenario is wrong.
 */
import type { IssueCategory, Urgency } from '../systems/s1-maintenance/domain/extraction-schema.ts';

export type Building = { label: string; units: string[] };
export type Language = 'en' | 'id';
export type Path = 'auto' | 'needs_info' | 'hitl';
export type ScenarioKind =
  | 'routine'
  | 'urgent'
  | 'emergency'
  | 'typo_building'
  | 'wrong_unit'
  | 'vague'
  | 'common_area'
  | 'two_locations'
  | 'duplicate';

export type Scenario = {
  kind: ScenarioKind;
  language: Language;
  reporter: string;
  subject: string;
  text: string;
  building: string | null;
  unit: string | null;
  expect: { path: Path; category: IssueCategory | null; urgency: Urgency; note?: string };
};

type Issue = {
  category: IssueCategory;
  urgency: Urgency;
  en: [subject: string, body: string];
  id: [subject: string, body: string];
};

// {u} unit, {b} building. Indonesian texts avoid "bocor" and "asap" unless the
// scenario is an emergency: both are emergency keywords (design.md §3).
const ISSUES: Record<'routine' | 'urgent' | 'emergency', Issue[]> = {
  routine: [
    { category: 'plumbing', urgency: 'routine',
      en: ['Dripping tap in unit {u}', 'Hi, the kitchen tap in unit {u} at {b} keeps dripping. Could someone take a look?'],
      id: ['Keran menetes unit {u}', 'Halo, keran di dapur unit {u} {b} terus menetes. Mohon dicek.'] },
    { category: 'plumbing', urgency: 'routine',
      en: ['Toilet keeps running', 'The toilet in unit {u}, {b} keeps running after flushing.'],
      id: ['Toilet terus mengalir', 'Toilet di unit {u} {b} airnya terus mengalir setelah disiram.'] },
    { category: 'electrical', urgency: 'routine',
      en: ['Bedroom light not working', 'The bedroom light in unit {u} at {b} stopped working. The bulb is new.'],
      id: ['Lampu kamar tidak menyala', 'Lampu kamar tidur di unit {u} {b} tidak menyala, padahal bohlamnya baru.'] },
    { category: 'appliance', urgency: 'routine',
      en: ['Oven not heating', 'The oven in unit {u} ({b}) does not heat up anymore.'],
      id: ['Oven tidak panas', 'Oven di unit {u} {b} sudah tidak panas lagi.'] },
    { category: 'appliance', urgency: 'routine',
      en: ['Washing machine error', 'The washing machine in unit {u} at {b} shows error E21 and will not drain.'],
      id: ['Mesin cuci error', 'Mesin cuci di unit {u} {b} muncul error E21 dan airnya tidak mau keluar.'] },
    { category: 'pest', urgency: 'routine',
      en: ['Cockroaches in the kitchen', 'We keep seeing cockroaches in the kitchen of unit {u}, {b}, mostly at night.'],
      id: ['Ada tikus', 'Ada tikus di bawah kasur di unit {u} {b}.'] },
    { category: 'structural', urgency: 'routine',
      en: ['Crack in the wall', 'A crack appeared in the living room wall of unit {u}, {b}.'],
      id: ['Dinding retak', 'Ada retakan di dinding ruang tamu unit {u} {b}.'] },
    { category: 'hvac', urgency: 'routine',
      en: ['Noisy air conditioner', 'The air conditioner in unit {u} at {b} still cools but makes a loud rattling noise.'],
      id: ['AC berisik', 'AC di unit {u} {b} masih dingin tapi bunyinya berisik sekali.'] },
  ],
  urgent: [
    { category: 'hvac', urgency: 'urgent',
      en: ['Air conditioner not working at all', 'The air conditioner in unit {u}, {b} is not working at all since this morning. It is very hot.'],
      id: ['AC mati total', 'AC di unit {u} {b} mati total sejak pagi, panas sekali.'] },
    { category: 'plumbing', urgency: 'urgent',
      en: ['No hot water', 'There is no hot water in unit {u} at {b}. Cold water is fine.'],
      id: ['Air panas mati', 'Air panas di unit {u} {b} mati, air dingin masih ada.'] },
    { category: 'other', urgency: 'urgent',
      en: ['Locked out', 'I am locked out of unit {u} at {b}, the lock is jammed.'],
      id: ['Kunci macet', 'Saya tidak bisa masuk ke unit {u} {b}, kuncinya macet.'] },
    { category: 'structural', urgency: 'urgent',
      en: ['Water through the ceiling', 'Water is coming through the ceiling of unit {u}, {b} whenever it rains.'],
      id: ['Plafon rembes saat hujan', 'Air masuk lewat plafon unit {u} {b} setiap kali hujan.'] },
  ],
  emergency: [
    { category: 'safety', urgency: 'emergency',
      en: ['Smell of gas', 'There is a strong smell of gas in the kitchen of unit {u}, {b}.'],
      id: ['Bau gas', 'Tercium bau gas yang kuat di dapur unit {u} {b}.'] },
    { category: 'plumbing', urgency: 'emergency',
      en: ['Water everywhere', 'A pipe burst in the bathroom of unit {u} at {b}, there is water everywhere.'],
      id: ['Banjir di kamar mandi', 'Pipa pecah di kamar mandi unit {u} {b}, airnya banjir ke lantai.'] },
    { category: 'electrical', urgency: 'emergency',
      en: ['Sparks from the socket', 'Sparks came out of the power socket in unit {u}, {b}.'],
      id: ['Percikan dari stopkontak', 'Ada percikan api dari stopkontak di unit {u} {b}.'] },
    { category: 'electrical', urgency: 'emergency',
      en: ['No power', 'There is no power in unit {u} at {b}, the whole unit is dark.'],
      id: ['Listrik mati', 'Listrik di unit {u} {b} mati total, semua gelap.'] },
  ],
};

const VAGUE: Record<Language, [string, string]> = {
  en: ['Problem', 'Hi, something is broken in my apartment, please send someone.'],
  id: ['Ada masalah', 'Halo, ada yang rusak di tempat saya, tolong kirim teknisi.'],
};
const COMMON_AREA: Record<Language, [string, string]> = {
  en: ['Rubbish in the hallway', 'Rubbish has been left in the hallway of {b} for three days.'],
  id: ['Sampah di lorong', 'Sampah di lorong {b} sudah tiga hari tidak diangkat.'],
};
const TWO_LOCATIONS: Record<Language, [string, string]> = {
  en: ['Two units affected', 'The hot water is out in unit {u1} at {b1} and also in unit {u2} at {b2}.'],
  id: ['Dua unit bermasalah', 'Air panas mati di unit {u1} {b1} dan juga di unit {u2} {b2}.'],
};

const REPORTERS = ['Sari', 'Budi', 'Ahmad', 'Emily', 'James', 'Priya', 'Wei', 'Maria', 'Dewi', 'Tom'];

// Weights per kind; duplicates need an earlier located scenario in the batch.
const WEIGHTS: [ScenarioKind, number][] = [
  ['routine', 10], ['urgent', 4], ['emergency', 3], ['typo_building', 2], ['wrong_unit', 2],
  ['vague', 2], ['common_area', 1], ['two_locations', 1], ['duplicate', 2],
];

/** mulberry32: small, fast, deterministic. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? `{${key}}`);
}

/** Plausible ways a tenant misspells a building: still recognisable, never exact. */
export function misspell(label: string, pick: number): string {
  const variants = [
    label.replace(/our/i, 'or'),
    label.replace(/Apartments$/i, 'Apartement').replace(/Flats$/i, 'Flat'),
    label.toLowerCase().replace(/s$/, ''),
    label.replace(/Apartments$/i, 'Apts').replace(/Flats$/i, 'flat'),
  ].filter((variant) => variant !== label);
  return variants[Math.floor(pick * variants.length)] ?? `${label}x`;
}

/** A unit that does not exist in the building: what a typo usually produces. */
function wrongUnit(building: Building, all: Set<string>, pick: number): string {
  const candidates = building.units
    .map((unit) => unit.replace(/B/i, '8').replace(/A/i, '4'))
    .concat(['99', '3C', '15'])
    .filter((unit) => !all.has(unit.toUpperCase()));
  return candidates[Math.floor(pick * candidates.length)] ?? '99';
}

export function generateScenarios(input: { seed: number; count: number; buildings: Building[] }): Scenario[] {
  const random = prng(input.seed);
  const pickOf = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const buildings = input.buildings.filter((b) => b.units.length > 0);
  if (buildings.length === 0) throw new Error('the property master has no units to write about');
  const allUnits = new Set(buildings.flatMap((b) => b.units.map((u) => u.toUpperCase())));
  const unitCount = new Map<string, number>();
  for (const b of buildings) for (const u of b.units) unitCount.set(u.toUpperCase(), (unitCount.get(u.toUpperCase()) ?? 0) + 1);
  // A unit that exists in only one building matches on its own; a shared one is a conflict.
  const locatedPath = (unit: string): Path => ((unitCount.get(unit.toUpperCase()) ?? 0) === 1 ? 'auto' : 'hitl');

  const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
  const chooseKind = (): ScenarioKind => {
    let roll = random() * total;
    for (const [kind, weight] of WEIGHTS) {
      roll -= weight;
      if (roll < 0) return kind;
    }
    return 'routine';
  };

  const out: Scenario[] = [];
  while (out.length < input.count) {
    let kind = chooseKind();
    const language: Language = random() < 0.35 ? 'id' : 'en';
    const reporter = pickOf(REPORTERS);
    const signOff = random() < 0.6 ? (language === 'id' ? `\n\nTerima kasih,\n${reporter}` : `\n\nThanks,\n${reporter}`) : '';
    const building = pickOf(buildings);
    const unit = pickOf(building.units);

    const located = out.filter((s) => s.kind !== 'duplicate' && s.building && s.unit && s.expect.path === 'auto');
    if (kind === 'duplicate' && located.length === 0) kind = 'routine';

    if (kind === 'routine' || kind === 'urgent' || kind === 'emergency') {
      const issue = pickOf(ISSUES[kind]);
      const [subject, body] = issue[language];
      let text = fill(body, { u: unit, b: building.label });
      let note: string | undefined;
      // "asap" is also Indonesian for smoke; in an English email it raises nothing (S1 design.md §3).
      if (kind === 'routine' && language === 'en' && random() < 0.12) {
        text += ' Please fix it asap.';
        note = 'contains the English "asap": the keyword rule must not raise it (design.md §3)';
      }
      out.push({
        kind, language, reporter, subject: fill(subject, { u: unit }), text: text + signOff,
        building: building.label, unit,
        expect: { path: locatedPath(unit), category: issue.category, urgency: issue.urgency, ...(note ? { note } : {}) },
      });
    } else if (kind === 'typo_building' || kind === 'wrong_unit') {
      const issue = pickOf(ISSUES.routine);
      const [subject, body] = issue[language];
      const spelt = misspell(building.label, random());
      const shownUnit = kind === 'wrong_unit' ? wrongUnit(building, allUnits, random()) : unit;
      out.push({
        kind, language, reporter, subject: fill(subject, { u: shownUnit }),
        text: fill(body, { u: shownUnit, b: spelt }) + signOff,
        building: building.label, unit: kind === 'wrong_unit' ? null : unit,
        expect: kind === 'wrong_unit'
          ? { path: 'hitl', category: issue.category, urgency: issue.urgency, note: `unit ${shownUnit} does not exist; may also end in needs_info if the building is not recognised` }
          : { path: locatedPath(unit), category: issue.category, urgency: issue.urgency, note: `building written as "${spelt}"` },
      });
    } else if (kind === 'vague') {
      const [subject, body] = VAGUE[language];
      out.push({ kind, language, reporter, subject, text: body + signOff, building: null, unit: null,
        expect: { path: 'needs_info', category: null, urgency: 'routine' } });
    } else if (kind === 'common_area') {
      const [subject, body] = COMMON_AREA[language];
      out.push({ kind, language, reporter, subject, text: fill(body, { b: building.label }) + signOff, building: building.label, unit: null,
        expect: { path: 'hitl', category: 'cleaning', urgency: 'routine', note: 'no building-level property row, so every unit of the building matches equally' } });
    } else if (kind === 'two_locations') {
      const other = buildings.find((b) => b.label !== building.label);
      const [subject, body] = TWO_LOCATIONS[language];
      const second = other ? { b: other.label, u: pickOf(other.units) } : { b: building.label, u: building.units.find((u) => u !== unit) ?? unit };
      out.push({ kind, language, reporter, subject,
        text: fill(body, { u1: unit, b1: building.label, u2: second.u, b2: second.b }) + signOff,
        building: building.label, unit,
        expect: { path: 'hitl', category: 'plumbing', urgency: 'urgent', note: 'two locations: deterministic check sends it to a person' } });
    } else {
      const original = pickOf(located);
      const prefix = original.language === 'id' ? 'Maaf, saya kirim lagi. ' : 'Sorry, sending this again. ';
      out.push({ kind: 'duplicate', language: original.language, reporter: original.reporter,
        subject: original.subject, text: prefix + original.text,
        building: original.building, unit: original.unit,
        expect: { path: 'hitl', category: original.expect.category, urgency: original.expect.urgency,
          note: 'same unit and wording as an earlier request: expected possible_duplicate, if the model gives the same category' } });
    }
  }
  return out;
}
