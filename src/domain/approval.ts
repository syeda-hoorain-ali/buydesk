/**
 * Approval flow rules (FR-12 to FR-17, spec 11.2).
 * Steps are plain objects: { stepNo, role, approverId, status, comment }.
 * status: waiting | open | approved | rejected | changes_requested | skipped | superseded
 * (applyDecision marks both refusals "rejected"; the service stores "changes_requested" for the second kind)
 */
import type { ApprovalRole } from './policy';
import type { RequestEvent } from './stateMachine';

export type StepStatus = 'waiting' | 'open' | 'approved' | 'rejected' | 'changes_requested' | 'skipped' | 'superseded';
export type Decision = 'approve' | 'reject' | 'changes';

/** The fields of an approval step the rules read. Database rows carry more. */
export interface ApprovalStep {
  stepNo: number;
  role: ApprovalRole;
  approverId: string;
  status: StepStatus;
  comment?: string | null;
}

/** The fields that can make an edit "material". */
export interface MaterialSnapshot {
  costCenterId?: string | null;
  quantity?: number;
  unitPriceMinor?: number;
  vendor?: string | null;
  lines?: readonly { id: string; quantity: number; unitPriceMinor: number; vendor?: string | null }[];
}

/** Which fields count as a "material edit" that resets approvals (FR-17). */
export const MATERIAL_FIELDS = ['quantity', 'unitPriceMinor', 'vendor', 'costCenterId'] as const;

/** True if any material field differs between two snapshots. */
export function isMaterialEdit(before: MaterialSnapshot, after: MaterialSnapshot): boolean {
  if (before.costCenterId !== after.costCenterId) return true;
  // Per-line comparison when snapshots carry lines: added/removed lines or any
  // changed quantity, price or vendor on a line is material.
  if (before.lines || after.lines) {
    const a = before.lines ?? [];
    const b = after.lines ?? [];
    if (a.length !== b.length) return true;
    const byId = new Map(a.map((l) => [l.id, l]));
    return b.some((l) => {
      const old = byId.get(l.id);
      return !old || (['quantity', 'unitPriceMinor', 'vendor'] as const).some((f) => old[f] !== l[f]);
    });
  }
  return MATERIAL_FIELDS.some((f) => before[f] !== after[f]);
}

/** The step currently waiting for a decision, or undefined. */
export function openStep<S extends { status: StepStatus }>(steps: readonly S[]): S | undefined {
  return steps.find((s) => s.status === 'open');
}

/**
 * Check whether `actorId` may decide the open step.
 * @param p
 * @param p.steps
 * @param p.actorId caller's accountId (from context, never from input)
 * @param p.requesterId
 * @param [p.allowSamePersonTwice] admin setting that switches off the two-steps rule
 * @param [p.allowSelfApproval] DEMO MODE only: the requester may decide a step
 *   assigned to them (one person plays every role). Off by default (spec 11.2).
 */
export function canDecide<S extends ApprovalStep>({ steps, actorId, requesterId, allowSamePersonTwice = false, allowSelfApproval = false }: {
  steps: readonly S[];
  actorId: string;
  requesterId: string;
  allowSamePersonTwice?: boolean;
  allowSelfApproval?: boolean;
}): { ok: true; step: S } | { ok: false; code: string; message: string } {
  const step = openStep(steps);
  if (!step) return { ok: false, code: 'FORBIDDEN', message: 'No approval step is open.' };
  if (actorId === requesterId && !allowSelfApproval) {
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
 * @param steps
 * @param decision
 * @param opts
 */
export function applyDecision<S extends ApprovalStep>(
  steps: readonly S[],
  decision: Decision,
  { comment = '', overBudget = false }: { comment?: string | null; overBudget?: boolean } = {},
): { steps: S[]; event: RequestEvent } {
  const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
  if (!['approve', 'reject', 'changes'].includes(decision)) throw fail('VALIDATION', 'decision: must be approve, reject or changes.');
  if (comment !== null && comment !== undefined && typeof comment !== 'string') throw fail('VALIDATION', 'comment: must be text.');
  comment = (comment ?? '').trim();
  if (comment.length > 1000) throw fail('VALIDATION', 'comment: must be at most 1,000 characters.');
  const needsComment = decision !== 'approve' || overBudget;
  if (needsComment && !comment) throw fail('VALIDATION', 'A comment is required for this decision.');
  const current = openStep(steps);
  if (!current) throw fail('FORBIDDEN', 'No approval step is open.');
  const next = steps.map((s) => ({ ...s }));
  // The open step was found above and `next` is a copy, so this always finds it.
  const cur = next.find((s) => s.stepNo === current.stepNo)!;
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
 * @param steps current steps
 * @param freshChain re-resolved chain
 */
export function resetSteps<S extends { status: StepStatus }, C extends object>(
  steps: readonly S[],
  freshChain: readonly C[],
): { superseded: S[]; steps: (C & { status: StepStatus; comment: string })[] } {
  const old = steps.map((s): S => ({ ...s, status: s.status === 'waiting' || s.status === 'open' ? 'skipped' : 'superseded' }));
  const fresh = freshChain.map((c, i) => ({ ...c, status: (i === 0 ? 'open' : 'waiting') as StepStatus, comment: '' }));
  return { superseded: old, steps: fresh };
}
