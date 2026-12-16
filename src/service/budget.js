/**
 * Budget figures for a cost center and period, from real rows (FR-06 to FR-08).
 *
 * A request counts against the period that contains its SUBMIT date, so we
 * load the requests submitted inside the period and let the pure domain
 * function `budgetStatus` add them up.
 */
import { budgetStatus, periodFor, requestImpact } from '../domain/index.js';

/**
 * @param {object} call
 * @param {{id:string}} costCenter
 * @param {{date?:string, excludeRequestNo?:string}} [opts] date picks the period (default today)
 * @returns {Promise<{budgetMinor, spentMinor, committedMinor, remainingMinor, asOf, period, hasBudget}>}
 */
export async function budgetFor(call, costCenter, opts = {}) {
  const period = periodFor(opts.date ?? call.today, call.cfg.periodType);
  const [budget, requests] = await Promise.all([
    call.repos.budgets.get(costCenter.id, period.start),
    call.repos.requests.listSubmittedBetween(costCenter.id, period.start, period.end),
  ]);
  const status = budgetStatus(budget?.amountMinor ?? 0, requests, { excludeRequestNo: opts.excludeRequestNo, asOf: call.now.toISOString() });
  return { ...status, period, hasBudget: Boolean(budget) };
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
  return { status, impact: requestImpact(status, totalMinor) };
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
  };
  if (impact) {
    view.after = call.dec(impact.remainingAfterMinor);
    view.remainingAfter = view.after;
    view.overBudget = impact.overBudget;
    view.amountOver = call.dec(impact.amountOverMinor);
  }
  return view;
}
