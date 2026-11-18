import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { createServer } from '../src/platform/http/server.ts';
import { registerHttpOf } from '../src/platform/system-module.ts';
import { SYSTEMS } from '../src/systems/registry.ts';
import { log } from '../src/platform/observability/logger.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);
// Every registered system adds its own routes and pages (ADR-0011).
const app = createServer({ db, config }, registerHttpOf(SYSTEMS));

const server = app.listen(config.internalApiPort, () => {
  log('info', 'http.listening', { port: config.internalApiPort });
});

const shutdown = (): void => {
  server.close(() => {
    void db.close().then(() => process.exit(0));
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
