/**
 * Submit and decide (spec 8.2, 8.3, FR-11 to FR-17). People only: these
 * methods refuse calls that come in through MCP (FR-12, FR-26).
 *
 * Confirmation pattern (spec 6): when `confirm` is not exactly true we do every
 * check, write nothing, and answer CONFIRMATION_REQUIRED with a summary the
 * agent reads back to the person. confirm is a guard against accidental calls,
 * NOT a security control: authorization never depends on it.
 */
import { applyDecision, canDecide, canTransition, openStep, transition, validateString } from '../domain/index.js';
import { loadVisibleRequest, requirePerson, requireRequester } from './access.js';
import { impactOf } from './budget.js';
import { fail } from './errors.js';
import { conflict } from './edit.js';
import { syncJira } from './jiraSync.js';
import { approversFor, evaluateRequest, policyView } from './policyEval.js';
import { quoteLineUpdates, quoteOf } from './quotes.js';
import { currentRound, roleLabel, startNewRound } from './steps.js';

/** Throw CONFIRMATION_REQUIRED (with a summary) unless confirm === true. */
function requireConfirm(input, summary, details) {
  if (input.confirm !== true) {
    throw fail('CONFIRMATION_REQUIRED', `${summary} Ask the person to confirm, then call again with confirm=true.`, { details });
  }
}

/** Apply a selected quote to the lines in memory (nothing saved). */
function linesWithQuote(lines, quote) {
  if (!quote) return { lines, updates: [] };
  const { updates } = quoteLineUpdates(lines, quote);
  const next = lines.map((l) => ({ ...l, ...(updates.find((u) => u.lineNo === l.lineNo)?.fields ?? {}) }));
  return { lines: next, updates };
}

/**
 * submitRequest {requestNo, selectedQuoteId?, confirm}: DRAFT -> PENDING_APPROVAL
 * (or resubmit from CHANGES_REQUESTED). Fails while any block rule is unmet.
 */
export async function submitRequest(call, input) {
  requirePerson(call, 'submit a request');
  const request = await loadVisibleRequest(call, input);
  requireRequester(call, request, 'submit');
  const event = request.status === 'CHANGES_REQUESTED' ? 'RESUBMIT' : 'SUBMIT';
  if (!canTransition(request.status, event)) {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status} and cannot be submitted.`, { request });
  }
  const quote = input.selectedQuoteId ? await quoteOf(call, request, input.selectedQuoteId) : null;
  const [storedLines, quotes, costCenter] = await Promise.all([
    call.repos.lines.listByRequest(request.id),
    call.repos.quotes.listByRequest(request.id),
    call.repos.costCenters.getById(request.costCenterId),
  ]);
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
  const overText = evaluation.impact.overBudget ? ` It is ${call.fmt(evaluation.impact.amountOverMinor)} over the remaining budget, so Finance must add an override note.` : '';
  requireConfirm(
    input,
    `Submit ${request.requestNo} "${request.title}" for ${call.fmt(evaluation.totalMinor)}${quote ? ` with ${quote.vendor}` : ''}? Approvals: ${chainText}.${overText}`,
    { requestNo: request.requestNo, total: call.dec(evaluation.totalMinor), approvalSteps: policyView(call, evaluation.snapshot).approvalSteps },
  );

  const saved = await call.repos.requests.update(request.id, request.version, {
    status: transition(request.status, event),
    submittedAt: request.submittedAt ?? call.now,
    totalMinor: evaluation.totalMinor,
    policySnapshot: evaluation.snapshot,
    selectedQuoteId: quote ? quote.id : undefined,
  }, call.now);
  if (!saved) throw conflict(request);
  for (const u of updates) {
    const line = storedLines.find((l) => l.lineNo === u.lineNo);
    await call.repos.lines.update(line.id, u.fields);
  }
  const steps = await startNewRound(call, request, evaluation.chain);
  await call.audit({
    request,
    eventType: 'SUBMITTED',
    writeCall: true,
    payload: { event, total: call.dec(evaluation.totalMinor), overBudget: evaluation.impact.overBudget, chain: evaluation.chain, selectedQuoteId: quote?.id ?? null },
  });
  const first = steps[0];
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
function normaliseDecision(value) {
  const d = String(value ?? '').trim().toLowerCase();
  if (d === 'request_changes' || d === 'request-changes') return 'changes';
  if (!['approve', 'reject', 'changes'].includes(d)) throw fail('VALIDATION', 'decision: must be approve, reject or changes.');
  return d;
}

/**
 * Can the caller decide the open step? Uses the domain rule, and also lets any
 * Finance member decide a Finance step (spec 11.1 "only a Finance step").
 */
async function checkDecider(call, request, live) {
  const actorId = call.ctx.accountId;
  // An approved step counts for whoever actually decided it (a Finance member may decide for the assigned person).
  live = live.map((s) => (s.status === 'approved' && s.decidedBy ? { ...s, approverId: s.decidedBy } : s));
  const base = { steps: live, actorId, requesterId: request.requesterAccountId, allowSamePersonTwice: call.cfg.roles.allowSamePersonTwice === true };
  let verdict = canDecide(base);
  const open = openStep(live);
  if (!verdict.ok && open?.role === 'finance' && actorId !== request.requesterAccountId && (await call.roles()).isFinance) {
    // Re-check as if the step were assigned to this Finance member (keeps the "two steps" rule).
    verdict = canDecide({ ...base, steps: live.map((s) => (s.id === open.id ? { ...s, approverId: actorId } : s)) });
  }
  if (!verdict.ok) throw fail(verdict.code, verdict.message, { request });
  return verdict.step;
}

/**
 * decideRequest {requestNo, decision, comment, confirm}. Budget is
 * re-evaluated at every approval (spec 11.6): over budget means a comment
 * (override note) is required, and a Finance step is added if the chain has none.
 */
export async function decideRequest(call, input) {
  requirePerson(call, 'approve, reject or request changes');
  const decision = normaliseDecision(input.decision);
  const comment = validateString('comment', input.comment, { max: 1000, required: false }) ?? '';
  const request = await loadVisibleRequest(call, input);
  if (request.status !== 'PENDING_APPROVAL') {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status}; there is nothing to decide.`, { request });
  }
  const all = await call.repos.approvalSteps.listByRequest(request.id);
  const live = currentRound(all);
  const step = await checkDecider(call, request, live);
  const costCenter = await call.repos.costCenters.getById(request.costCenterId);
  const { impact } = await impactOf(call, request, costCenter);

  // Dry run: throws VALIDATION when a comment is missing (reject, changes, over budget).
  const asDecider = live.map((s) => (s.id === step.id ? { ...s, approverId: call.ctx.accountId } : s));
  let { steps: nextSteps, event } = applyDecision(asDecider, decision, { comment, overBudget: impact.overBudget });

  // Over budget at the last step without any Finance approval: Finance must override.
  let addFinance = null;
  if (event === 'APPROVE_LAST' && impact.overBudget && !live.some((s) => s.role === 'finance')) {
    const financeId = approversFor(call, costCenter).finance;
    if (!financeId || financeId === request.requesterAccountId) {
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
  const saved = await call.repos.requests.update(request.id, request.version, {
    status,
    approvedTotalMinor: status === 'APPROVED' ? request.totalMinor : undefined,
  }, call.now);
  if (!saved) throw conflict(request);

  const decided = nextSteps.find((s) => s.id === step.id);
  await call.repos.approvalSteps.update(step.id, {
    status: decision === 'changes' ? 'changes_requested' : decided.status,
    decidedAt: call.now, decidedBy: call.ctx.accountId, comment, source: call.ctx.source,
  });
  let nextStep = nextSteps.find((s) => s.status === 'open' && s.id !== step.id);
  if (nextStep) await call.repos.approvalSteps.update(nextStep.id, { status: 'open', openedAt: call.now });
  if (addFinance) {
    nextStep = { id: call.repos.newId(), requestId: request.id, roundNo: step.roundNo, ...addFinance, status: 'open', openedAt: call.now };
    await call.repos.approvalSteps.insert(nextStep);
    await call.audit({ request, eventType: 'FINANCE_OVERRIDE_REQUIRED', payload: { amountOver: call.dec(impact.amountOverMinor) } });
  }
  await call.audit({
    request,
    eventType: 'DECISION',
    writeCall: true,
    payload: { decision, role: step.role, stepNo: step.stepNo, comment, overBudget: impact.overBudget, amountOver: call.dec(impact.amountOverMinor), from: request.status, to: status },
  });
  await syncJira(call, request.id, decisionMessages(request, decision, status, step, nextStep, comment));
  return {
    requestNo: request.requestNo,
    decision,
    status,
    version: request.version + 1,
    nextApprover: nextStep ? { accountId: nextStep.approverId, role: nextStep.role } : null,
  };
}

/** Jira label + comment for a decision (FR-13: mention whoever acts next). */
function decisionMessages(request, decision, status, step, nextStep, comment) {
  const items = [];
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

