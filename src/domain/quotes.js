/**
 * Quote comparison (spec 8.4, FR-19). Deterministic ranking and warnings; the
 * LLM only writes an explanation of the result and never picks the winner.
 */
import { daysBetween } from './dates.js';

/**
 * Rank quotes and compute warnings and the recommendation.
 *
 * @param {{id:*, vendor:string, totalMinor:number, deliveryDays:number, validUntil?:string, terms?:string}[]} quotes
 * @param {{needBy:string, today:string}} ctx
 * @returns {{rows:object[], recommended:object|null, cheaper:object|null, premiumPct:number|null, premiumWithinLimit:boolean}}
 */
export function compareQuotes(quotes, { needBy, today }) {
  if (!needBy) {
    const err = new Error('needBy: is required to compare quotes.');
    err.code = 'VALIDATION';
    throw err;
  }
  const daysLeft = daysBetween(today, needBy);
  const rows = quotes
    .map((q) => {
      const warnings = [];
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

  if (rows.length === 0) return { rows, recommended: null, cheaper: null, premiumMinor: null, premiumPct: null, premiumWithinLimit: false, allLate: false };

  const cheapest = rows[0];
  // Recommendation: lowest total with no delivery warning.
  const onTime = rows.find((r) => !r.late);
  const recommended = onTime ?? cheapest;
  // If the cheapest is late and another quote avoids that, name both.
  const cheaper = recommended !== cheapest ? cheapest : null;
  // Premium as a percentage, to one decimal place, integer maths to avoid float noise.
  const premiumMinor = cheaper ? recommended.totalMinor - cheaper.totalMinor : null;
  const premiumPct = cheaper ? Math.round((premiumMinor * 1000) / cheaper.totalMinor) / 10 : null;
  // Compare the 10 percent limit in integers: premium * 10 <= cheaper total.
  const premiumWithinLimit = cheaper ? premiumMinor * 10 <= cheaper.totalMinor : false;
  const allLate = rows.every((r) => r.late);
  return { rows, recommended, cheaper, premiumMinor, premiumPct, premiumWithinLimit, allLate };
}

/**
 * Check that LLM text only contains numbers present in the structured input
 * (spec 8.4: reject otherwise and use the fixed template). Also enforces the
 * 120-word limit.
 *
 * @param {string} text model output
 * @param {*} inputData the exact object given to the model
 * @returns {boolean} true if the text is safe to show
 */
export function isRationaleValid(text, inputData) {
  if (typeof text !== 'string' || text.trim().split(/\s+/).length > 120) return false;
  const allowed = new Set();
  // Collect every number that appears in the input, in its common spellings.
  const collect = (v) => {
    if (typeof v === 'number') {
      allowed.add(String(v));
      allowed.add(v.toLocaleString('en-US'));
      allowed.add(String(Math.round(v) / 100));
      allowed.add((Math.round(v) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }));
      allowed.add((Math.round(v) / 100).toLocaleString('en-US'));
    } else if (typeof v === 'string') {
      (v.match(/\d[\d,.]*/g) || []).forEach((n) => allowed.add(n.replace(/[.,]$/, '')));
    } else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  collect(inputData);
  const found = text.match(/\d[\d,.]*\d|\d/g) || [];
  return found.every((n) => allowed.has(n.replace(/[.,]$/, '')));
}

/**
 * Fixed-template rationale used when the LLM is unavailable or rejected.
 * @param {ReturnType<typeof compareQuotes>} result
 * @param {(minor:number)=>string} fmt money formatter
 */
export function templateRationale(result, fmt) {
  const { recommended, cheaper, premiumPct, premiumMinor, premiumWithinLimit, allLate } = result;
  if (!recommended) return 'No quotes to compare.';
  if (allLate) return `Every quote misses the need-by date. ${recommended.vendor} is the lowest at ${fmt(recommended.totalMinor)} with ${recommended.deliveryDays}-day delivery.`;
  if (cheaper && !premiumWithinLimit) {
    return `${cheaper.vendor} is cheapest at ${fmt(cheaper.totalMinor)} but delivers late. ${recommended.vendor} arrives in time but costs ${fmt(premiumMinor)} (${premiumPct} percent) more, above the 10 percent guide, so the requester should decide.`;
  }
  if (!cheaper) return `${recommended.vendor} is the lowest total at ${fmt(recommended.totalMinor)} with ${recommended.deliveryDays}-day delivery.`;
  return `${cheaper.vendor} is cheapest at ${fmt(cheaper.totalMinor)} but delivers in ${cheaper.deliveryDays} days, after the need-by date. ` +
    `${recommended.vendor} arrives in time at ${fmt(recommended.totalMinor)} (${fmt(premiumMinor)} or ${premiumPct} percent more).`;
}
