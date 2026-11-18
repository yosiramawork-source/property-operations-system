/**
 * One command for a test session on the laptop (ADR-0009):
 *
 *   npm run session
 *
 * 1. Makes sure Docker is running (starts Docker Desktop on Windows).
 * 2. Starts the development database, waits until it is healthy, applies
 *    migrations.
 * 3. Checks the LLM gateway and the mail settings, and says what is wrong.
 * 4. Runs the poller, the worker and the operator pages together, with short
 *    readable log lines. Everything is also written to logs/session-<date>.log.
 *
 * Ctrl+C stops all three. The database keeps running.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { loadS1Config } from '../src/systems/s1-maintenance/domain/system-config.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const root = path.resolve(import.meta.dirname, '..');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message: string): void => console.log(`[session] ${message}`);

function quiet(command: string, args: string[]): { ok: boolean; out: string } {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  return { ok: result.status === 0, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

async function ensureDocker(): Promise<void> {
  if (quiet('docker', ['info']).ok) return;
  const desktop = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
  if (process.platform === 'win32' && existsSync(desktop)) {
    say('Docker is not running; starting Docker Desktop...');
    spawn(desktop, [], { detached: true, stdio: 'ignore' }).unref();
  } else {
    say('Docker is not running. Start it, then run this again.');
    process.exit(1);
  }
  for (let i = 0; i < 40; i += 1) {
    await sleep(3_000);
    if (quiet('docker', ['info']).ok) return;
  }
  say('Docker did not come up within 2 minutes. Open Docker Desktop and try again.');
  process.exit(1);
}

async function ensureDatabase(): Promise<void> {
  const up = quiet('docker', ['compose', 'up', '-d', 'postgres']);
  if (!up.ok) {
    say(`could not start the database:\n${up.out}`);
    process.exit(1);
  }
  for (let i = 0; i < 40; i += 1) {
    const health = quiet('docker', ['inspect', '-f', '{{.State.Health.Status}}', 'operator-platform-db']);
    if (health.out === 'healthy') break;
    if (i === 39) {
      say('the database did not become healthy within 2 minutes');
      process.exit(1);
    }
    await sleep(3_000);
  }
  const migrate = quiet('node', ['scripts/migrate.ts']);
  const summary = migrate.out.split('\n').pop() ?? '';
  if (!migrate.ok) {
    say(`migrations failed:\n${migrate.out}`);
    process.exit(1);
  }
  say(`database ready (${summary})`);
}

async function checkSettings(): Promise<void> {
  const config = loadConfig();
  if (config.llm.mode === 'openai' && config.llm.baseUrl) {
    try {
      const response = await fetch(`${config.llm.baseUrl.replace(/\/$/, '')}/models`, {
        headers: { authorization: `Bearer ${config.llm.apiKey ?? ''}` },
        signal: AbortSignal.timeout(5_000),
      });
      say(response.ok ? `LLM gateway ok (${config.llm.model})` : `WARNING: LLM gateway answered HTTP ${response.status}`);
    } catch {
      say(`WARNING: LLM gateway at ${config.llm.baseUrl} is not reachable. Start it, or emails will wait and then go to the DLQ.`);
    }
  } else {
    say('WARNING: LLM_MODE is not openai; the worker cannot process real mail');
  }
  // A coordinator on the system's own address only shows up when a run lands in
  // the DLQ (the notifier refuses to mail itself), so say it at the start.
  try {
    const db = createDb(config.databaseUrl);
    const s1 = await loadS1Config(db, config.tenantId);
    await db.close();
    const loops = [...s1.coordinatorEmails, ...s1.propertyManagerEmails].filter((a) => config.mail.selfAddresses.includes(a.toLowerCase()));
    if (loops.length > 0) say(`WARNING: ${loops.join(', ')} is the system's own address; coordinator alerts will fail. Use another address or a +alias.`);
  } catch (error) {
    say(`WARNING: could not read the tenant settings: ${(error as Error).message}`);
  }
  say(`mail: ${config.mail.mode}${config.mail.imap ? ` (${config.mail.imap.user})` : ''}, outgoing ${config.mail.smtp ? 'via ' + config.mail.smtp.host : 'NOT configured'}`);
  const allow = config.mail.senderAllowlist;
  say(allow.length > 0 ? `senders: only ${allow.join(', ')} (INBOUND_SENDER_ALLOWLIST); everything else is ignored` : 'senders: everyone (INBOUND_SENDER_ALLOWLIST is empty)');
}

/** Turns the JSON log lines into something a person can read at a glance. */
function readable(line: string): string {
  try {
    const entry = JSON.parse(line) as Record<string, unknown>;
    const time = typeof entry.timestamp === 'string' ? entry.timestamp.slice(11, 19) : '';
    const { timestamp: _t, level, event, ...rest } = entry;
    const details = Object.entries(rest)
      .filter(([key]) => key !== 'run_id')
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' ');
    const flag = level === 'error' ? ' ERROR' : level === 'warn' ? ' warn' : '';
    return `${time}${flag} ${String(event)} ${details}`.trimEnd();
  } catch {
    return line;
  }
}

function startAll(): void {
  mkdirSync(path.join(root, 'logs'), { recursive: true });
  const logFile = path.join(root, 'logs', `session-${new Date().toISOString().slice(0, 10)}.log`);
  const log = createWriteStream(logFile, { flags: 'a' });
  const children: ChildProcess[] = [];

  for (const [name, script] of [['poller', 'poll-email.ts'], ['worker', 'worker.ts'], ['pages ', 'serve.ts']] as const) {
    const child = spawn('node', [path.join('scripts', script)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    const pipe = (chunk: Buffer): void => {
      for (const line of chunk.toString().split(/\r?\n/).filter(Boolean)) {
        log.write(`${name.trim()} ${line}\n`);
        console.log(`[${name}] ${readable(line)}`);
      }
    };
    child.stdout?.on('data', pipe);
    child.stderr?.on('data', pipe);
    child.on('exit', (code) => console.log(`[${name}] stopped${code ? ` (exit ${code})` : ''}`));
  }

  // The server's cron runs alerts every 15 minutes (deploy/crontab.example);
  // do the same here, so a long run on the laptop also tests alert emails.
  const config = loadConfig();
  const alertsOn = config.mail.smtp !== null && config.opsAlertEmails.length > 0;
  const runAlerts = (): void => {
    const run = spawn('node', [path.join('scripts', 'alerts.ts'), '--notify'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    run.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/).filter(Boolean)) {
        log.write(`alerts ${line}\n`);
        try {
          const parsed = JSON.parse(line) as { alerts?: { code: string }[]; notify?: { emailed: boolean; newAlerts: string[]; resolved: string[] } };
          if (parsed.notify?.emailed) console.log(`[alerts] emailed: new ${parsed.notify.newAlerts.join(', ') || '-'}, resolved ${parsed.notify.resolved.join(', ') || '-'}`);
          else if (parsed.alerts) console.log(`[alerts] ${parsed.alerts.length === 0 ? 'all clear' : parsed.alerts.map((a) => a.code).join(', ')}`);
        } catch {
          console.log(`[alerts] ${line}`);
        }
      }
    });
    run.stderr?.on('data', (chunk: Buffer) => console.log(`[alerts] ${chunk.toString().trim()}`));
  };
  let alertTimer: NodeJS.Timeout | null = null;
  let firstAlertTimer: NodeJS.Timeout | null = null;
  if (alertsOn) {
    // The first check waits two minutes: right at start the poller has not
    // reported yet, and a check then would call it stale.
    firstAlertTimer = setTimeout(runAlerts, 2 * 60_000);
    alertTimer = setInterval(runAlerts, 15 * 60_000);
  }

  say('running. Operator pages: http://localhost:8787/ui');
  say(alertsOn ? `alert check every 15 minutes, emails to ${config.opsAlertEmails.join(', ')}` : 'alert emails off (set SMTP_HOST and OPS_ALERT_EMAILS to turn them on)');
  say(`full log: ${path.relative(root, logFile)}`);
  say('press Ctrl+C to stop the session');

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    say('stopping poller, worker and pages...');
    if (alertTimer) clearInterval(alertTimer);
    if (firstAlertTimer) clearTimeout(firstAlertTimer);
    for (const child of children) child.kill();
    setTimeout(() => process.exit(0), 2_000);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

/** Two sessions at once means two pollers and a pages server that cannot start. */
async function refuseIfAlreadyRunning(): Promise<void> {
  const port = loadConfig().internalApiPort;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2_000) });
    if (response.ok) {
      say(`another session is already running (the pages answer on port ${port}).`);
      say('Stop it first: press Ctrl+C in its window, or close that window. Then run this again.');
      process.exit(1);
    }
  } catch {
    // Nothing answers: the port is free.
  }
}

await refuseIfAlreadyRunning();
await ensureDocker();
await ensureDatabase();
await checkSettings();
startAll();
