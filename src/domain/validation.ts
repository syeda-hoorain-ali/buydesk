/**
 * Input validation for tool and action inputs (spec 11.3). Each function
 * returns the cleaned value or throws an Error with code "VALIDATION" whose
 * message names the field, written so an agent can read it aloud.
 */
import { daysBetween, parseDate } from './dates';
import { MAX_UNIT_PRICE_MINOR, toMinor } from './money';

// `never` tells TypeScript that code after a fail() call is unreachable.
function fail(field: string, why: string): never {
  throw Object.assign(new Error(`${field}: ${why}`), { code: 'VALIDATION' });
}

// Overloads: a required string always comes back as a string; an optional one may be undefined.
export function validateString(field: string, v: unknown, opts?: { max?: number; required?: true }): string;
export function validateString(field: string, v: unknown, opts: { max?: number; required?: boolean }): string | undefined;
export function validateString(
  field: string,
  v: unknown,
  { max = 2000, required = true }: { max?: number; required?: boolean } = {},
): string | undefined {
  if (v !== undefined && v !== null && typeof v !== 'string') fail(field, 'must be text.');
  const trimmed = typeof v === 'string' ? v.trim() : '';
  if (trimmed === '') {
    if (required) fail(field, 'is required.');
    return undefined;
  }
  if (trimmed.length > max) fail(field, `must be at most ${max} characters.`);
  return trimmed;
}

export function validateQuantity(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 100_000) fail('quantity', 'must be a whole number from 1 to 100,000.');
  return v;
}

/** @returns unit price in minor units */
export function validateUnitPrice(decimal: unknown, decimals = 2): number {
  if (typeof decimal !== 'number' || !Number.isFinite(decimal) || decimal <= 0) fail('unitPrice', 'must be a number above 0.');
  const minor = toMinor(decimal, decimals);
  if (minor <= 0 || minor >= MAX_UNIT_PRICE_MINOR) fail('unitPrice', 'is out of range.');
  return minor;
}

export function validateDate(field: string, v: unknown): string {
  try { parseDate(v); } catch { fail(field, 'must be a date as YYYY-MM-DD.'); }
  return v as string; // parseDate only accepts strings
}

export function validateDeliveryDays(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 3650) fail('deliveryDays', 'must be a whole number of days.');
  return v;
}

/** Limits from spec 11.3 */
export const LIMITS = { title: 120, description: 2000, comment: 1000, rawText: 20000, maxLines: 50 };

/** 1 to LIMITS.maxLines lines (FR-04). */
export function validateLineCount(count: number): number {
  if (!Number.isInteger(count) || count < 1 || count > LIMITS.maxLines) fail('lines', `a request needs 1 to ${LIMITS.maxLines} lines.`);
  return count;
}

/** Pasted quote text cap (spec 11.6). */
export function validateRawText(v: unknown): string | undefined {
  return validateString('rawText', v, { max: LIMITS.rawText, required: false });
}
export { daysBetween };
