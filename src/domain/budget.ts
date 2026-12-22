/**
 * Budget maths (spec sections 4 and 5, FR-06 to FR-08).
 *
 * Definitions, all in minor units:
 *   spent     = value of goods already RECEIVED
 *   committed = value approved/ordered but not yet received
 *   remaining = budget - spent - committed
 */
import type { RequestStatus } from './stateMachine';

/** The part of a request the budget maths needs. */
export interface BudgetRequest {
  requestNo?: string;
  status: RequestStatus;
  totalMinor: number;
  receivedMinor?: number | null;
}

export interface BudgetStatus {
  budgetMinor: number;
  spentMinor: number;
  committedMinor: number;
  remainingMinor: number;
  asOf: string;
}

/** Statuses whose value counts as "committed" (FR-08). */
export const COMMITTED_STATUSES: readonly RequestStatus[] = ['PENDING_APPROVAL', 'APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'];

/** Statuses that contribute received value to "spent". */
export const SPENT_STATUSES: readonly RequestStatus[] = ['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'];

/**
 * Compute spent and committed for a set of requests.
 * Each request needs: { requestNo, status, totalMinor, receivedMinor? }.
 * A request counts against a period by its submit date, so the caller passes
 * only the requests of one cost center and one period.
 *
 * @param requests
 * @param [opts] leave this request out (FR-08)
 */
export function sumRequests(
  requests: readonly BudgetRequest[],
  opts: { excludeRequestNo?: string | null } = {},
): { spentMinor: number; committedMinor: number } {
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
 * @param budgetMinor amount budgeted for the period
 * @param requests requests of that cost center and period
 * @param [opts]
 */
export function budgetStatus(
  budgetMinor: number,
  requests: readonly BudgetRequest[],
  opts: { excludeRequestNo?: string | null; asOf?: string } = {},
): BudgetStatus {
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
 * @param status budget status excluding this request
 * @param requestTotalMinor
 */
export function requestImpact(
  status: { remainingMinor: number },
  requestTotalMinor: number,
): { overBudget: boolean; amountOverMinor: number; remainingAfterMinor: number } {
  const overBudget = requestTotalMinor > status.remainingMinor;
  return {
    overBudget,
    amountOverMinor: overBudget ? requestTotalMinor - status.remainingMinor : 0,
    remainingAfterMinor: status.remainingMinor - requestTotalMinor,
  };
}
