import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pipeline } from '../../platform/orchestration/types.ts';
import { assertSystems, emailHandlersOf, pipelinesOf } from '../../platform/system-module.ts';
import { SYSTEMS } from '../registry.ts';

function pipeline(systemKey: string, eventType: string): Pipeline {
  return { systemKey, eventType, steps: [] };
}

test('registry: the deployment runs S1 to S4, each with its pipelines and its email handler', () => {
  assert.deepEqual(SYSTEMS.map((system) => system.key), ['s1-maintenance', 's2-invoices', 's3-leasing', 's4-procurement']);
  assert.deepEqual(
    pipelinesOf(SYSTEMS).map((p) => p.eventType).sort(),
    ['invoice.document.received', 'leasing.inquiry.received', 'maintenance.request.followup', 'maintenance.request.received', 'procurement.email.requested', 'procurement.message.received', 'procurement.reminder.due'],
  );
  assert.deepEqual(Object.keys(emailHandlersOf(SYSTEMS)), ['s1-maintenance', 's2-invoices', 's3-leasing', 's4-procurement']);
});

test('registry: two systems that would run each other\'s work are refused', () => {
  assert.throws(
    () => assertSystems([
      { key: 'a', pipelines: [] },
      { key: 'a', pipelines: [] },
    ]),
    /registered twice/,
  );
  assert.throws(
    () => assertSystems([{ key: 'a', pipelines: [pipeline('b', 'x.y.received')] }]),
    /says b but is registered by a/,
  );
  assert.throws(
    () => assertSystems([
      { key: 'a', pipelines: [pipeline('a', 'x.y.received')] },
      { key: 'b', pipelines: [pipeline('b', 'x.y.received')] },
    ]),
    /registered by a and b/,
  );
  const shared = SYSTEMS[0]!.notificationTables![0]!;
  assert.throws(
    () => assertSystems([
      { key: 'a', pipelines: [], notificationTables: [shared] },
      { key: 'b', pipelines: [], notificationTables: [shared] },
    ]),
    /notification table s1_notifications is registered by a and b/,
  );
});
