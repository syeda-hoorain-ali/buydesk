/**
 * Quote comparison (spec 8.4, FR-19). Deterministic ranking and warnings; the
 * LLM only writes an explanation of the result and never picks the winner.
 */
import { daysBetween } from './dates';

/** The fields of a quote the comparison reads. */
export interface QuoteInput {
  vendor: string;
  totalMinor: number;
  deliveryDays: number;
  validUntil?: string | null;
  terms?: string | null;
}

export interface QuoteWarning {
  type: 'DELIVERY' | 'VALIDITY' | 'TERMS';
  message: string;
}

/** A quote plus its place in the ranking. */
export type RankedQuote<Q extends QuoteInput = QuoteInput> = Q & { warnings: QuoteWarning[]; late: boolean; rank: number };

export interface QuoteComparison<Q extends QuoteInput = QuoteInput> {
  rows: RankedQuote<Q>[];
  recommended: RankedQuote<Q> | null;
  cheaper: RankedQuote<Q> | null;
  premiumMinor: number | null;
  premiumPct: number | null;
  premiumWithinLimit: boolean;
  allLate: boolean;
}

/**
 * Rank quotes and compute warnings and the recommendation.
 *
 * @param quotes
 * @param ctx
 */
export function compareQuotes<Q extends QuoteInput>(
  quotes: readonly Q[],
  { needBy, today }: { needBy?: string | null; today: string },
): QuoteComparison<Q> {
  if (!needBy) {
    throw Object.assign(new Error('needBy: is required to compare quotes.'), { code: 'VALIDATION' });
  }
  const daysLeft = daysBetween(today, needBy);
  const rows = quotes
    .map((q) => {
      const warnings: QuoteWarning[] = [];
      // Warn when delivery takes longer than the days left until need-by.
      const lateByDays = q.deliveryDays - daysLeft;
      if (lateByDays > 0) warnings.push({ type: 'DELIVERY', message: `${q.vendor} delivers in ${q.deliveryDays} days, ${lateByDays} too late.` });
      // Warn when the quote expires within 3 days or has expired.
      if (q.validUntil) {
        const validLeft = daysBetween(today, q.validUntil);
        if (validLeft <= 3) warnings.push({ type: 'VALIDITY', message: validLeft < 0 ? `${q.vendor}'s quote has expired.` : `${q.vendor}'s quote expires in ${validLeft} day(s).` });
      }
      if (!q.terms || !q.terms.trim()) warnings.push({ type: 'TERMS', message: `${q.vendor} gave no terms.` });
      return { ...q, warnings, late: lateByDays > 0 };
    })
    // Rank by total ascending; ties by faster delivery, then vendor name for stable output.
    .sort((a, b) => a.totalMinor - b.totalMinor || a.deliveryDays - b.deliveryDays || a.vendor.localeCompare(b.vendor))
    .map((q, i) => ({ ...q, rank: i + 1 }));

  const cheapest = rows[0];
  if (!cheapest) return { rows, recommended: null, cheaper: null, premiumMinor: null, premiumPct: null, premiumWithinLimit: false, allLate: false };

  // Recommendation: lowest total with no delivery warning.
  const onTime = rows.find((r) => !r.late);
  const recommended = onTime ?? cheapest;
  // If the cheapest is late and another quote avoids that, name both.
  const cheaper = recommended !== cheapest ? cheapest : null;
  // Premium as a percentage, to one decimal place, integer maths to avoid float noise.
  const premiumMinor = cheaper ? recommended.totalMinor - cheaper.totalMinor : null;
  const premiumPct = cheaper ? Math.round(((recommended.totalMinor - cheaper.totalMinor) * 1000) / cheaper.totalMinor) / 10 : null;
  // Compare the 10 percent limit in integers: premium * 10 <= cheaper total.
  const premiumWithinLimit = cheaper ? (recommended.totalMinor - cheaper.totalMinor) * 10 <= cheaper.totalMinor : false;
  const allLate = rows.every((r) => r.late);
  return { rows, recommended, cheaper, premiumMinor, premiumPct, premiumWithinLimit, allLate };
}

/** How one quote differs from the recommended one. All figures are positive; the words give the direction. */
export interface QuoteDifference {
  vendor: string;
  price: 'higher' | 'lower' | 'same';
  priceDifferenceMinor: number;
  /** The difference as a percentage of the recommended total ("A costs 11.1% more than B"). */
  differencePctOfRecommended: number;
  /** The difference as a percentage of this quote's total ("B costs 10% less than A"). */
  differencePctOfThisQuote: number;
  delivery: 'slower' | 'faster' | 'same';
  deliveryDaysDifference: number;
}

/**
 * Work out the differences a reader wants to hear about. The model gets these
 * ready-made, so it never has to calculate, and rationaleProblem can check them
 * like any other figure.
 */
export function differencesFromRecommended(result: QuoteComparison): QuoteDifference[] {
  const best = result.recommended;
  if (!best) return [];
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part * 1000) / whole) / 10 : 0);
  return result.rows.filter((r) => r !== best).map((r) => {
    const price = r.totalMinor - best.totalMinor;
    const days = r.deliveryDays - best.deliveryDays;
    return {
      vendor: r.vendor,
      price: price > 0 ? 'higher' : price < 0 ? 'lower' : 'same',
      priceDifferenceMinor: Math.abs(price),
      differencePctOfRecommended: pct(Math.abs(price), best.totalMinor),
      differencePctOfThisQuote: pct(Math.abs(price), r.totalMinor),
      delivery: days > 0 ? 'slower' : days < 0 ? 'faster' : 'same',
      deliveryDaysDifference: Math.abs(days),
    };
  });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Matches one ISO date written out in English: "January 20, 2027", "20 Jan 2027", "January 20th". */
function writtenDate(iso: string): RegExp {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]; // callers pass YYYY-MM-DD only
  const name = MONTHS[month - 1] ?? 'never';
  const m = `(?:${name}|${name.slice(0, 3)}\\.?)`;
  const d = `0?${day}(?:st|nd|rd|th)?`;
  return new RegExp(`\\b(?:${m} ${d}|${d} (?:of )?${m})(?:,? ${year})?(?!\\d)`, 'gi');
}

/**
 * Check that LLM text only mentions facts present in the structured input
 * (spec 8.4: reject otherwise and use the fixed template). Also enforces the
 * 120-word limit.
 *
 * Rules, in order:
 * 1. At most 120 words.
 * 2. No URLs (http://, https://, www.) at all: the model has no reason to link anywhere.
 * 3. Request numbers (BD-0001) must appear as a request number in the input.
 * 4. ISO dates (2026-12-20) must appear as a date string in the input. The same
 *    date written out ("December 20, 2026", "20 Dec") is fine too.
 * 5. Every other number must equal a value from a NUMERIC field of the input.
 *    Numbers inside free text (vendor names, warning messages, terms) never
 *    count as allowed, because they can be written by a vendor and would let
 *    a crafted quote "whitelist" invented figures. Vendor names are removed
 *    from the text before checking, so "Vendor 3" is fine as a name.
 *    Formats are compared by value, so 6250, 6,250, $6,250 and 6,250.00 all match
 *    the input number 6250 (the "$" and "%" signs are not part of the number).
 *    Fields whose key ends in "Minor" are minor units and also match value / 100.
 *    Fields whose key contains "Pct" may also be rounded to a whole percent.
 *
 * @param text model output
 * @param inputData the exact object given to the model
 * @returns why the text must not be shown (short, for the log), or null when it is safe
 */
export function rationaleProblem(text: unknown, inputData: unknown): string | null {
  if (typeof text !== 'string' || !text.trim()) return 'no text';
  if (text.trim().split(/\s+/).length > 120) return 'longer than 120 words';
  // Rule 2: any link is rejected outright.
  if (/https?:\/\/|www\./i.test(text)) return 'contains a link';

  // Walk the input once and collect the allowed facts by kind.
  const allowedCents = new Set<number>(); // numeric values in hundredths, so 5.9 and 5.90 compare equal
  const allowedDates = new Set<string>(); // 'YYYY-MM-DD'
  const allowedRequestNos = new Set<string>(); // 'BD-0001' (upper case)
  const vendorNames = new Set<string>(); // removed from the text before number checks
  const collect = (v: unknown, key = ''): void => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      allowedCents.add(Math.round(v * 100));
      // Minor-unit fields (e.g. totalMinor: 590000) may be spoken as 5,900.00.
      if (/Minor$/.test(key)) allowedCents.add(Math.round(v));
      if (/Pct/.test(key)) allowedCents.add(Math.round(v) * 100);
    } else if (typeof v === 'string') {
      // Strings only contribute whole structured values, never digits found inside prose.
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) allowedDates.add(v);
      else if (/^BD-\d+$/i.test(v)) allowedRequestNos.add(v.toUpperCase());
      if (key === 'vendor' && v.trim()) vendorNames.add(v.trim());
    } else if (Array.isArray(v)) {
      v.forEach((item) => collect(item, key));
    } else if (v && typeof v === 'object') {
      Object.entries(v).forEach(([k, item]) => collect(item, k));
    }
  };
  collect(inputData);

  let rest: string = text;
  // Rule 3: request numbers. Check, then blank them out so their digits are not re-checked.
  for (const m of rest.match(/\bBD-\d+\b/gi) || []) {
    if (!allowedRequestNos.has(m.toUpperCase())) return 'unknown request number';
  }
  rest = rest.replace(/\bBD-\d+\b/gi, ' ');
  // Rule 4: ISO dates.
  for (const m of rest.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []) {
    if (!allowedDates.has(m)) return 'unknown date';
  }
  rest = rest.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');
  // An allowed date written out. A wrong day or year stays in the text and fails rule 5.
  for (const date of allowedDates) rest = rest.replace(writtenDate(date), ' ');
  // Vendor names may contain digits ("Vendor 3"); remove them (longest first) before checking numbers.
  [...vendorNames].sort((a, b) => b.length - a.length).forEach((name) => { rest = rest.split(name).join(' '); });

  // Rule 5: every remaining number must match a numeric input value.
  const found = rest.match(/\d[\d,.]*\d|\d/g) || [];
  const unknown = found.find((raw) => {
    const n = raw.replace(/[.,]+$/, '');
    // Accept plain digits with optional decimals, or correctly grouped thousands (6,250.00).
    if (!/^\d+(\.\d+)?$/.test(n) && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(n)) return true;
    const value = Number(n.replace(/,/g, ''));
    return !Number.isFinite(value) || !allowedCents.has(Math.round(value * 100));
  });
  return unknown === undefined ? null : `number ${unknown} is not in the comparison`;
}

/** True when the text is safe to show; see rationaleProblem for the rules. */
export function isRationaleValid(text: unknown, inputData: unknown): text is string {
  return rationaleProblem(text, inputData) === null;
}

/**
 * Fixed-template rationale used when the LLM is unavailable or rejected.
 * @param result
 * @param fmt money formatter
 */
export function templateRationale(result: QuoteComparison, fmt: (minor: number) => string): string {
  const { recommended, cheaper, premiumPct, premiumMinor, premiumWithinLimit, allLate } = result;
  if (!recommended) return 'No quotes to compare.';
  if (allLate) return `Every quote misses the need-by date. ${recommended.vendor} is the lowest at ${fmt(recommended.totalMinor)} with ${recommended.deliveryDays}-day delivery.`;
  // premiumMinor is always a number when `cheaper` is set; `?? 0` only satisfies the type checker.
  const premium = fmt(premiumMinor ?? 0);
  if (cheaper && !premiumWithinLimit) {
    return `${cheaper.vendor} is cheapest at ${fmt(cheaper.totalMinor)} but delivers late. ${recommended.vendor} arrives in time but costs ${premium} (${premiumPct} percent) more, above the 10 percent guide, so the requester should decide.`;
  }
  if (!cheaper) return `${recommended.vendor} is the lowest total at ${fmt(recommended.totalMinor)} with ${recommended.deliveryDays}-day delivery.`;
  return `${cheaper.vendor} is cheapest at ${fmt(cheaper.totalMinor)} but delivers in ${cheaper.deliveryDays} days, after the need-by date. ` +
    `${recommended.vendor} arrives in time at ${fmt(recommended.totalMinor)} (${premium} or ${premiumPct} percent more).`;
}
