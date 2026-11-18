import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import { createSmtpSender } from '../src/platform/adapters/email/smtp-sender.ts';
import { runOnce } from '../src/platform/orchestration/worker.ts';
import { PIPELINES } from '../src/systems/s1-maintenance/steps/pipeline.ts';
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

const intervalMs = Number(process.env.WORKER_INTERVAL_MS ?? 2_000);
let stopping = false;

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
    const outcomes = await runOnce({ db, config, llm, mail }, PIPELINES, { limit: 20, shouldStop: () => stopping });
    for (const outcome of outcomes) {
      log('info', 'run.finished', {
        run_id: outcome.runId,
        status: outcome.status,
        steps: outcome.stepsRun.join(','),
      });
    }
  } catch (error) {
    log('error', 'worker.tick_failed', {
      error: errorMessage(error),
    });
  }
  await new Promise((resolve) => setTimeout(resolve, intervalMs));
}

await db.close();
log('info', 'worker.stopped', {});
