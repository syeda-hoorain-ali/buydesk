/**
 * Budget maths (spec sections 4 and 5, FR-06 to FR-08).
 *
 * Definitions, all in minor units:
 *   spent     = value of goods already RECEIVED
 *   committed = value approved/ordered but not yet received
 *   remaining = budget - spent - committed
 */

/** Statuses whose value counts as "committed" (FR-08). */
export const COMMITTED_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'];

/** Statuses that contribute received value to "spent". */
export const SPENT_STATUSES = ['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'];

/**
 * Compute spent and committed for a set of requests.
 * Each request needs: { requestNo, status, totalMinor, receivedMinor? }.
 * A request counts against a period by its submit date, so the caller passes
 * only the requests of one cost center and one period.
 *
 * @param {object[]} requests
 * @param {{excludeRequestNo?: string}} [opts] leave this request out (FR-08)
 * @returns {{spentMinor:number, committedMinor:number}}
 */
export function sumRequests(requests, opts = {}) {
  let spentMinor = 0;
  let committedMinor = 0;
  for (const r of requests) {
    if (opts.excludeRequestNo && r.requestNo === opts.excludeRequestNo) continue;
    // CLOSED requests were fully received: their whole total is spent unless a
    // received value was recorded (a variance may make it differ).
    const received = r.receivedMinor ?? (['CLOSED', 'RECEIVED'].includes(r.status) ? r.totalMinor : 0);
    if (SPENT_STATUSES.includes(r.status)) spentMinor += received;
    if (COMMITTED_STATUSES.includes(r.status)) {
      // Unreceived value of a partial delivery stays committed.
      committedMinor += r.status === 'PARTIALLY_RECEIVED' ? Math.max(0, r.totalMinor - received) : r.totalMinor;
    }
  }
  return { spentMinor, committedMinor };
}

/**
 * Budget status for one cost center and period (FR-06).
 * @param {number} budgetMinor amount budgeted for the period
 * @param {object[]} requests requests of that cost center and period
 * @param {{excludeRequestNo?: string, asOf?: string}} [opts]
 */
export function budgetStatus(budgetMinor, requests, opts = {}) {
  const { spentMinor, committedMinor } = sumRequests(requests, opts);
  return {
    budgetMinor,
    spentMinor,
    committedMinor,
    remainingMinor: budgetMinor - spentMinor - committedMinor,
    asOf: opts.asOf ?? new Date().toISOString(),
  };
}

/**
 * Effect of one request on a budget (FR-07).
 * @param {{remainingMinor:number}} status budget status excluding this request
 * @param {number} requestTotalMinor
 */
export function requestImpact(status, requestTotalMinor) {
  const overBudget = requestTotalMinor > status.remainingMinor;
  return {
    overBudget,
    amountOverMinor: overBudget ? requestTotalMinor - status.remainingMinor : 0,
    remainingAfterMinor: status.remainingMinor - requestTotalMinor,
  };
}
