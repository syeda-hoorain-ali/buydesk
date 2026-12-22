/**
 * Result envelope and error helpers for the service layer.
 *
 * Every service method resolves to ONE of these shapes and never throws for
 * an expected failure (architecture contract):
 *   { ok: true,  data }
 *   { ok: false, error: { code, message, details? } }
 *
 * Inside the service we simply `throw new ServiceError(code, message)`; the
 * wrapper in src/service/index.ts catches it and builds the envelope. Domain
 * functions (src/domain) throw plain Errors that carry a `code` property, and
 * those are converted the same way.
 */

/** Every error code a caller may see. Messages are written to be read aloud by an agent. */
export const ERROR_CODES = Object.freeze([
  'NOT_CONFIGURED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'CONFLICT',
  'RATE_LIMITED', 'CONFIRMATION_REQUIRED', 'INVALID_TRANSITION',
] as const);

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The request an error is about, so the refusal lands in the right audit trail. */
export interface RequestRef {
  id: string;
  requestNo: string;
}

export interface ErrorExtra {
  details?: unknown;
  request?: RequestRef;
}

/** The two result shapes every service method resolves to. */
export interface Success<T> {
  ok: true;
  data: T;
}
export interface Failure {
  ok: false;
  error: { code: ErrorCode; message: string; details?: unknown };
}
export type Envelope<T> = Success<T> | Failure;

export class ServiceError extends Error {
  code: ErrorCode;
  details: unknown;
  request: RequestRef | undefined;

  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message human/agent readable explanation
   * @param {{details?:object, request?:{id:string, requestNo:string}}} [extra]
   *   `request` lets the wrapper attach the refused attempt to the right audit trail.
   */
  constructor(code: ErrorCode, message: string, extra: ErrorExtra = {}) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.details = extra.details;
    this.request = extra.request;
  }
}

/** Successful envelope. */
export function ok<T>(data: T): Success<T> {
  return { ok: true, data };
}

function isErrorCode(code: unknown): code is ErrorCode {
  return (ERROR_CODES as readonly unknown[]).includes(code);
}

/**
 * Turn a thrown error into a failure envelope, or return null when the error
 * is unexpected (a real bug or outage), which the caller rethrows.
 * @param {*} err
 */
export function toFailure(thrown: unknown): Failure | null {
  // Domain functions throw plain Errors with a `code`, so check the shape, not the class.
  const err = thrown as { code?: unknown; message: string; details?: unknown } | null | undefined;
  if (!err || !isErrorCode(err.code)) return null;
  const error: Failure['error'] = { code: err.code, message: err.message };
  if (err.details !== undefined) error.details = err.details;
  return { ok: false, error };
}

/** Shorthand used all over the services. */
export const fail = (code: ErrorCode, message: string, extra?: ErrorExtra): ServiceError => new ServiceError(code, message, extra);

/** The one NOT_FOUND message, identical for "missing" and "not yours" (spec 11.3). */
export function notFound(what: string): ServiceError {
  return new ServiceError('NOT_FOUND', `${what} was not found, or you do not have access to it.`);
}
