import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { createServer } from '../src/platform/http/server.ts';
import { registerS1Routes } from '../src/systems/s1-maintenance/http/routes.ts';
import { registerS1Ui } from '../src/systems/s1-maintenance/http/ui.ts';
import { log } from '../src/platform/observability/logger.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);
const app = createServer({ db, config }, (server, deps) => {
  registerS1Routes(server, deps);
  registerS1Ui(server, deps);
});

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
