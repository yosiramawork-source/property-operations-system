import { loadConfig } from '../src/platform/config.ts';
import { reopenExpired } from '../src/platform/hitl/service.ts';
import { createDb } from '../src/platform/state/db.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/**
 * Human tasks that ran out of time (alert `hitl_expired`).
 *
 *   npm run hitl -- expired
 *       lists every EXPIRED run with its system and last task
 *   npm run hitl -- reopen <run_id> --actor "you@example.com" [--hours 24]
 *   npm run hitl -- reopen --all --actor "you@example.com" [--hours 24]
 *       gives the run back to a person with a new task (same question, new deadline)
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const command = process.argv[2];
const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  if (command === 'expired') {
    const rows = await db.query<{ id: string; system_key: string; updated_at: Date; reason: string | null; summary: string | null }>(
      `SELECT r.id, r.system_key, r.updated_at, t.reason, t.summary
         FROM workflow_runs r
         LEFT JOIN LATERAL (SELECT reason, summary FROM hitl_tasks h WHERE h.run_id = r.id ORDER BY created_at DESC LIMIT 1) t ON true
        WHERE r.status = 'EXPIRED' AND r.tenant_id = $1
        ORDER BY r.updated_at`,
      [config.tenantId],
    );
    console.log(JSON.stringify({ expired: rows.length, runs: rows }, null, 2));
  } else if (command === 'reopen') {
    const actor = arg('actor');
    const hours = Number(arg('hours') ?? '24');
    const all = process.argv.includes('--all');
    const runId = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
    if (!actor || (!all && !runId) || !Number.isFinite(hours) || hours <= 0) {
      console.error('usage: npm run hitl -- reopen <run_id>|--all --actor "you@example.com" [--hours 24]');
      process.exitCode = 2;
    } else {
      const ids = all
        ? (await db.query<{ id: string }>(`SELECT id FROM workflow_runs WHERE status = 'EXPIRED' AND tenant_id = $1 ORDER BY updated_at`, [config.tenantId])).map((r) => r.id)
        : [runId!];
      const reopened: { run_id: string; task_id: string }[] = [];
      const skipped: string[] = [];
      for (const id of ids) {
        const result = await reopenExpired(db, { runId: id, actor, expiresInHours: hours });
        if (result && result.tenantId === config.tenantId) reopened.push({ run_id: id, task_id: result.taskId });
        else skipped.push(id);
      }
      console.log(JSON.stringify({ reopened, skipped }, null, 2));
      if (skipped.length > 0) process.exitCode = 1;
    }
  } else {
    console.error('usage: npm run hitl -- expired | reopen <run_id>|--all --actor "you@example.com" [--hours 24]');
    process.exitCode = 2;
  }
} finally {
  await db.close();
}
