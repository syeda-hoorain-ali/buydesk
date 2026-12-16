/**
 * Money helpers.
 *
 * BuyDesk stores every amount as an INTEGER number of "minor units"
 * (for example cents for USD). Integers avoid the rounding errors that
 * floating point numbers cause (0.1 + 0.2 !== 0.3). Tools and the UI talk in
 * decimals ("1250.50"); we convert at the edge and never inside the domain.
 */

/** Largest unit price the app accepts, in minor units (spec section 11.3). */
export const MAX_UNIT_PRICE_MINOR = 1_000_000_000;

/**
 * Convert a decimal amount (e.g. 1250.5) to minor units (125050).
 * Rounds to the nearest minor unit. Throws if the value is not a finite number.
 * @param {number|string} amount decimal amount in the install currency
 * @param {number} [decimals=2] currency decimals (2 for USD, 0 for JPY)
 * @returns {number} integer minor units
 */
export function toMinor(amount, decimals = 2) {
  const n = typeof amount === 'string' ? Number(amount) : amount;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new Error(`Invalid amount: ${amount}`);
  }
  // Number.EPSILON nudges values such as 1.005 so they round the way humans expect.
  return Math.round((n + Math.sign(n) * Number.EPSILON) * 10 ** decimals);
}

/**
 * Convert minor units back to a decimal number (125050 -> 1250.5).
 * @param {number} minor integer minor units
 * @param {number} [decimals=2]
 * @returns {number}
 */
export function fromMinor(minor, decimals = 2) {
  return minor / 10 ** decimals;
}

/**
 * Format minor units for display, e.g. "$6,250.00".
 * @param {number} minor integer minor units
 * @param {string} [currency='USD'] ISO currency code
 * @param {string} [locale='en-US']
 * @param {number} [decimals=2]
 * @returns {string}
 */
export function formatMoney(minor, currency = 'USD', locale = 'en-US', decimals = 2) {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(fromMinor(minor, decimals));
}

/**
 * Total of request lines: sum of quantity * unitPriceMinor.
 * @param {{quantity:number, unitPriceMinor:number}[]} lines
 * @returns {number} integer minor units
 */
export function lineTotal(lines) {
  return lines.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
}
