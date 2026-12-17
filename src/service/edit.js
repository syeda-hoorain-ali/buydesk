/**
 * The one place that changes a request's lines or header fields.
 *
 * Every edit (add line, update fields, remove line, select quote) goes
 * through `applyEdit`, which:
 *   1. checks the caller is the requester and the state allows editing,
 *   2. builds the new lines in memory and validates 1 to 50 lines (FR-04),
 *   3. re-evaluates policy and budget (FR-10),
 *   4. while approval is pending, supersedes the old decisions and restarts
 *      the approval chain at step 1 with a freshly resolved chain (see below),
 *   5. saves the header with the optimistic version check (CONFLICT on a race),
 *   6. applies line changes, and
 *   7. writes the audit event last.
 *
 * Which edits reset approvals? FR-17 names quantity, unit price, vendor and
 * cost center as "material". We go further on purpose: while a request is
 * PENDING_APPROVAL, EVERY edit (title, description, justification, need-by
 * date, a line's description or category too) resets the chain, because an
 * approver approved what they saw. A category change can also add a step
 * (for example Security for "Software"), so the chain is always re-resolved
 * from a fresh policy evaluation. Earlier approvals stay in the trail,
 * marked superseded.
 *
 * Order matters for crash safety: the reset (4) happens BEFORE the header
 * save (5). A crash in between leaves approvals reset for an edit that did
 * not land, which is safe (people approve again); the opposite order could
 * leave an edited request carrying approvals given for the old content.
 */
import { isMaterialEdit, validateLineCount } from '../domain/index.js';
import { requireRequester } from './access.js';
import { budgetView } from './budget.js';
import { fail } from './errors.js';
import { syncJira } from './jiraSync.js';
import { evaluateRequest, policyView } from './policyEval.js';
import { startNewRound } from './steps.js';
// Circular import (approval.js uses conflict() from here); only used inside functions, so it is safe.
import { retireLosingRound } from './approval.js';
import { EDITABLE } from './views.js';

/** States in which edits are possible at all. PENDING_APPROVAL edits reset approvals. */
const EDIT_STATES = [...EDITABLE, 'PENDING_APPROVAL'];

/**
 * @param {object} call
 * @param {object} request current row
 * @param {object} plan
 * @param {number} [plan.expectedVersion] version the caller read (defaults to current)
 * @param {object} [plan.header] header fields to change (title, description, justification, needBy, costCenterId)
 * @param {{lineNo:number, fields:object}[]} [plan.lineUpdates]
 * @param {object[]} [plan.lineInserts] new lines {description, quantity, unitPriceMinor, vendor, category}
 * @param {number[]} [plan.lineDeletes] line numbers to delete
 * @param {string} [plan.selectedQuoteId]
 * @param {string} plan.eventType audit event type
 * @param {object} [plan.auditPayload]
 * @param {string[]} [plan.allowedStates] narrower states (e.g. quotes only before submit)
 */
export async function applyEdit(call, request, plan) {
  requireRequester(call, request, 'change');
  const allowed = plan.allowedStates ?? EDIT_STATES;
  if (!allowed.includes(request.status)) {
    throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status} and can no longer be edited.`, { request });
  }
  const expectedVersion = plan.expectedVersion ?? request.version;
  if (expectedVersion !== request.version) throw conflict(request);

  const oldLines = await call.repos.lines.listByRequest(request.id);
  const newLines = buildNewLines(call, request, oldLines, plan);
  validateLineCount(newLines.length);

  const header = { ...(plan.header ?? {}) };
  const next = { ...request, ...header };
  const costCenter = await call.repos.costCenters.getById(next.costCenterId);
  const quotes = await call.repos.quotes.listByRequest(request.id);
  const evaluation = await evaluateRequest(call, { request: next, lines: newLines, quoteCount: quotes.length, costCenter });
  const material = isMaterialEdit({ costCenterId: request.costCenterId, lines: oldLines }, { costCenterId: next.costCenterId, lines: newLines });
  // While pending, any edit resets the chain (see the header comment).
  const resetApprovals = request.status === 'PENDING_APPROVAL';
  if (resetApprovals && evaluation.blockers.length) {
    throw fail('VALIDATION', `This change would break policy: ${evaluation.blockers.map((b) => b.message).join(' ')}`, { request });
  }

  // 4. reset first (safe direction if we crash before the save).
  let newRound = null;
  if (resetApprovals) newRound = await startNewRound(call, request, evaluation.chain);

  // 5. header: the version check makes a concurrent edit fail before any line changes.
  const saved = await call.repos.requests.update(request.id, expectedVersion, {
    ...header,
    totalMinor: evaluation.totalMinor,
    policySnapshot: evaluation.snapshot,
    selectedQuoteId: plan.selectedQuoteId,
  }, call.now);
  if (!saved) {
    // Lost to a concurrent change: retire only the round THIS call opened (see retireLosingRound).
    if (newRound) await retireLosingRound(call, request, newRound.map((s) => s.id));
    throw conflict(request);
  }

  // 6. lines.
  await writeLines(call, request, oldLines, newLines);

  let firstApprover = null;
  if (newRound) firstApprover = await announceReset(call, request, newRound, plan.reason ?? 'edit while pending');

  await call.audit({
    request,
    eventType: plan.eventType,
    writeCall: true,
    payload: { ...(plan.auditPayload ?? {}), material, approvalsReset: resetApprovals, total: call.dec(evaluation.totalMinor), currency: call.cfg.currency },
  });

  return {
    requestNo: request.requestNo,
    issueKey: request.issueKey,
    status: request.status,
    version: expectedVersion + 1,
    total: call.dec(evaluation.totalMinor),
    currency: call.cfg.currency,
    policy: policyView(call, evaluation.snapshot),
    budgetImpact: budgetView(call, evaluation.status, evaluation.impact),
    approvalsReset: resetApprovals,
    ...(firstApprover ? { firstApprover } : {}),
  };
}

/** A consistent CONFLICT error. */
export function conflict(request) {
  return fail('CONFLICT', `${request.requestNo} was changed by someone else. Re-read it and try again.`, { request });
}

/** Apply updates, inserts and deletes to a copy of the lines; renumbering is not done (line numbers are stable). */
function buildNewLines(call, request, oldLines, plan) {
  const deletes = new Set(plan.lineDeletes ?? []);
  const lines = oldLines.filter((l) => !deletes.has(l.lineNo)).map((l) => ({ ...l }));
  for (const lineNo of deletes) {
    if (!oldLines.some((l) => l.lineNo === lineNo)) throw fail('VALIDATION', `lineNo: ${request.requestNo} has no line ${lineNo}.`, { request });
  }
  for (const u of plan.lineUpdates ?? []) {
    const line = lines.find((l) => l.lineNo === u.lineNo);
    if (!line) throw fail('VALIDATION', `lineNo: ${request.requestNo} has no line ${u.lineNo}.`, { request });
    for (const [k, v] of Object.entries(u.fields)) if (v !== undefined) line[k] = v;
  }
  let nextNo = Math.max(0, ...oldLines.map((l) => l.lineNo)) + 1;
  for (const ins of plan.lineInserts ?? []) {
    lines.push({ ...ins, id: call.repos.newId(), requestId: request.id, lineNo: nextNo, isNew: true });
    nextNo += 1;
  }
  return lines;
}

/** Persist the difference between old and new lines. */
async function writeLines(call, request, oldLines, newLines) {
  const keep = new Set(newLines.map((l) => l.id));
  for (const old of oldLines) if (!keep.has(old.id)) await call.repos.lines.delete(old.id);
  for (const line of newLines) {
    if (line.isNew) {
      await call.repos.lines.insert(line);
      continue;
    }
    const old = oldLines.find((l) => l.id === line.id);
    const changed = {};
    for (const k of ['description', 'quantity', 'unitPriceMinor', 'vendor', 'category']) if (old[k] !== line[k]) changed[k] = line[k];
    if (Object.keys(changed).length) await call.repos.lines.update(line.id, changed);
  }
}

/** After a reset while pending: audit it and tell the first approver in Jira. */
async function announceReset(call, request, steps, reason) {
  await call.audit({ request, eventType: 'APPROVALS_RESET', payload: { reason } });
  const first = steps[0];
  await syncJira(call, request.id, [{
    kind: 'comment',
    text: `${request.requestNo} was changed (${reason}) and needs your approval again (step 1, ${first.role}).`,
    mentionAccountId: first.approverId,
  }]);
  return { accountId: first.approverId, role: first.role };
}
