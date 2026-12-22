/**
 * Approval step bookkeeping on top of the pure rules in src/domain/approval.ts.
 *
 * Steps are grouped in "rounds": submitting starts round 1, and every reset
 * (material edit after approval started, or resubmit after changes were
 * requested) starts a new round. Old rounds stay in the table, marked
 * superseded or skipped, so the trail shows every decision ever made.
 */
import { resetSteps } from '../domain/index';
import type { ChainStep } from '../domain/index';
import type { ApprovalStepRecord, NewApprovalStep, PurchaseRequest } from '../db/types';
import type { Call } from './call';

/** Steps of the newest round only (what is "live" now). */
export function currentRound<S extends { roundNo: number }>(steps: readonly S[]): S[] {
  const round = steps.reduce((max, s) => Math.max(max, s.roundNo), 0);
  return steps.filter((s) => s.roundNo === round);
}

/**
 * Start a fresh round from `chain` and close the current one (if any).
 * Step 1 opens immediately; the others wait (steps run one at a time).
 *
 * Write order: the NEW round is inserted FIRST and the old round's pending
 * steps are superseded AFTER. currentRound() always looks at the newest round,
 * so at every moment a pending request has an open step: there is no window
 * in which the repair job (rollForwardApproval) could see "no open step" and
 * restart the chain itself, which would open a second step 1 in the round.
 * Only steps of rounds OLDER than the one we inserted are touched.
 * @returns the new round's steps
 */
export async function startNewRound(call: Call, request: Pick<PurchaseRequest, 'id'>, chain: readonly ChainStep[]): Promise<NewApprovalStep[]> {
  const all = await call.repos.approvalSteps.listByRequest(request.id);
  const live = currentRound(all);
  const { superseded, steps } = resetSteps(live, chain);
  const roundNo = (live[0]?.roundNo ?? 0) + 1;
  const created: NewApprovalStep[] = [];
  for (const s of steps) {
    const row: NewApprovalStep = {
      id: call.repos.newId(),
      requestId: request.id,
      roundNo,
      stepNo: s.stepNo,
      role: s.role,
      approverId: s.approverId,
      status: s.status,
      openedAt: s.status === 'open' ? call.now : null,
    };
    await call.repos.approvalSteps.insert(row);
    created.push(row);
  }
  // Now retire the previous round. Compare-and-swap on the status we read, so
  // a decision recorded in between is never overwritten.
  for (const old of superseded) {
    // `superseded` is a copy of `live`, so the original is always found.
    const before = live.find((s) => s.id === old.id)!;
    if (before.status !== old.status) await call.repos.approvalSteps.updateIfStatus(old.id, before.status, { status: old.status });
  }
  return created;
}

/**
 * True when `step` belongs to the newest round of its request. A step of an
 * older round can still read 'open' for a moment while startNewRound runs
 * (new round written first, old one retired after) or after a crash between
 * the two; readers that list open steps skip such steps.
 */
export async function isLiveStep(call: Call, step: Pick<ApprovalStepRecord, 'id' | 'requestId'>): Promise<boolean> {
  return currentRound(await call.repos.approvalSteps.listByRequest(step.requestId)).some((s) => s.id === step.id);
}

/**
 * Retire steps of OLDER rounds that are still open or waiting (left behind by
 * a crash inside startNewRound). Compare-and-swap, so it is safe to run while
 * a call is busy with the same request.
 * @returns steps retired
 */
export async function retireStaleRounds(call: Call, request: Pick<PurchaseRequest, 'id'>): Promise<number> {
  const all = await call.repos.approvalSteps.listByRequest(request.id);
  const live = new Set(currentRound(all).map((s) => s.id));
  let retired = 0;
  for (const s of all.filter((x) => !live.has(x.id) && (x.status === 'open' || x.status === 'waiting'))) {
    if (await call.repos.approvalSteps.updateIfStatus(s.id, s.status, { status: 'skipped' })) retired += 1;
  }
  return retired;
}

/** Mark every still-pending step of the live round as skipped (cancel, withdraw). */
export async function skipPendingSteps(call: Call, request: Pick<PurchaseRequest, 'id'>): Promise<void> {
  const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
  for (const s of live.filter((x) => x.status === 'open' || x.status === 'waiting')) {
    await call.repos.approvalSteps.update(s.id, { status: 'skipped' });
  }
}

/** Human label for a step role, e.g. 'finance' -> 'Finance'. */
export function roleLabel(role: string): string {
  const labels: Record<string, string> = { owner: 'Cost center owner', finance: 'Finance', security: 'Security', executive: 'Executive' };
  return labels[role] ?? role;
}
