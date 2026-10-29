import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { checkAlerts } from '../src/platform/observability/metrics.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const alerts = await checkAlerts(db);
  console.log(JSON.stringify({ alerts }, null, 2));
  if (alerts.some((alert) => alert.severity === 'critical')) process.exitCode = 1;
} finally {
  await db.close();
}
