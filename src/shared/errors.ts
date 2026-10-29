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

export function classifyError(error: unknown): FailureClass {
  if (error instanceof AppError) return error.failureClass;
  return 'permanent';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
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
