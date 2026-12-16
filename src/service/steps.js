/**
 * Approval step bookkeeping on top of the pure rules in src/domain/approval.js.
 *
 * Steps are grouped in "rounds": submitting starts round 1, and every reset
 * (material edit after approval started, or resubmit after changes were
 * requested) starts a new round. Old rounds stay in the table, marked
 * superseded or skipped, so the trail shows every decision ever made.
 */
import { resetSteps } from '../domain/index.js';

/** Steps of the newest round only (what is "live" now). */
export function currentRound(steps) {
  const round = steps.reduce((max, s) => Math.max(max, s.roundNo), 0);
  return steps.filter((s) => s.roundNo === round);
}

/**
 * Close the current round (if any) and start a fresh one from `chain`.
 * Step 1 opens immediately; the others wait (steps run one at a time).
 * @param {object} call
 * @param {object} request
 * @param {{stepNo:number, role:string, approverId:string}[]} chain
 * @returns {Promise<object[]>} the new round's steps
 */
export async function startNewRound(call, request, chain) {
  const all = await call.repos.approvalSteps.listByRequest(request.id);
  const live = currentRound(all);
  const { superseded, steps } = resetSteps(live, chain);
  for (const old of superseded) {
    const before = live.find((s) => s.id === old.id);
    if (before.status !== old.status) await call.repos.approvalSteps.update(old.id, { status: old.status });
  }
  const roundNo = (live[0]?.roundNo ?? 0) + 1;
  const created = [];
  for (const s of steps) {
    const row = {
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
  return created;
}

/** Mark every still-pending step of the live round as skipped (cancel, withdraw). */
export async function skipPendingSteps(call, request) {
  const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
  for (const s of live.filter((x) => x.status === 'open' || x.status === 'waiting')) {
    await call.repos.approvalSteps.update(s.id, { status: 'skipped' });
  }
}

/** Human label for a step role, e.g. 'finance' -> 'Finance'. */
export function roleLabel(role) {
  return { owner: 'Cost center owner', finance: 'Finance', security: 'Security', executive: 'Executive' }[role] ?? role;
}
