/**
 * Input validation for tool and action inputs (spec 11.3). Each function
 * returns the cleaned value or throws an Error with code "VALIDATION" whose
 * message names the field, written so an agent can read it aloud.
 */
import { daysBetween, parseDate } from './dates.js';
import { MAX_UNIT_PRICE_MINOR, toMinor } from './money.js';

function fail(field, why) {
  const err = new Error(`${field}: ${why}`);
  err.code = 'VALIDATION';
  throw err;
}

export function validateString(field, v, { max = 2000, required = true } = {}) {
  if (v !== undefined && v !== null && typeof v !== 'string') fail(field, 'must be text.');
  const trimmed = typeof v === 'string' ? v.trim() : '';
  if (trimmed === '') {
    if (required) fail(field, 'is required.');
    return undefined;
  }
  if (trimmed.length > max) fail(field, `must be at most ${max} characters.`);
  return trimmed;
}

export function validateQuantity(v) {
  if (!Number.isInteger(v) || v < 1 || v > 100_000) fail('quantity', 'must be a whole number from 1 to 100,000.');
  return v;
}

/** @returns {number} unit price in minor units */
export function validateUnitPrice(decimal, decimals = 2) {
  if (typeof decimal !== 'number' || !Number.isFinite(decimal) || decimal <= 0) fail('unitPrice', 'must be a number above 0.');
  const minor = toMinor(decimal, decimals);
  if (minor <= 0 || minor >= MAX_UNIT_PRICE_MINOR) fail('unitPrice', 'is out of range.');
  return minor;
}

export function validateDate(field, v) {
  try { parseDate(v); } catch { fail(field, 'must be a date as YYYY-MM-DD.'); }
  return v;
}

export function validateDeliveryDays(v) {
  if (!Number.isInteger(v) || v < 0 || v > 3650) fail('deliveryDays', 'must be a whole number of days.');
  return v;
}

/** Limits from spec 11.3 */
export const LIMITS = { title: 120, description: 2000, comment: 1000, rawText: 20000, maxLines: 50 };

/** 1 to LIMITS.maxLines lines (FR-04). */
export function validateLineCount(count) {
  if (!Number.isInteger(count) || count < 1 || count > LIMITS.maxLines) fail('lines', `a request needs 1 to ${LIMITS.maxLines} lines.`);
  return count;
}

/** Pasted quote text cap (spec 11.6). */
export function validateRawText(v) {
  return validateString('rawText', v, { max: LIMITS.rawText, required: false });
}
export { daysBetween };
