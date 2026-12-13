import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { applyMigrations } from '../migrations.ts';
import { testDb } from './test-db.ts';

test('migrations: applies the repository migrations once, then skips them', async () => {
  const db = await testDb();
  try {
    const first = await applyMigrations(db);
    assert.deepEqual(first.applied, []);
    assert.deepEqual(first.skipped, [
      '001_platform_core.sql',
      '002_s1_intake.sql',
      '003_s1_pipeline.sql',
      '004_platform_hitl_dlq_llm.sql',
      '005_fix_baseline_urgency.sql',
      '006_platform_security_data.sql',
      '007_hitl_step_scope_erasure.sql',
      '008_ops_alert_state.sql',
      '009_s1_run_requests_view.sql',
      '010_mail_poller_status.sql',
      '011_inbound_addresses_per_system.sql',
      '012_s1_work_order_lookup_v1.sql',
      '013_s2_invoices.sql',
      '014_s1_property_lookup_v1.sql',
      '015_s3_leasing.sql',
      '016_s1_work_order_lookup_v2.sql',
      '017_s2_vendor_lookup_v1.sql',
      '018_s4_procurement.sql',
    ]);

    const tables = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN
         ('tenants','events','workflow_runs','workflow_steps','s1_requests','hitl_tasks')
       ORDER BY table_name`,
    );
    assert.deepEqual(
      tables.map((row) => row.table_name),
      ['events', 'hitl_tasks', 's1_requests', 'tenants', 'workflow_runs', 'workflow_steps'],
    );
  } finally {
    await db.close();
  }
});

test('migrations: a changed file is refused instead of silently re-applied', async () => {
  await mkdir(path.join(process.cwd(), 'tmp'), { recursive: true });
  const dir = await mkdtemp(path.join(process.cwd(), 'tmp', 'migration-checksum-'));
  const db = await testDb();
  try {
    const file = path.join(dir, '900_probe.sql');
    await writeFile(file, 'CREATE TABLE IF NOT EXISTS tmp_checksum_probe (id integer);');
    const first = await applyMigrations(db, dir);
    assert.deepEqual(first.applied, ['900_probe.sql']);

    await writeFile(file, 'CREATE TABLE IF NOT EXISTS tmp_checksum_probe (id integer); -- edited');
    await assert.rejects(() => applyMigrations(db, dir), /checksum mismatch/);
  } finally {
    await db.query('DELETE FROM schema_migrations WHERE version = $1', ['900_probe.sql']);
    await db.query('DROP TABLE IF EXISTS tmp_checksum_probe');
    await db.close();
  }
});
