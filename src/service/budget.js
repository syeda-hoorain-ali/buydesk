/**
 * Budget figures for a cost center and period, from real rows (FR-06 to FR-08).
 *
 * A request counts against the period that contains its SUBMIT date, so we
 * load the requests submitted inside the period and let the pure domain
 * function `budgetStatus` add them up.
 */
import { budgetStatus, periodFor, requestImpact } from '../domain/index.js';

/**
 * Budgets are stored per cost center and period. When a period has no row
 * yet (typical right after a quarter rollover), the newest EARLIER budget is
 * carried forward (`carriedForwardFrom` names its period). When the cost
 * center never had a budget at all, `hasBudget` is false and budget/remaining
 * are null (not 0: "no budget" is shown as missing, not as an empty budget),
 * callers add a BUDGET_NOT_SET warning, and impactFor treats the request as
 * over budget, so Finance must approve with an override note.
 *
 * @param {object} call
 * @param {{id:string}} costCenter
 * @param {{date?:string, excludeRequestNo?:string}} [opts] date picks the period (default today)
 * @returns {Promise<{budgetMinor, spentMinor, committedMinor, remainingMinor, asOf, period, hasBudget, carriedForwardFrom}>}
 */
export async function budgetFor(call, costCenter, opts = {}) {
  const period = periodFor(opts.date ?? call.today, call.cfg.periodType);
  const [exact, requests] = await Promise.all([
    call.repos.budgets.get(costCenter.id, period.start),
    call.repos.requests.listSubmittedBetween(costCenter.id, period.start, period.end),
  ]);
  const budget = exact ?? await call.repos.budgets.getLatestOnOrBefore(costCenter.id, period.start);
  const status = budgetStatus(budget?.amountMinor ?? 0, requests, { excludeRequestNo: opts.excludeRequestNo, asOf: call.now.toISOString() });
  const carriedForwardFrom = !exact && budget ? periodFor(budget.periodStart, call.cfg.periodType).label : null;
  if (!budget) return { ...status, budgetMinor: null, remainingMinor: null, period, hasBudget: false, carriedForwardFrom: null };
  return { ...status, period, hasBudget: true, carriedForwardFrom };
}

/**
 * A request's effect on a budget status. With NO budget configured the
 * request is treated as over budget by its whole amount: spending without a
 * budget must never pass silently, so policy adds a Finance step and the
 * approver must write an override note (the BUDGET_NOT_SET warning explains why).
 */
export function impactFor(status, totalMinor) {
  if (!status.hasBudget) return { overBudget: true, amountOverMinor: Math.max(0, totalMinor), remainingAfterMinor: null };
  return requestImpact(status, totalMinor);
}

/** Warning text for a budget that is missing or carried forward, or null. */
export function budgetWarning(status, costCenter) {
  if (!status.hasBudget) {
    return { rule: 'BUDGET_NOT_SET', message: `No budget is set for ${costCenter.code} in ${status.period.label}; so Finance must approve every request with an override note until Finance or an admin sets one.` };
  }
  if (status.carriedForwardFrom) {
    return { rule: 'BUDGET_CARRIED_FORWARD', message: `No budget is set for ${costCenter.code} in ${status.period.label}; the ${status.carriedForwardFrom} budget is used.` };
  }
  return null;
}

/** The date whose period a request counts against: its submit date, else today. */
export function budgetDateOf(call, request) {
  return request.submittedAt ? request.submittedAt.slice(0, 10) : call.today;
}

/**
 * Budget status (excluding the request itself) plus the request's impact.
 * @returns {Promise<{status:object, impact:{overBudget, amountOverMinor, remainingAfterMinor}}>}
 */
export async function impactOf(call, request, costCenter, totalMinor = request.totalMinor) {
  const status = await budgetFor(call, costCenter, { date: budgetDateOf(call, request), excludeRequestNo: request.requestNo });
  return { status, impact: impactFor(status, totalMinor) };
}

/** Decimal view of a budget status + impact, as tools and the UI show it. */
export function budgetView(call, status, impact) {
  const view = {
    currency: call.cfg.currency,
    period: status.period.label,
    budget: call.dec(status.budgetMinor),
    spent: call.dec(status.spentMinor),
    committed: call.dec(status.committedMinor),
    remaining: call.dec(status.remainingMinor),
    asOf: status.asOf,
    hasBudget: status.hasBudget !== false,
    ...(status.carriedForwardFrom ? { carriedForwardFrom: status.carriedForwardFrom } : {}),
  };
  if (impact) {
    view.after = call.dec(impact.remainingAfterMinor);
    view.remainingAfter = view.after;
    view.overBudget = impact.overBudget;
    view.amountOver = call.dec(impact.amountOverMinor);
  }
  return view;
}
