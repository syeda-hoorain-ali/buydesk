/**
 * Approval flow rules (FR-12 to FR-17, spec 11.2).
 * Steps are plain objects: { stepNo, role, approverId, status, comment }.
 * status: waiting | open | approved | rejected | skipped | superseded
 */

/** Which fields count as a "material edit" that resets approvals (FR-17). */
export const MATERIAL_FIELDS = ['quantity', 'unitPriceMinor', 'vendor', 'costCenterId'];

/** True if any material field differs between two snapshots. */
export function isMaterialEdit(before, after) {
  return MATERIAL_FIELDS.some((f) => before[f] !== after[f]);
}

/** The step currently waiting for a decision, or undefined. */
export function openStep(steps) {
  return steps.find((s) => s.status === 'open');
}

/**
 * Check whether `actorId` may decide the open step.
 * @param {object} p
 * @param {object[]} p.steps
 * @param {string} p.actorId caller's accountId (from context, never from input)
 * @param {string} p.requesterId
 * @param {boolean} [p.allowSamePersonTwice] admin setting that switches off the two-steps rule
 * @returns {{ok:boolean, code?:string, message?:string, step?:object}}
 */
export function canDecide({ steps, actorId, requesterId, allowSamePersonTwice = false }) {
  const step = openStep(steps);
  if (!step) return { ok: false, code: 'FORBIDDEN', message: 'No approval step is open.' };
  if (actorId === requesterId) {
    return { ok: false, code: 'FORBIDDEN', message: 'You cannot approve your own request.' };
  }
  if (step.approverId !== actorId) {
    return { ok: false, code: 'FORBIDDEN', message: 'This step is not assigned to you.' };
  }
  const alreadyApproved = steps.some((s) => s.status === 'approved' && s.approverId === actorId);
  if (alreadyApproved && !allowSamePersonTwice) {
    return { ok: false, code: 'FORBIDDEN', message: 'You already approved another step of this request.' };
  }
  return { ok: true, step };
}

/**
 * Apply a decision and return the new steps plus the state-machine event.
 * Does not mutate its input. Comment rules: reject and changes always need a
 * comment; approve needs one when the request is over budget (FR-15, AC-07).
 *
 * @param {object[]} steps
 * @param {'approve'|'reject'|'changes'} decision
 * @param {{comment?:string, overBudget?:boolean}} opts
 * @returns {{steps:object[], event:string}}
 */
export function applyDecision(steps, decision, { comment = '', overBudget = false } = {}) {
  const needsComment = decision !== 'approve' || overBudget;
  if (needsComment && !comment.trim()) {
    const err = new Error('A comment is required for this decision.');
    err.code = 'VALIDATION';
    throw err;
  }
  const current = openStep(steps);
  const next = steps.map((s) => ({ ...s }));
  const cur = next.find((s) => s.stepNo === current.stepNo);
  if (decision === 'reject') {
    cur.status = 'rejected';
    cur.comment = comment;
    return { steps: next, event: 'REJECT' };
  }
  if (decision === 'changes') {
    cur.status = 'rejected';
    cur.comment = comment;
    return { steps: next, event: 'REQUEST_CHANGES' };
  }
  cur.status = 'approved';
  cur.comment = comment;
  const following = next.find((s) => s.status === 'waiting');
  if (following) {
    following.status = 'open'; // steps run one at a time
    return { steps: next, event: 'APPROVE_STEP' };
  }
  return { steps: next, event: 'APPROVE_LAST' };
}

/**
 * Reset all steps after a material edit or resubmit: old decisions are kept
 * in the trail but marked superseded, and a fresh chain starts at step 1.
 * @param {object[]} steps current steps
 * @param {{stepNo:number, role:string, approverId:string}[]} freshChain re-resolved chain
 */
export function resetSteps(steps, freshChain) {
  const old = steps.map((s) => ({ ...s, status: s.status === 'waiting' || s.status === 'open' ? 'skipped' : 'superseded' }));
  const fresh = freshChain.map((c, i) => ({ ...c, status: i === 0 ? 'open' : 'waiting', comment: '' }));
  return { superseded: old, steps: fresh };
}
