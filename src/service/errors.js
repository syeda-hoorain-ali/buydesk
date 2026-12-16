/**
 * Result envelope and error helpers for the service layer.
 *
 * Every service method resolves to ONE of these shapes and never throws for
 * an expected failure (architecture contract):
 *   { ok: true,  data }
 *   { ok: false, error: { code, message, details? } }
 *
 * Inside the service we simply `throw new ServiceError(code, message)`; the
 * wrapper in src/service/index.js catches it and builds the envelope. Domain
 * functions (src/domain) throw plain Errors that carry a `code` property, and
 * those are converted the same way.
 */

/** Every error code a caller may see. Messages are written to be read aloud by an agent. */
export const ERROR_CODES = Object.freeze([
  'NOT_CONFIGURED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION', 'CONFLICT',
  'RATE_LIMITED', 'CONFIRMATION_REQUIRED', 'INVALID_TRANSITION',
]);

export class ServiceError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message human/agent readable explanation
   * @param {{details?:object, request?:{id:string, requestNo:string}}} [extra]
   *   `request` lets the wrapper attach the refused attempt to the right audit trail.
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.details = extra.details;
    this.request = extra.request;
  }
}

/** Successful envelope. */
export function ok(data) {
  return { ok: true, data };
}

/**
 * Turn a thrown error into a failure envelope, or return null when the error
 * is unexpected (a real bug or outage), which the caller rethrows.
 * @param {*} err
 */
export function toFailure(err) {
  if (!err || !ERROR_CODES.includes(err.code)) return null;
  const error = { code: err.code, message: err.message };
  if (err.details !== undefined) error.details = err.details;
  return { ok: false, error };
}

/** Shorthand used all over the services. */
export const fail = (code, message, extra) => new ServiceError(code, message, extra);

/** The one NOT_FOUND message, identical for "missing" and "not yours" (spec 11.3). */
export function notFound(what) {
  return new ServiceError('NOT_FOUND', `${what} was not found, or you do not have access to it.`);
}
