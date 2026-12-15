/**
 * Error taxonomy from context/design.md §3.5. The class decides retry policy,
 * so it is data, not a comment.
 */
export type FailureClass = 'transient' | 'auth' | 'validation' | 'business_rule' | 'permanent';

export class AppError extends Error {
  readonly failureClass: FailureClass;
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, failureClass: FailureClass, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.failureClass = failureClass;
    this.details = details;
  }
}

export class TransientError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'transient', details);
  }
}

export class AuthError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'auth', details);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'validation', details);
  }
}

export class BusinessRuleError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'business_rule', details);
  }
}

export class PermanentError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'permanent', details);
  }
}

/**
 * A versioned view another system publishes is missing or has changed
 * (ADR-0011). Permanent for the worker: the run goes to the DLQ. The server
 * answers 503 `contract_broken`, because the request itself was fine.
 */
export class ContractBrokenError extends PermanentError {
  constructor(view: string, cause: unknown) {
    super(`contract ${view} is broken: ${errorMessage(cause)}`, { contract: view });
  }
}

/** 42P01 undefined_table, 42703 undefined_column: what a query on a broken contract fails with. */
export function isBrokenContract(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '42P01' || code === '42703';
}

/** PostgreSQL states that mean "try again", not "this can never work". */
const TRANSIENT_SQLSTATES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '55P03', // lock_not_available
  '57014', // query_canceled (statement timeout)
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ENOTFOUND', // no DNS while the network is down (chaos test S1-C5), or a stopped container
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/**
 * Infrastructure hiccups that reach a step as a plain driver error: a dropped
 * connection, a statement timeout, a deadlock. They carry no failure class of
 * their own, and treating them as permanent sent a healthy request to the DLQ
 * because the database blinked.
 */
export function isTransientInfrastructureError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string') {
    if (TRANSIENT_NETWORK_CODES.has(candidate.code)) return true;
    if (TRANSIENT_SQLSTATES.has(candidate.code)) return true;
    // Class 08 is "connection exception" in every flavour.
    if (/^08[0-9A-Z]{3}$/.test(candidate.code)) return true;
  }
  if (typeof candidate.message === 'string') {
    return /connection terminated|timeout exceeded when trying to connect/i.test(candidate.message);
  }
  return false;
}

export function classifyError(error: unknown): FailureClass {
  if (error instanceof AppError) return error.failureClass;
  if (isTransientInfrastructureError(error)) return 'transient';
  return 'permanent';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    // IMAP says why a command failed in `responseText` ("Invalid credentials"),
    // while the message is only "Command failed".
    const response = (error as { responseText?: unknown }).responseText;
    if (error.message && typeof response === 'string' && response && !error.message.includes(response)) {
      return `${error.message}: ${response}`;
    }
    if (error.message) return error.message;
    // Node reports a refused connection to several addresses (::1 and
    // 127.0.0.1) as an AggregateError with an empty message: the chaos tests of
    // 18 November 2026 logged `error=` and nothing else while the database was
    // down. The useful part is in its code and its inner errors.
    const code = (error as { code?: unknown }).code;
    const inner = error instanceof AggregateError ? error.errors.map(errorMessage).filter(Boolean) : [];
    const head = typeof code === 'string' ? code : error.name;
    return inner.length > 0 ? `${head} (${inner.join('; ')})` : head;
  }
  return String(error);
}

/** Postgres unique-violation check, used where a constraint IS the guard. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: string; constraint?: string };
  if (candidate.code !== '23505') return false;
  if (!constraint) return true;
  return candidate.constraint === constraint;
}
