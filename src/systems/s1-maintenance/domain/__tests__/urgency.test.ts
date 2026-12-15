import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideUrgency, DEFAULT_URGENCY_RULES } from '../urgency.ts';

const base = { modelUrgency: 'routine' as const, category: 'other' as const };

test('urgency: flood keyword raises a routine model proposal to emergency', () => {
  const decision = decideUrgency({ text: 'Water everywhere in the hallway, it is a flood', ...base });
  assert.equal(decision.urgency, 'emergency');
  assert.equal(decision.source, 'rule');
  assert.ok(decision.raisedBy.includes('rule:keyword:flood'));
});

test('urgency: gas smell is an emergency', () => {
  const decision = decideUrgency({ text: 'I can smell gas near the stove', ...base });
  assert.equal(decision.urgency, 'emergency');
});

test('urgency: power keywords are emergencies', () => {
  for (const text of ['no power since morning', 'ada percikan di stopkontak', 'exposed wire in the kitchen']) {
    assert.equal(decideUrgency({ text, ...base }).urgency, 'emergency', text);
  }
});

test('urgency: access problems are at least urgent', () => {
  assert.equal(decideUrgency({ text: 'I am locked out, the lock is broken', ...base }).urgency, 'urgent');
});

test('urgency: safety category is at least urgent', () => {
  const decision = decideUrgency({ text: 'handrail is loose', modelUrgency: 'routine', category: 'safety' });
  assert.equal(decision.urgency, 'urgent');
  assert.equal(decision.source, 'rule');
});

test('urgency: model may raise on its own but a rule never lowers it', () => {
  const raised = decideUrgency({ text: 'the heater makes a noise', modelUrgency: 'urgent', category: 'hvac' });
  assert.equal(raised.urgency, 'urgent');
  assert.equal(raised.source, 'model');
  assert.deepEqual(raised.raisedBy, []);

  const kept = decideUrgency({ text: 'the heater makes a noise', modelUrgency: 'emergency', category: 'hvac' });
  assert.equal(kept.urgency, 'emergency');
});

test('urgency: keyword matching respects word boundaries', () => {
  // "gas" inside "gasket" must not turn a routine request into an emergency.
  const decision = decideUrgency({ text: 'replace the gasket on the tap', ...base });
  assert.equal(decision.urgency, 'routine');
});

test('urgency: tenant keywords can be added without removing defaults', () => {
  const rules = [...DEFAULT_URGENCY_RULES, { ruleId: 'tenant', keywords: ['berasap'], minUrgency: 'emergency' as const }];
  const decision = decideUrgency({ text: 'kabel berasap', ...base, rules });
  assert.equal(decision.urgency, 'emergency');
  assert.equal(decideUrgency({ text: 'flood', ...base, rules }).urgency, 'emergency');
});

test('urgency: "ASAP" in a clearly English request is not smoke (decision B, 15 December 2026)', () => {
  for (const text of [
    'Please fix ASAP',
    'The tap in unit 4B is dripping. Please fix it asap. Thanks',
    'Hi, my dishwasher does not drain, can you send someone ASAP?',
    'Need a technician asap, the door handle is loose',
  ]) {
    const decision = decideUrgency({ text, ...base });
    assert.equal(decision.urgency, 'routine', text);
    assert.deepEqual(decision.raisedBy, [], text);
  }
});

test('urgency: every "asap" that is, or may be, smoke stays an emergency', () => {
  for (const text of [
    'Asap!',
    'ASAP UNIT 4B',
    'asap dari panel listrik',
    'Ada asap di dapur, please help',
    'Tolong cepat, asap hitam keluar dari AC',
    'Asap unit 4B please help me',
    'Asap please help us, unit 4B',
    'Please help asap. Asap tebal 12A',
    'There is asap in my unit, please send someone asap',
    'Kompor berasap, fix it asap',
    'Please fix the tap asap, I also smell smoke',
    'Please come asap, fire in the kitchen',
  ]) {
    assert.equal(decideUrgency({ text, ...base }).urgency, 'emergency', text);
  }
});

test('urgency: only an AC that leaks is at least urgent, not an emergency (decision C, 15 December 2026)', () => {
  for (const text of ['AC bocor', 'AC di unit 4B mati. AC saya bocor sejak kemarin', 'AC-nya sudah bocor lagi', 'Aircon kamar tidur bocor']) {
    const decision = decideUrgency({ text, ...base });
    assert.equal(decision.urgency, 'urgent', text);
    assert.deepEqual(decision.raisedBy, ['rule:keyword:ac bocor'], text);
  }
  // The model may still see more in it.
  assert.equal(decideUrgency({ text: 'AC bocor', modelUrgency: 'emergency', category: 'hvac' }).urgency, 'emergency');
});

test('urgency: every other leak stays an emergency, also next to an AC', () => {
  for (const text of [
    'Bocor!',
    'pipa bocor',
    'Atap bocor di kamar tidur',
    'Bocor di kamar mandi unit 4B, airnya sampai ke lantai',
    'AC mati dan pipa bocor',
    'AC bocor, kamar mandi juga bocor',
    'Ada AC, kamar bocor',
    'AC dan kulkas bocor',
    'AC bocor kena stop kontak',
    'AC bocor, airnya deras',
    'AC bocor sampai banjir',
    'AC bocor gas',
    'bocor gas',
    'water leak under the sink',
  ]) {
    assert.equal(decideUrgency({ text, ...base }).urgency, 'emergency', text);
  }
});

test('urgency: a tenant that adds one of these words itself gets it without the exception', () => {
  const rules = [...DEFAULT_URGENCY_RULES, { ruleId: 'water', keywords: ['bocor'], minUrgency: 'emergency' as const }];
  assert.equal(decideUrgency({ text: 'AC bocor', ...base, rules }).urgency, 'emergency');
});
