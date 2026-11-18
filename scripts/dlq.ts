/**
 * The dead-letter queue without SQL (runbook section 4.6):
 *
 *   npm run dlq                                                   what still needs a person
 *   npm run dlq -- replay <run_id|all> --actor you@example.com    run it again after the fix
 *   npm run dlq -- close <run_id> --actor you@example.com --reason "why"
 *                                                                 never run it again
 *
 * Every replay and close is written to audit_log with the actor.
 */
import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { closeDlq, listOpenDlq, replayDlq, settleReplayed } from '../src/platform/orchestration/dlq.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const [command = 'list', target] = process.argv.slice(2).filter((value, index, all) => !value.startsWith('--') && !all[index - 1]?.startsWith('--'));
const usage = [
  'usage:',
  '  npm run dlq',
  '  npm run dlq -- replay <run_id|all> --actor you@example.com',
  '  npm run dlq -- close <run_id> --actor you@example.com --reason "why it should not run again"',
].join('\n');

const db = createDb(loadConfig().databaseUrl);
try {
  if (command === 'list') {
    const settled = await settleReplayed(db);
    if (settled > 0) console.log(`${settled} replayed run(s) have finished; their DLQ items are closed.`);
    const open = await listOpenDlq(db);
    if (open.length === 0) {
      console.log('The DLQ is empty: no failed run needs a person.');
    } else {
      console.log(`${open.length} failed run(s) need a decision:`);
      for (const entry of open) {
        const hours = ((Date.now() - new Date(entry.createdAt).getTime()) / 3_600_000).toFixed(1);
        console.log(`  ${entry.runId}  ${entry.failureClass.padEnd(9)}  ${hours.padStart(5)} h  ${entry.reason.slice(0, 110)}`);
      }
      console.log('\nFix the cause first (runbook section 4), then replay; close only a run that must never run again.');
      console.log(usage);
    }
  } else if (command === 'replay') {
    const actor = arg('actor');
    if (!target || !actor) {
      console.error(usage);
      process.exitCode = 2;
    } else {
      const replayed = await replayDlq(db, { target, actor });
      console.log(
        replayed.length > 0
          ? `Replayed ${replayed.length} run(s): ${replayed.join(', ')}. The worker picks them up within seconds.`
          : 'Nothing replayed: no failed run matches.',
      );
    }
  } else if (command === 'close') {
    const actor = arg('actor');
    const reason = arg('reason');
    if (!target || !actor || !reason) {
      console.error(usage);
      process.exitCode = 2;
    } else {
      const closed = await closeDlq(db, { runId: target, actor, reason });
      console.log(closed > 0 ? `Closed ${closed} DLQ item(s) for ${target}; the run will not run again.` : `Nothing closed: no open DLQ item for ${target}.`);
    }
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} finally {
  await db.close();
}
