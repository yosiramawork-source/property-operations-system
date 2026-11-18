import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import { createSmtpSender } from '../src/platform/adapters/email/smtp-sender.ts';
import { nextTickDelayMs, runOnce } from '../src/platform/orchestration/worker.ts';
import { pipelinesOf } from '../src/platform/system-module.ts';
import { SYSTEMS } from '../src/systems/registry.ts';
import { log } from '../src/platform/observability/logger.ts';
import { errorMessage } from '../src/shared/errors.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);
const llm = createProvider(config);
const mail = createSmtpSender(config.mail.smtp ?? {
  host: 'localhost',
  port: 2525,
  secure: false,
  user: null,
  password: null,
  from: config.mail.selfAddresses[0] ?? 'maintenance@localhost',
});

// Every registered system's pipelines; a run is matched to its pipeline by event type (ADR-0011).
const pipelines = pipelinesOf(SYSTEMS);
const intervalMs = Number(process.env.WORKER_INTERVAL_MS ?? 2_000);
let stopping = false;
let failures = 0;

process.on('SIGTERM', () => {
  stopping = true;
  log('info', 'worker.stopping', { signal: 'SIGTERM' });
});
process.on('SIGINT', () => {
  stopping = true;
  log('info', 'worker.stopping', { signal: 'SIGINT' });
});

while (!stopping) {
  try {
    const outcomes = await runOnce({ db, config, llm, mail }, pipelines, { limit: 20, shouldStop: () => stopping });
    for (const outcome of outcomes) {
      log('info', 'run.finished', {
        run_id: outcome.runId,
        status: outcome.status,
        steps: outcome.stepsRun.join(','),
      });
    }
    if (failures > 0) log('info', 'worker.recovered', { after_failed_ticks: failures });
    failures = 0;
  } catch (error) {
    failures += 1;
    log('error', 'worker.tick_failed', {
      error: errorMessage(error),
      next_try_in_ms: nextTickDelayMs(failures, intervalMs),
    });
  }
  await new Promise((resolve) => setTimeout(resolve, nextTickDelayMs(failures, intervalMs)));
}

await db.close();
log('info', 'worker.stopped', {});
