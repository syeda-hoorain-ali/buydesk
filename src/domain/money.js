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
  // Work on the decimal TEXT, not on floating point, so 10.075 -> 1008 reliably.
  // String(number) gives the shortest text that round-trips (e.g. "10.075").
  const text = typeof amount === 'number' && Number.isFinite(amount) ? String(amount) : typeof amount === 'string' ? amount.trim() : '';
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) {
    // Exponent notation (1e21) or junk such as '', '0x10', 'NaN'.
    if (typeof amount === 'number' && Number.isFinite(amount)) return Math.round(amount * 10 ** decimals);
    throw new Error(`Invalid amount: ${amount}`);
  }
  const [, sign, whole, frac = ''] = m;
  const padded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  let minor = Number(whole + padded);
  // Round half away from zero using the first dropped digit.
  if (frac.length > decimals && Number(frac[decimals]) >= 5) minor += 1;
  return sign ? -minor : minor;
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
