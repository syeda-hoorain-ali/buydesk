/**
 * Submit and decide (spec 8.2, 8.3, FR-11 to FR-17). People only: these
 * methods refuse calls that come in through MCP (FR-12, FR-26).
 *
 * Confirmation pattern (spec 6): when `confirm` is not exactly true we do every
 * check, write nothing, and answer CONFIRMATION_REQUIRED with a summary the
 * agent reads back to the person. confirm is a guard against accidental calls,
 * NOT a security control: authorization never depends on it.
 */
import { applyDecision, canDecide, canTransition, openStep, transition, validateString } from '../domain/index';
import type { ApprovalRole, Decision, RequestEvent, RequestStatus, StepStatus } from '../domain/index';
import type { ApprovalStepRecord, NewApprovalStep, PurchaseRequest, Quote, RequestLine } from '../db/types';
import { loadVisibleRequest, requireNotRequester, requirePerson, requireRequester } from './access';
import type { RequestInput } from './access';
import { impactOf } from './budget';
import { fail } from './errors';
import type { ErrorCode, RequestRef } from './errors';
import { conflict } from './edit';
import type { FirstApprover, LineUpdate } from './edit';
import { syncJira } from './jiraSync';
import type { JiraSyncItem } from './jiraSync';
import { approversFor, evaluateRequest, policyView } from './policyEval';
import { isDemoMode } from './config';
import { quoteLineUpdates, quoteOf } from './quotes';
import { isAccountId, isFinanceFor } from './call';
import type { Call } from './call';
import { currentRound, retireStaleRounds, roleLabel, startNewRound } from './steps';

// Inputs come from an agent or a browser: every field is `unknown` until validated.
export interface SubmitRequestInput extends RequestInput {
  selectedQuoteId?: unknown;
  confirm?: unknown;
}
export interface DecideRequestInput extends RequestInput {
  decision?: unknown;
  comment?: unknown;
  confirm?: unknown;
}
export interface ReassignStepInput extends RequestInput {
  approverAccountId?: unknown;
  reason?: unknown;
  stepNo?: unknown;
}

export interface SubmitResult {
  requestNo: string;
  status: RequestStatus;
  version: number;
  total: number;
  currency: string;
  firstApprover: FirstApprover;
  approvalSteps: { stepNo: number; role: ApprovalRole; approverAccountId: string; status: StepStatus }[];
}

export interface DecisionResult {
  requestNo: string;
  decision: Decision;
  status: RequestStatus;
  version: number;
  nextApprover: FirstApprover | null;
}

export interface ReassignResult {
  requestNo: string;
  stepNo: number;
  role: ApprovalRole;
  approverAccountId: string;
  previousApproverAccountId: string;
}

/** What approvalFix suggests: exactly one of the three. */
export type ApprovalFix =
  | { restart: true; open?: undefined; status?: undefined; event?: undefined }
  | { open: { id: string; stepNo: number }; restart?: undefined; status?: undefined; event?: undefined }
  | { status: RequestStatus; event: RequestEvent; restart?: undefined; open?: undefined };

/** What rollForwardApproval did. */
export interface ApprovalRepair {
  action: string;
  status?: RequestStatus;
  stepNo?: number;
}

/** Throw CONFIRMATION_REQUIRED (with a summary) unless confirm === true. */
function requireConfirm(input: { confirm?: unknown }, summary: string, details: object): void {
  if (input.confirm !== true) {
    throw fail('CONFIRMATION_REQUIRED', `${summary} Ask the person to confirm, then call again with confirm=true.`, { details });
  }
}

/** Apply a selected quote to the lines in memory (nothing saved). */
function linesWithQuote(lines: RequestLine[], quote: Quote | null): { lines: RequestLine[]; updates: LineUpdate[] } {
  if (!quote) return { lines, updates: [] };
  const { updates }: { updates: LineUpdate[] } = quoteLineUpdates(lines, quote);
  const next = lines.map((l) => ({ ...l, ...(updates.find((u) => u.lineNo === l.lineNo)?.fields ?? {}) }));
  return { lines: next, updates };
}

/**
 * Clean up after a submit (or an edit while pending) that lost the version check. Only the step ids this
 * call created are ever touched (never someone else's), and:
 *  - request NOT pending (it was cancelled, edited back, ...): our steps are
 *    retired (skipped) because nobody should be asked to approve them;
 *  - request pending (the other submit won): if the live round also holds the
 *    winner's steps, ours are duplicates in the same round and are skipped;
 *    if the live round is ours alone (we started a newer round than the
 *    winner, superseding theirs), our steps ARE the live chain and stay.
 * Finally the repair check makes sure a pending request has exactly one
 * open step (it rolls forward, never undoes a decision).
 * @param call
 * @param request the request as this call read it
 * @param createdIds ids of the steps this call inserted
 */
export async function retireLosingRound(call: Call, request: Pick<PurchaseRequest, 'id'>, createdIds: readonly string[]): Promise<void> {
  const mine = new Set(createdIds);
  const fresh = await call.repos.requests.getById(request.id);
  const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
  const pending = fresh?.status === 'PENDING_APPROVAL';
  const othersInLiveRound = live.some((s) => !mine.has(s.id));
  if (!pending || othersInLiveRound) {
    for (const s of live.filter((x) => mine.has(x.id) && (x.status === 'open' || x.status === 'waiting'))) {
      await call.repos.approvalSteps.updateIfStatus(s.id, s.status, { status: 'skipped' });
    }
  }
  if (pending) await rollForwardApproval(call, request.id);
}

/**
 * submitRequest {requestNo, selectedQuoteId?, confirm}: DRAFT -> PENDING_APPROVAL
 * (or resubmit from CHANGES_REQUESTED). Fails while any block rule is unmet.
 */
export async function submitRequest(call: Call, input: SubmitRequestInput): Promise<SubmitResult> {
  requirePerson(call, 'submit a request');
  const request = await loadVisibleRequest(call, input);
  requireRequester(call, request, 'submit');
  const event = request.status === 'CHANGES_REQUESTED' ? 'RESUBMIT' : 'SUBMIT';
  if (!canTransition(request.status, event)) {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status} and cannot be submitted.`, { request });
  }
  const quote = input.selectedQuoteId ? await quoteOf(call, request, input.selectedQuoteId) : null;
  const [storedLines, quotes, costCenterRow] = await Promise.all([
    call.repos.lines.listByRequest(request.id),
    call.repos.quotes.listByRequest(request.id),
    call.repos.costCenters.getById(request.costCenterId),
  ]);
  // Cost centers in use are only deactivated, never deleted, so the row always exists.
  const costCenter = costCenterRow!;
  const { lines, updates } = linesWithQuote(storedLines, quote);
  if (lines.length === 0) throw fail('VALIDATION', 'lines: a request needs at least one line.', { request });
  if (!request.needBy) throw fail('VALIDATION', 'needBy: set a need-by date before submitting.', { request });

  // Budget is evaluated for today's period (the submit date), excluding this request.
  const evaluation = await evaluateRequest(call, { request: { ...request, submittedAt: request.submittedAt }, lines, quoteCount: quotes.length, costCenter });
  if (evaluation.blockers.length) {
    throw fail('VALIDATION', `${request.requestNo} cannot be submitted yet: ${evaluation.blockers.map((b) => b.message).join(' ')}`, {
      request, details: { violations: evaluation.blockers },
    });
  }
  const chainText = evaluation.chain.map((s) => `${s.stepNo}. ${roleLabel(s.role)}`).join(', ');
  // No budget at all (hasBudget false) counts as over budget too: Finance must override.
  const overText = !evaluation.status.hasBudget
    ? ` No budget is set for this cost center and period, so Finance must add an override note.`
    : evaluation.impact.overBudget ? ` It is ${call.fmt(evaluation.impact.amountOverMinor)} over the remaining budget, so Finance must add an override note.` : '';
  requireConfirm(
    input,
    `Submit ${request.requestNo} "${request.title}" for ${call.fmt(evaluation.totalMinor)}${quote ? ` with ${quote.vendor}` : ''}? Approvals: ${chainText}.${overText}`,
    { requestNo: request.requestNo, total: call.dec(evaluation.totalMinor), approvalSteps: policyView(call, evaluation.snapshot).approvalSteps },
  );

  // Writes are ordered so that a crash at any point leaves a safe state, and
  // the request status flip is the LAST write (the commit point):
  //   1. copy the selected quote's prices into the lines (idempotent),
  //   2. create the new approval round (old rounds are superseded),
  //   3. flip the status with the optimistic version check.
  // A crash before 3 leaves the request in its old state; listMyApprovals,
  // reminders and decideRequest only act on PENDING_APPROVAL requests, so the
  // unused round is harmless and the next submit supersedes it.
  //
  // Double submit (two confirmed calls at once): both create a round, only
  // one wins the version check. The loser must not touch the winner's steps,
  // see retireLosingRound.
  for (const u of updates) {
    // The updates were built from storedLines, so the line is always found.
    const line = storedLines.find((l) => l.lineNo === u.lineNo)!;
    await call.repos.lines.update(line.id, u.fields);
  }
  const steps = await startNewRound(call, request, evaluation.chain);
  const saved = await call.repos.requests.update(request.id, request.version, {
    status: transition(request.status, event),
    submittedAt: request.submittedAt ?? call.now,
    totalMinor: evaluation.totalMinor,
    policySnapshot: evaluation.snapshot,
    selectedQuoteId: quote ? quote.id : undefined,
  }, call.now);
  if (!saved) {
    // Someone else changed the request first (often: the same person's second click).
    await retireLosingRound(call, request, steps.map((s) => s.id));
    throw conflict(request);
  }
  await call.audit({
    request,
    eventType: 'SUBMITTED',
    writeCall: true,
    payload: {
      event, total: call.dec(evaluation.totalMinor), overBudget: evaluation.impact.overBudget, chain: evaluation.chain, selectedQuoteId: quote?.id ?? null,
      // Demo mode put the requester on one of their own steps: say so in the trail.
      ...(evaluation.chain.some((c) => c.approverId === request.requesterAccountId) ? { demo_mode: true } : {}),
    },
  });
  // A total above zero always needs the owner step, and blockers were checked: never empty.
  const first = steps[0]!;
  await syncJira(call, request.id, [
    { kind: 'label' },
    { kind: 'comment', text: `${request.requestNo} is waiting for your approval (step 1, ${roleLabel(first.role)}).`, mentionAccountId: first.approverId },
  ]);
  return {
    requestNo: request.requestNo,
    status: 'PENDING_APPROVAL',
    version: request.version + 1,
    total: call.dec(evaluation.totalMinor),
    currency: call.cfg.currency,
    firstApprover: { accountId: first.approverId, role: first.role },
    approvalSteps: steps.map((s) => ({ stepNo: s.stepNo, role: s.role, approverAccountId: s.approverId, status: s.status })),
  };
}

/** 'request_changes' (UI) and 'changes' (agent) mean the same decision. */
function normaliseDecision(value: unknown): Decision {
  const d = String(value ?? '').trim().toLowerCase();
  if (d === 'request_changes' || d === 'request-changes') return 'changes';
  if (!['approve', 'reject', 'changes'].includes(d)) throw fail('VALIDATION', 'decision: must be approve, reject or changes.');
  return d as Decision; // checked on the line above
}

/**
 * Can the caller decide the open step? Uses the domain rule, and also lets any
 * Finance member decide a Finance step (spec 11.1 "only a Finance step").
 *
 * Demo mode (admin setting, one person plays every role) relaxes the two
 * segregation rules: the requester may decide a step assigned to them and one
 * person may approve several steps. The answer says whether the decision
 * relied on that (`demoMode: true`) so the caller can audit it.
 */
async function checkDecider(
  call: Call,
  request: PurchaseRequest,
  live: ApprovalStepRecord[],
): Promise<{ step: ApprovalStepRecord; demoMode: boolean }> {
  const actorId = call.ctx.accountId;
  // An approved step counts for whoever actually decided it (a Finance member may decide for the assigned person).
  live = live.map((s) => (s.status === 'approved' && s.decidedBy ? { ...s, approverId: s.decidedBy } : s));
  const strictTwice = call.cfg.roles.allowSamePersonTwice === true;
  const demo = isDemoMode(call);
  const financeOk = async (open: ApprovalStepRecord | undefined) => open?.role === 'finance' && (demo || actorId !== request.requesterAccountId) && isFinanceFor(await call.roles(), request);
  /** Run the domain check with the given relaxations (plus the Finance re-check). */
  const verdictFor = async (relax: boolean) => {
    const base = { steps: live, actorId, requesterId: request.requesterAccountId, allowSamePersonTwice: strictTwice || relax, allowSelfApproval: relax };
    let verdict = canDecide(base);
    const open = openStep(live);
    // Global Finance may decide any Finance step; a cost center's finance account only for its own cost center.
    if (!verdict.ok && (relax || actorId !== request.requesterAccountId) && await financeOk(open)) {
      // Re-check as if the step were assigned to this Finance member (keeps the "two steps" rule).
      // `open!`: financeOk only answers true when a step is open.
      verdict = canDecide({ ...base, steps: live.map((s) => (s.id === open!.id ? { ...s, approverId: actorId } : s)) });
    }
    return verdict;
  };
  const strict = await verdictFor(false);
  if (strict.ok) return { step: strict.step, demoMode: false };
  if (demo) {
    const relaxed = await verdictFor(true);
    if (relaxed.ok) return { step: relaxed.step, demoMode: true };
    // Even demo mode refuses: give the reason that still applies (e.g. "not assigned to you").
    // canDecide types its code as text, but only ever answers with FORBIDDEN.
    throw fail(relaxed.code as ErrorCode, relaxed.message, { request });
  }
  throw fail(strict.code as ErrorCode, strict.message, { request });
}

/**
 * decideRequest {requestNo, decision, comment, confirm}. Budget is
 * re-evaluated at every approval (spec 11.6): over budget means a comment
 * (override note) is required, and a Finance step is added if the chain has none.
 */
export async function decideRequest(call: Call, input: DecideRequestInput): Promise<DecisionResult> {
  requirePerson(call, 'approve, reject or request changes');
  const decision = normaliseDecision(input.decision);
  const comment = validateString('comment', input.comment, { max: 1000, required: false }) ?? '';
  const request = await loadVisibleRequest(call, input);
  if (request.status !== 'PENDING_APPROVAL') {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status}; there is nothing to decide.`, { request });
  }
  const all = await call.repos.approvalSteps.listByRequest(request.id);
  const live = currentRound(all);
  const { step, demoMode: viaDemo } = await checkDecider(call, request, live);
  const demo = isDemoMode(call);
  // Cost centers in use are only deactivated, never deleted, so the row always exists.
  const costCenter = (await call.repos.costCenters.getById(request.costCenterId))!;
  const { impact } = await impactOf(call, request, costCenter);

  // Dry run: throws VALIDATION when a comment is missing (reject, changes, over budget).
  // Nothing has been written yet.
  const asDecider = live.map((s) => (s.id === step.id ? { ...s, approverId: call.ctx.accountId } : s));
  let { steps: nextSteps, event } = applyDecision(asDecider, decision, { comment, overBudget: impact.overBudget });

  // Over budget at the last step without any Finance approval: Finance must override.
  let addFinance: Pick<NewApprovalStep, 'stepNo' | 'role' | 'approverId'> | null = null;
  if (event === 'APPROVE_LAST' && impact.overBudget && !live.some((s) => s.role === 'finance')) {
    const financeId = approversFor(call, costCenter).finance;
    if (!financeId || (financeId === request.requesterAccountId && !demo)) {
      throw fail('VALIDATION', 'This request is now over budget and needs a Finance override, but no Finance approver is configured. Ask an admin.', { request });
    }
    addFinance = { stepNo: live.length + 1, role: 'finance', approverId: financeId };
    event = 'APPROVE_STEP';
  }
  const verb = { approve: 'Approve', reject: 'Reject', changes: 'Request changes on' }[decision];
  requireConfirm(input, `${verb} ${request.requestNo} "${request.title}" (${call.fmt(request.totalMinor)}) as ${roleLabel(step.role)}?${impact.overBudget ? ` It is ${call.fmt(impact.amountOverMinor)} over budget.` : ''}`, {
    requestNo: request.requestNo, decision, role: step.role, overBudget: impact.overBudget,
  });

  const status = transition(request.status, event);
  // Write order (commit point last, every step safe to crash after):
  //   0. over budget at the last step: INSERT the Finance override step as
  //      'waiting' FIRST. From then on the round is never "all approved", so
  //      neither a crash nor the repair job can turn the request APPROVED
  //      without Finance (a stray waiting Finance step is harmless: it is
  //      only reached after the current step is approved);
  //   1. record the decision on the step with a compare-and-swap on its
  //      status (and assigned approver): two clicks can never both count;
  //   2. open the next step (the following one, or the Finance step);
  //   3. move the request with the optimistic version check.
  // If we crash after 1 or 2, the repair job (rollForwardApproval) finishes
  // the move from the recorded decisions.
  let financeStep: NewApprovalStep | null = null;
  if (addFinance) {
    financeStep = { id: call.repos.newId(), requestId: request.id, roundNo: step.roundNo, ...addFinance, status: 'waiting', openedAt: null };
    await call.repos.approvalSteps.insert(financeStep);
  }
  // `step` is one of the live steps and nextSteps is a copy of them: both look-ups always succeed.
  const decided = nextSteps.find((s) => s.id === step.id)!;
  const recorded = await call.repos.approvalSteps.updateIfStatus(step.id, 'open', {
    status: decision === 'changes' ? 'changes_requested' : decided.status,
    decidedAt: call.now, decidedBy: call.ctx.accountId, comment, source: call.ctx.source,
  }, live.find((s) => s.id === step.id)!.approverId);
  if (!recorded) {
    // Someone else decided (or reassigned) the step first: retire our Finance step.
    if (financeStep) await call.repos.approvalSteps.updateIfStatus(financeStep.id, 'waiting', { status: 'skipped' });
    throw conflict(request);
  }
  let nextStep: NewApprovalStep | undefined = financeStep ?? nextSteps.find((s) => s.status === 'open' && s.id !== step.id);
  if (nextStep) {
    await call.repos.approvalSteps.updateIfStatus(nextStep.id, 'waiting', { status: 'open', openedAt: call.now });
    nextStep = { ...nextStep, status: 'open', openedAt: call.now };
  }
  if (financeStep) {
    await call.audit({ request, eventType: 'FINANCE_OVERRIDE_REQUIRED', payload: { amountOver: call.dec(impact.amountOverMinor) } });
  }
  const saved = await call.repos.requests.update(request.id, request.version, {
    status,
    approvedTotalMinor: status === 'APPROVED' ? request.totalMinor : undefined,
  }, call.now);
  let finalStatus = status;
  let finalVersion = request.version + 1;
  if (!saved) {
    // The decision is recorded; something else touched the request row in
    // between. Finish the move from the recorded steps instead of failing.
    await rollForwardApproval(call, request.id);
    // Report what is stored now: a stale version would make the next edit fail with CONFLICT.
    const fresh = await call.repos.requests.getById(request.id);
    finalStatus = fresh?.status ?? status;
    finalVersion = fresh?.version ?? finalVersion;
  }
  await call.audit({
    request,
    eventType: 'DECISION',
    writeCall: true,
    payload: {
      // stepId/round tie the decision to its approval step (the panel marks demo-mode steps).
      decision, role: step.role, stepNo: step.stepNo, stepId: step.id, round: step.roundNo, comment, overBudget: impact.overBudget, amountOver: call.dec(impact.amountOverMinor), from: request.status, to: status,
      // Allowed only because demo mode relaxed segregation of duties: mark it in the trail.
      ...(viaDemo ? { demo_mode: true } : {}),
    },
  });
  await syncJira(call, request.id, decisionMessages(request, decision, status, step, nextStep, comment));
  return {
    requestNo: request.requestNo,
    decision,
    status: finalStatus,
    version: finalVersion,
    nextApprover: nextStep ? { accountId: nextStep.approverId, role: nextStep.role } : null,
  };
}

/** Jira label + comment for a decision (FR-13: mention whoever acts next). */
function decisionMessages(
  request: PurchaseRequest,
  decision: Decision,
  status: RequestStatus,
  step: ApprovalStepRecord,
  nextStep: NewApprovalStep | undefined,
  comment: string,
): JiraSyncItem[] {
  const items: JiraSyncItem[] = [];
  if (status !== request.status) items.push({ kind: 'label' });
  if (nextStep) {
    items.push({ kind: 'comment', text: `${roleLabel(step.role)} approved ${request.requestNo}. It now waits for your approval (${roleLabel(nextStep.role)}).`, mentionAccountId: nextStep.approverId });
  } else if (status === 'APPROVED') {
    items.push({ kind: 'comment', text: `${request.requestNo} is fully approved and ready for a purchase order.`, mentionAccountId: request.requesterAccountId });
  } else {
    const what = decision === 'reject' ? 'rejected' : 'sent back for changes';
    items.push({ kind: 'comment', text: `${request.requestNo} was ${what} by ${roleLabel(step.role)}: ${comment}`, mentionAccountId: request.requesterAccountId });
  }
  return items;
}


/**
 * What a PENDING_APPROVAL request whose live round has NO open step should
 * become, judged from the decisions already recorded on its steps. Such a
 * request is left behind when a call crashed between recording a decision and
 * moving the request (decideRequest writes the step first, the request last).
 * @param live steps of the current round
 */
export function approvalFix(live: readonly { id: string; stepNo: number; status: StepStatus }[]): ApprovalFix {
  if (live.length === 0) return { restart: true };
  if (live.some((s) => s.status === 'rejected')) return { status: 'REJECTED', event: 'REJECT' };
  if (live.some((s) => s.status === 'changes_requested')) return { status: 'CHANGES_REQUESTED', event: 'REQUEST_CHANGES' };
  const waiting = live.filter((s) => s.status === 'waiting').sort((a, b) => a.stepNo - b.stepNo);
  if (waiting.length) return { open: waiting[0]! }; // not empty, just checked
  if (live.every((s) => s.status === 'approved')) return { status: 'APPROVED', event: 'APPROVE_LAST' };
  return { restart: true };
}

/**
 * Repair check (scheduled job, and decideRequest after a lost race): a
 * PENDING_APPROVAL request must always have exactly one open step. If it has
 * none, finish the move the recorded decisions imply (roll FORWARD, never
 * undo a decision), or restart the chain from the stored policy snapshot.
 * @returns what was fixed, or null
 */
export async function rollForwardApproval(call: Call, requestId: string): Promise<ApprovalRepair | null> {
  for (let i = 0; i < 3; i += 1) {
    const request = await call.repos.requests.getById(requestId);
    if (!request || request.status !== 'PENDING_APPROVAL') return null;
    // Older rounds must not keep open steps (a crash inside startNewRound).
    const retired = await retireStaleRounds(call, request);
    const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
    if (openStep(live)) return retired ? { action: 'retired-old-round' } : null; // consistent
    const fix = approvalFix(live);
    if (fix.open) {
      if (await call.repos.approvalSteps.updateIfStatus(fix.open.id, 'waiting', { status: 'open', openedAt: call.now })) {
        return { action: 'opened-next-step', stepNo: fix.open.stepNo };
      }
      continue;
    }
    if (fix.event === 'APPROVE_LAST') {
      // Last line of defence: never complete an approval that is over budget
      // (or has no budget) without a Finance step, even for steps written by
      // an older version or by hand. Add the Finance step instead.
      const added = await addMissingFinanceStep(call, request, live);
      if (added) return added;
      if (added === false) return null; // no Finance approver: leave it for a person
    }
    if (fix.status) {
      const ok = await call.repos.requests.update(request.id, request.version, {
        status: transition(request.status, fix.event),
        approvedTotalMinor: fix.status === 'APPROVED' ? request.totalMinor : undefined,
      }, call.now);
      if (ok) return { action: 'completed-decision', status: fix.status };
      continue;
    }
    const chain = request.policySnapshot?.chain ?? [];
    if (chain.length === 0) return null; // nothing to restart from; leave it for a person
    await startNewRound(call, request, chain);
    return { action: 'restarted-chain' };
  }
  return null;
}

/**
 * Before the repair job approves a request: if it is over budget now and its
 * live round has no Finance step, add an open Finance step (and audit
 * FINANCE_OVERRIDE_REQUIRED) instead of approving.
 * Two overlapping repair runs could both insert one; both then keep only the
 * step with the smallest id and skip the other, so exactly one stays open.
 * @returns null: nothing
 *   needed (approve), false: needed but no Finance approver is configured
 */
async function addMissingFinanceStep(
  call: Call,
  request: PurchaseRequest,
  live: readonly ApprovalStepRecord[],
): Promise<ApprovalRepair | null | false> {
  if (live.some((s) => s.role === 'finance')) return null;
  const costCenter = await call.repos.costCenters.getById(request.costCenterId);
  if (!costCenter) return false;
  const { impact } = await impactOf(call, request, costCenter);
  if (!impact.overBudget) return null;
  const financeId = approversFor(call, costCenter).finance;
  if (!financeId || (financeId === request.requesterAccountId && !isDemoMode(call))) return false;
  const stepNo = live.reduce((max, s) => Math.max(max, s.stepNo), 0) + 1;
  // `live[0]!`: approvalFix answers APPROVE_LAST only for a round that has steps.
  await call.repos.approvalSteps.insert({
    id: call.repos.newId(), requestId: request.id, roundNo: live[0]!.roundNo, stepNo, role: 'finance', approverId: financeId, status: 'open', openedAt: call.now,
  });
  const dupes = currentRound(await call.repos.approvalSteps.listByRequest(request.id))
    .filter((s) => s.role === 'finance' && s.stepNo === stepNo && s.status === 'open')
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const extra of dupes.slice(1)) await call.repos.approvalSteps.updateIfStatus(extra.id, 'open', { status: 'skipped' });
  await call.audit({ request, eventType: 'FINANCE_OVERRIDE_REQUIRED', payload: { amountOver: call.dec(impact.amountOverMinor), by: 'repair' } });
  return { action: 'added-finance-step', stepNo };
}

/**
 * reassignStep {requestNo, approverAccountId, reason, stepNo?} (spec 11.6
 * "Approver leaves or is deactivated"): Finance (global, or the cost center's
 * finance account) or a Jira admin hands an open or waiting step of the live
 * round to someone else. A reason is required and audited. The usual rules
 * still apply: never the requester, and never someone who already approved
 * another step of this round (unless the admin allowed that).
 *
 * Segregation of duties: the caller must not be the requester of this request
 * (a requester who is also Finance or admin could otherwise steer their own
 * approval), and must not hand a step to themselves (that would let one
 * person pick who approves AND approve). Every refusal is audited as a
 * REFUSED event by the service wrapper (src/service/index.ts).
 */
export async function reassignStep(call: Call, input: ReassignStepInput): Promise<ReassignResult> {
  requirePerson(call, 'reassign an approval step');
  const request = await loadVisibleRequest(call, input);
  const roles = await call.roles();
  if (!roles.isAdmin && !isFinanceFor(roles, request)) {
    throw fail('FORBIDDEN', 'Only Finance or a Jira admin can reassign an approval step.', { request });
  }
  requireNotRequester(call, request, 'reassign its approval steps');
  if (request.status !== 'PENDING_APPROVAL') {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status}; only steps of a pending request can be reassigned.`, { request });
  }
  const reason = validateString('reason', input.reason, { max: 1000 });
  const newApprover = validateString('approverAccountId', input.approverAccountId, { max: 128 });
  if (!isAccountId(newApprover)) throw fail('VALIDATION', 'approverAccountId: must be an Atlassian account id.', { request });
  if (newApprover === request.requesterAccountId) {
    throw fail('FORBIDDEN', 'The requester cannot approve their own request.', { request });
  }
  if (newApprover === call.ctx.accountId) {
    throw fail('FORBIDDEN', 'You cannot reassign an approval step to yourself; pick someone else.', { request });
  }
  const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
  const step = input.stepNo === undefined || input.stepNo === null
    ? openStep(live)
    : live.find((s) => s.stepNo === input.stepNo);
  if (!step || !['open', 'waiting'].includes(step.status)) {
    throw fail('VALIDATION', `stepNo: ${request.requestNo} has no open or waiting step${input.stepNo ? ` ${input.stepNo}` : ''} to reassign.`, { request });
  }
  if (step.approverId === newApprover) throw fail('VALIDATION', 'approverAccountId: the step is already assigned to this person.', { request });
  const approvedOther = live.some((s) => s.status === 'approved' && (s.decidedBy ?? s.approverId) === newApprover);
  if (approvedOther && call.cfg.roles.allowSamePersonTwice !== true) {
    throw fail('FORBIDDEN', 'That person already approved another step of this request.', { request });
  }
  const changed = await call.repos.approvalSteps.updateIfStatus(step.id, step.status, { approverId: newApprover }, step.approverId);
  if (!changed) throw conflict(request);
  await call.audit({
    request,
    eventType: 'STEP_REASSIGNED',
    writeCall: true,
    payload: { stepNo: step.stepNo, role: step.role, from: step.approverId, to: newApprover, reason },
  });
  if (step.status === 'open') {
    await syncJira(call, request.id, [{
      kind: 'comment',
      text: `${request.requestNo} was reassigned to you for approval (${roleLabel(step.role)}): ${reason}`,
      mentionAccountId: newApprover,
    }]);
  }
  return { requestNo: request.requestNo, stepNo: step.stepNo, role: step.role, approverAccountId: newApprover, previousApproverAccountId: step.approverId };
}
