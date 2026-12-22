/**
 * Budget figures for a cost center and period, from real rows (FR-06 to FR-08).
 *
 * A request counts against the period that contains its SUBMIT date, so we
 * load the requests submitted inside the period and let the pure domain
 * function `budgetStatus` add them up.
 */
import { COMMITTED_STATUSES, SPENT_STATUSES, budgetStatus, periodFor, requestImpact } from '../domain/index';
import type { BudgetStatus, Period, PolicyFinding, RequestStatus } from '../domain/index';
import type { CostCenter, PurchaseRequest } from '../db/types';
import type { Call } from './call';

/** Spent and committed are always known; budget and remaining only when a budget exists. */
type SpendFigures = Omit<BudgetStatus, 'budgetMinor' | 'remainingMinor'> & { period: Period };

/**
 * Budget figures of one cost center and period (minor units). Check
 * `hasBudget` first: it tells TypeScript whether budget and remaining are numbers or null.
 */
export type BudgetFigures = SpendFigures & (
  | { hasBudget: true; budgetMinor: number; remainingMinor: number; carriedForwardFrom: string | null }
  | { hasBudget: false; budgetMinor: null; remainingMinor: null; carriedForwardFrom: null }
);

/** What one request does to a budget. `remainingAfterMinor` is null when there is no budget. */
export interface BudgetImpact {
  overBudget: boolean;
  amountOverMinor: number;
  remainingAfterMinor: number | null;
}

/** Whether the panel's figures already contain the request (see panelBudget). */
export type BudgetEffect = 'pending' | 'included' | 'none';

export interface PanelBudget {
  status: BudgetFigures;
  impact: BudgetImpact | null;
  effect: BudgetEffect;
}

/** Budget figures as tools and the UI show them (decimal amounts). */
export interface BudgetView {
  currency: string;
  period: string;
  budget: number | null;
  spent: number;
  committed: number;
  remaining: number | null;
  asOf: string;
  hasBudget: boolean;
  carriedForwardFrom?: string;
  // The fields below are only there when a request's impact was given.
  after?: number | null;
  remainingAfter?: number | null;
  overBudget?: boolean;
  amountOver?: number;
}

/**
 * Budgets are stored per cost center and period. When a period has no row
 * yet (typical right after a quarter rollover), the newest EARLIER budget is
 * carried forward (`carriedForwardFrom` names its period). When the cost
 * center never had a budget at all, `hasBudget` is false and budget/remaining
 * are null (not 0: "no budget" is shown as missing, not as an empty budget),
 * callers add a BUDGET_NOT_SET warning, and impactFor treats the request as
 * over budget, so Finance must approve with an override note.
 *
 * @param call
 * @param costCenter
 * @param [opts] date picks the period (default today)
 */
export async function budgetFor(
  call: Call,
  costCenter: Pick<CostCenter, 'id'>,
  opts: { date?: string; excludeRequestNo?: string | null } = {},
): Promise<BudgetFigures> {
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
export function impactFor(status: BudgetFigures, totalMinor: number): BudgetImpact {
  if (!status.hasBudget) return { overBudget: true, amountOverMinor: Math.max(0, totalMinor), remainingAfterMinor: null };
  return requestImpact(status, totalMinor);
}

/** Warning text for a budget that is missing or carried forward, or null. */
export function budgetWarning(status: BudgetFigures, costCenter: Pick<CostCenter, 'code'>): PolicyFinding | null {
  if (!status.hasBudget) {
    return { rule: 'BUDGET_NOT_SET', message: `No budget is set for ${costCenter.code} in ${status.period.label}; so Finance must approve every request with an override note until Finance or an admin sets one.` };
  }
  if (status.carriedForwardFrom) {
    return { rule: 'BUDGET_CARRIED_FORWARD', message: `No budget is set for ${costCenter.code} in ${status.period.label}; the ${status.carriedForwardFrom} budget is used.` };
  }
  return null;
}

/** The date whose period a request counts against: its submit date, else today. */
export function budgetDateOf(call: Call, request: { submittedAt?: string | null }): string {
  return request.submittedAt ? request.submittedAt.slice(0, 10) : call.today;
}

/**
 * Budget status (excluding the request itself) plus the request's impact.
 */
export async function impactOf(
  call: Call,
  request: Pick<PurchaseRequest, 'requestNo' | 'submittedAt' | 'totalMinor'>,
  costCenter: Pick<CostCenter, 'id'>,
  totalMinor: number = request.totalMinor,
): Promise<{ status: BudgetFigures; impact: BudgetImpact }> {
  const status = await budgetFor(call, costCenter, { date: budgetDateOf(call, request), excludeRequestNo: request.requestNo });
  return { status, impact: impactFor(status, totalMinor) };
}

/**
 * Statuses in which a request's value is ALREADY part of the budget figures
 * (in committed, in spent, or both). For these the panel must not deduct the
 * request a second time.
 */
export const COUNTED_STATUSES: readonly RequestStatus[] = [...new Set([...COMMITTED_STATUSES, ...SPENT_STATUSES])];

/**
 * Budget figures for the issue panel of ONE request (docs/UI_NEEDS.md).
 *
 * The figures (budget, spent, committed, remaining) are always the LIVE
 * figures of the cost center and period, exactly as the dashboard and
 * getBudgetStatus compute them: nothing is excluded, nothing is cached and
 * no snapshot stored on the request is used. The request's own effect
 * ("remaining after this request") depends on whether it is already counted:
 *
 *   - DRAFT / CHANGES_REQUESTED ("pending"): not counted yet, so
 *     after = remaining - this request's total.
 *   - PENDING_APPROVAL ... CLOSED ("included"): already in committed or
 *     spent, so after = remaining (no second deduction); over budget when
 *     remaining is below zero.
 *   - REJECTED / CANCELLED ("none"): never counted; no effect is shown.
 *
 * Earlier versions excluded the request from the figures (excludeRequestNo)
 * and then subtracted its total again, which made Spent/Committed differ from
 * the dashboard as soon as the request was submitted, approved or received.
 */
export async function panelBudget(
  call: Call,
  request: Pick<PurchaseRequest, 'status' | 'totalMinor' | 'submittedAt'>,
  costCenter: Pick<CostCenter, 'id'>,
): Promise<PanelBudget> {
  const status = await budgetFor(call, costCenter, { date: budgetDateOf(call, request) });
  if (['DRAFT', 'CHANGES_REQUESTED'].includes(request.status)) {
    return { status, impact: impactFor(status, request.totalMinor), effect: 'pending' };
  }
  if (COUNTED_STATUSES.includes(request.status)) {
    // No budget configured: still flagged, like impactFor does for new requests.
    if (!status.hasBudget) return { status, impact: { overBudget: true, amountOverMinor: Math.max(0, request.totalMinor), remainingAfterMinor: null }, effect: 'included' };
    const remaining = status.remainingMinor;
    return { status, impact: { overBudget: remaining < 0, amountOverMinor: Math.max(0, -remaining), remainingAfterMinor: remaining }, effect: 'included' };
  }
  return { status, impact: null, effect: 'none' };
}

/** Decimal view of a budget status + impact, as tools and the UI show it. */
export function budgetView(call: Call, status: BudgetFigures, impact?: BudgetImpact): BudgetView {
  const view: BudgetView = {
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
