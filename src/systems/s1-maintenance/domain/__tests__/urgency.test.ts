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
