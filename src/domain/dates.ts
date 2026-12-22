/**
 * Date helpers. Dates are plain "YYYY-MM-DD" strings (no time zone) so the
 * same input always gives the same answer on any server.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Parse "YYYY-MM-DD" into a UTC timestamp. Throws on bad input. */
export function parseDate(s: unknown): number {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new Error(`Invalid date (expected YYYY-MM-DD): ${s}`);
  }
  const t = Date.parse(`${s}T00:00:00Z`);
  // Round-trip check: V8 would turn 2026-02-30 into 2 March, so compare back.
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new Error(`Invalid date: ${s}`);
  return t;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((parseDate(to) - parseDate(from)) / DAY_MS);
}

/** Add whole days to a date string. */
export function addDays(s: string, days: number): string {
  return new Date(parseDate(s) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Today's date as YYYY-MM-DD in UTC. */
export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** How budgets are split over the year. */
export type PeriodType = 'quarter' | 'month';

/** A budget period; `end` is inclusive. */
export interface Period {
  start: string;
  end: string;
  label: string;
}

/**
 * Find the budget period (quarter or month) that contains a date.
 * @param date YYYY-MM-DD
 * @param [type='quarter']
 * @returns end is inclusive
 */
export function periodFor(date: string, type: PeriodType = 'quarter'): Period {
  parseDate(date); // throws on garbage instead of returning NaN periods
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)); // 1-12
  const pad = (n: number) => String(n).padStart(2, '0');
  if (type === 'month') {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(last)}`, label: `${y}-${pad(m)}` };
  }
  const q = Math.floor((m - 1) / 3); // 0-3
  const startMonth = q * 3 + 1;
  const endMonth = startMonth + 2;
  const last = new Date(Date.UTC(y, endMonth, 0)).getUTCDate();
  return {
    start: `${y}-${pad(startMonth)}-01`,
    end: `${y}-${pad(endMonth)}-${pad(last)}`,
    label: `${y}-Q${q + 1}`,
  };
}
