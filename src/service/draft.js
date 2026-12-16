/**
 * Drafting use cases: draftRequest, addRequestLine, updateRequest,
 * removeLine, cancelRequest.
 */
import {
  LIMITS, canTransition, transition, validateDate, validateQuantity, validateString, validateUnitPrice,
} from '../domain/index.js';
import { loadVisibleRequest, requireRequester } from './access.js';
import { isFinanceFor } from './call.js';
import { budgetView } from './budget.js';
import { findCostCenter, resolveCostCenter } from './costCenters.js';
import { fail } from './errors.js';
import { applyEdit } from './edit.js';
import { syncJira } from './jiraSync.js';
import { evaluateRequest, policyView } from './policyEval.js';
import { skipPendingSteps } from './steps.js';

/** BD-0001 style number from a counter value. */
export function formatRequestNo(n) {
  return `BD-${String(n).padStart(4, '0')}`;
}

/** Validate and convert one line's inputs (decimal unit price -> minor units). */
export function cleanLine(call, input) {
  return {
    description: validateString('description', input.description, { max: LIMITS.description }),
    quantity: validateQuantity(input.quantity),
    unitPriceMinor: validateUnitPrice(input.unitPrice, call.cfg.decimals),
    vendor: validateString('vendor', input.vendor, { max: 255, required: false }) ?? null,
    category: validateString('category', input.category, { max: 64, required: false }) ?? null,
  };
}

/** The short answer every draft-changing call returns. */
function draftResult(call, request, evaluation, extra = {}) {
  return {
    requestNo: request.requestNo,
    issueKey: request.issueKey ?? null,
    status: request.status,
    version: request.version,
    total: call.dec(evaluation.totalMinor),
    currency: call.cfg.currency,
    policy: policyView(call, evaluation.snapshot),
    budgetImpact: budgetView(call, evaluation.status, evaluation.impact),
    ...extra,
  };
}

/** What to tell the agent to do next, given the policy result. */
function nextStepFor(evaluation, request) {
  const blockers = evaluation.blockers.map((b) => b.message);
  if (blockers.length) return `Before submitting: ${blockers.join(' ')}`;
  return `Review ${request.requestNo}; the requester can submit it from the Jira work item or the BuyDesk agent.`;
}

/** Same clientRequestId again: return the original draft (FR-27, AC-12). */
async function existingDraft(call, existing) {
  if (existing.requesterAccountId !== call.ctx.accountId) {
    throw fail('CONFLICT', 'clientRequestId: this id was already used for another request. Use a new id.');
  }
  const [lines, quotes, costCenter] = await Promise.all([
    call.repos.lines.listByRequest(existing.id),
    call.repos.quotes.listByRequest(existing.id),
    call.repos.costCenters.getById(existing.costCenterId),
  ]);
  const evaluation = await evaluateRequest(call, { request: existing, lines, quoteCount: quotes.length, costCenter });
  return draftResult(call, existing, evaluation, {
    duplicate: true,
    warnings: [{ rule: 'DUPLICATE_CLIENT_REQUEST_ID', message: `This clientRequestId already created ${existing.requestNo}; nothing new was created.` }],
    nextStep: nextStepFor(evaluation, existing),
  });
}

/**
 * draftRequest: create a DRAFT with one line, store the policy result, create
 * the Jira work item (label buydesk, summary "[BD-0001] title").
 */
export async function draftRequest(call, input) {
  const title = validateString('title', input.title, { max: LIMITS.title });
  const line = cleanLine(call, input);
  const needBy = validateDate('needBy', input.needBy);
  const justification = validateString('justification', input.justification, { max: LIMITS.description, required: false }) ?? '';
  const clientRequestId = validateString('clientRequestId', input.clientRequestId, { max: 128, required: false }) ?? null;

  if (clientRequestId) {
    const existing = await call.repos.requests.getByClientRequestId(clientRequestId);
    if (existing) return existingDraft(call, existing);
  }
  const costCenter = await resolveCostCenter(call, input.costCenter);

  // The request number is only taken after the clientRequestId check above,
  // so a plain retry does not burn a number.
  const request = {
    id: call.repos.newId(),
    requestNo: formatRequestNo(await call.repos.counters.next('request')),
    issueKey: null,
    title,
    description: line.description,
    justification,
    requesterAccountId: call.ctx.accountId,
    costCenterId: costCenter.id,
    needBy,
    status: 'DRAFT',
    source: call.ctx.source,
    clientLabel: call.ctx.clientLabel,
    clientRequestId,
    createdAt: call.now,
    version: 1,
  };
  const lines = [{ ...line, id: call.repos.newId(), requestId: request.id, lineNo: 1 }];
  const evaluation = await evaluateRequest(call, { request, lines, quoteCount: 0, costCenter });

  // Child rows FIRST, the request row LAST: the moment the request row exists
  // (and a parallel retry with the same clientRequestId can find it), its
  // line is already there, so nobody ever sees a request with no lines and a
  // total of 0. A crash in between only leaves an orphan line nobody reads.
  await call.repos.lines.insert(lines[0]);
  try {
    await call.repos.requests.insert({ ...request, totalMinor: evaluation.totalMinor, policySnapshot: evaluation.snapshot });
  } catch (err) {
    // A parallel retry with the same clientRequestId won the race: drop our line, return its draft.
    const winner = clientRequestId ? await call.repos.requests.getByClientRequestId(clientRequestId) : null;
    await call.repos.lines.deleteByRequestIds([request.id]);
    if (winner) return existingDraft(call, winner);
    throw err;
  }
  await call.audit({
    request,
    eventType: 'DRAFT_CREATED',
    writeCall: true,
    payload: { title, total: call.dec(evaluation.totalMinor), currency: call.cfg.currency, costCenter: costCenter.code, clientRequestId, policy: policyView(call, evaluation.snapshot) },
  });

  // Jira after SQL: if Jira is down the draft still exists and the repair job creates the item later.
  await syncJira(call, request.id, [{ kind: 'createIssue' }]);
  const saved = await call.repos.requests.getById(request.id);
  return draftResult(call, saved, evaluation, {
    duplicate: false,
    warnings: [],
    nextStep: nextStepFor(evaluation, saved),
    ...(saved.issueKey ? {} : { jiraPending: true }),
  });
}

/** The answer for a repeated add-request-line call: the request as it is now, nothing added. */
async function existingLine(call, request, line) {
  const fresh = await call.repos.requests.getById(request.id);
  return {
    requestNo: fresh.requestNo,
    issueKey: fresh.issueKey,
    status: fresh.status,
    version: fresh.version,
    total: call.dec(fresh.totalMinor),
    currency: call.cfg.currency,
    lineNo: line.lineNo,
    duplicate: true,
    warnings: [{ rule: 'DUPLICATE_CLIENT_REQUEST_ID', message: `This clientRequestId already added line ${line.lineNo}; nothing new was added.` }],
  };
}

/**
 * addRequestLine {requestNo, description, quantity, unitPrice, vendor?, category?, expectedVersion?, clientRequestId?}.
 * With a clientRequestId the call is idempotent (FR-27): a retry returns the
 * line the first call added instead of adding it twice.
 */
export async function addRequestLine(call, input) {
  const request = await loadVisibleRequest(call, input);
  const line = cleanLine(call, input);
  const clientRequestId = validateString('clientRequestId', input.clientRequestId, { max: 128, required: false }) ?? null;
  if (clientRequestId) {
    requireRequester(call, request, 'change');
    const existing = await call.repos.lines.getByClientRequestId(request.id, clientRequestId);
    if (existing) return existingLine(call, request, existing);
  }
  try {
    return await applyEdit(call, request, {
      expectedVersion: input.expectedVersion,
      lineInserts: [{ ...line, clientRequestId }],
      eventType: 'LINE_ADDED',
      auditPayload: { description: line.description, quantity: line.quantity, unitPrice: call.dec(line.unitPriceMinor), vendor: line.vendor, clientRequestId },
      reason: 'line added',
    });
  } catch (err) {
    // A parallel retry with the same clientRequestId got there first (CONFLICT
    // on the version, or the unique key on the line): answer like a replay.
    if (clientRequestId) {
      const winner = await call.repos.lines.getByClientRequestId(request.id, clientRequestId);
      if (winner) return existingLine(call, request, winner);
    }
    throw err;
  }
}

/** removeLine {requestNo, lineNo, expectedVersion?}. */
export async function removeLine(call, input) {
  const request = await loadVisibleRequest(call, input);
  if (!Number.isInteger(input.lineNo)) throw fail('VALIDATION', 'lineNo: must be a whole number.');
  return applyEdit(call, request, {
    expectedVersion: input.expectedVersion,
    lineDeletes: [input.lineNo],
    eventType: 'LINE_REMOVED',
    auditPayload: { lineNo: input.lineNo },
    reason: `line ${input.lineNo} removed`,
  });
}

/**
 * Turn one line edit {lineNo, quantity?, unitPrice?, vendor?, description?, category?, remove?}
 * into the plan pieces applyEdit understands.
 */
function lineEdit(call, edit, plan) {
  if (edit.remove === true) {
    plan.lineDeletes.push(edit.lineNo);
    return;
  }
  if (edit.lineNo === undefined || edit.lineNo === null) {
    plan.lineInserts.push(cleanLine(call, edit));
    return;
  }
  if (!Number.isInteger(edit.lineNo)) throw fail('VALIDATION', 'lines[].lineNo: must be a whole number.');
  const fields = {};
  if (edit.quantity !== undefined) fields.quantity = validateQuantity(edit.quantity);
  if (edit.unitPrice !== undefined) fields.unitPriceMinor = validateUnitPrice(edit.unitPrice, call.cfg.decimals);
  if (edit.vendor !== undefined) fields.vendor = validateString('vendor', edit.vendor, { max: 255, required: false }) ?? null;
  if (edit.description !== undefined) fields.description = validateString('description', edit.description, { max: LIMITS.description });
  if (edit.category !== undefined) fields.category = validateString('category', edit.category, { max: 64, required: false }) ?? null;
  plan.lineUpdates.push({ lineNo: edit.lineNo, fields });
}

/**
 * updateRequest {requestNo, expectedVersion, fields}. fields may hold
 * title, description, justification, needBy, costCenter, and either
 * `lines: [{lineNo, quantity, unitPrice, vendor, description, category, remove}]`
 * (a line without lineNo is added) or flat quantity/unitPrice/vendor for
 * `fields.lineNo` (default line 1), which suits flat agent inputs.
 */
export async function updateRequest(call, input) {
  const request = await loadVisibleRequest(call, input);
  if (!Number.isInteger(input.expectedVersion)) throw fail('VALIDATION', 'expectedVersion: send the version you read (a whole number).');
  const f = input.fields ?? {};
  if (typeof f !== 'object' || Array.isArray(f)) throw fail('VALIDATION', 'fields: must be an object.');
  const header = {};
  if (f.title !== undefined) header.title = validateString('title', f.title, { max: LIMITS.title });
  if (f.description !== undefined) header.description = validateString('description', f.description, { max: LIMITS.description });
  if (f.justification !== undefined) header.justification = validateString('justification', f.justification, { max: LIMITS.description, required: false }) ?? '';
  if (f.needBy !== undefined) header.needBy = validateDate('needBy', f.needBy);
  if (f.costCenter !== undefined) header.costCenterId = (await findCostCenter(call, f.costCenter)).id;

  const plan = { lineUpdates: [], lineInserts: [], lineDeletes: [] };
  if (Array.isArray(f.lines)) {
    if (f.lines.length > LIMITS.maxLines) throw fail('VALIDATION', `lines: at most ${LIMITS.maxLines} lines.`);
    for (const edit of f.lines) lineEdit(call, edit ?? {}, plan);
  } else if (['quantity', 'unitPrice', 'vendor', 'category'].some((k) => f[k] !== undefined)) {
    lineEdit(call, { lineNo: f.lineNo ?? 1, quantity: f.quantity, unitPrice: f.unitPrice, vendor: f.vendor, category: f.category }, plan);
  }
  const changed = [...Object.keys(header), ...(plan.lineUpdates.length || plan.lineInserts.length || plan.lineDeletes.length ? ['lines'] : [])];
  if (changed.length === 0) throw fail('VALIDATION', 'fields: nothing to change.');
  return applyEdit(call, request, {
    expectedVersion: input.expectedVersion,
    header,
    ...plan,
    eventType: 'REQUEST_UPDATED',
    // Only the CLEANED values go into the audit trail, never the raw caller
    // object (which could carry anything, of any size).
    auditPayload: { changed, fields: cleanedEditForAudit(call, header, plan, f.costCenter) },
    reason: `edited ${changed.join(', ')}`,
  });
}

/** Bounded audit view of an edit: validated header values and line changes only. */
function cleanedEditForAudit(call, header, plan, costCenterText) {
  const cut = (v) => (typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}...` : v);
  const out = {};
  for (const [k, v] of Object.entries(header)) {
    if (k === 'costCenterId') out.costCenter = cut(String(costCenterText).toUpperCase());
    else out[k] = cut(v);
  }
  const lineView = (fields) => {
    const view = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'unitPriceMinor') view.unitPrice = call.dec(v);
      else if (['quantity', 'vendor', 'description', 'category'].includes(k)) view[k] = cut(v);
    }
    return view;
  };
  if (plan.lineUpdates.length) out.lineUpdates = plan.lineUpdates.slice(0, 50).map((u) => ({ lineNo: u.lineNo, ...lineView(u.fields) }));
  if (plan.lineInserts.length) out.lineInserts = plan.lineInserts.slice(0, 50).map(lineView);
  if (plan.lineDeletes.length) out.lineDeletes = plan.lineDeletes.slice(0, 50);
  return out;
}

/**
 * cancelRequest {requestNo, reason?}.
 * DRAFT: the requester cancels. PENDING_APPROVAL / CHANGES_REQUESTED: the
 * requester withdraws. APPROVED / ORDERED: Finance (global, or this cost
 * center's finance account) or an admin, and `reason` is REQUIRED (spec 8.3);
 * the commitment is released because CANCELLED no longer counts.
 */
export async function cancelRequest(call, input) {
  const request = await loadVisibleRequest(call, input);
  const reason = validateString('reason', input.reason, { max: LIMITS.comment, required: false }) ?? '';
  let event;
  if (request.status === 'DRAFT') event = 'CANCEL_DRAFT';
  else if (canTransition(request.status, 'WITHDRAW')) event = 'WITHDRAW';
  else if (canTransition(request.status, 'CANCEL_AFTER_APPROVAL')) event = 'CANCEL_AFTER_APPROVAL';
  else throw fail('INVALID_TRANSITION', `${request.requestNo} is ${request.status} and cannot be cancelled.`, { request });

  if (event === 'CANCEL_AFTER_APPROVAL') {
    const roles = await call.roles();
    if (!isFinanceFor(roles, request) && !roles.isAdmin) throw fail('FORBIDDEN', 'Only Finance or a Jira admin can cancel an approved request.', { request });
    if (!reason) throw fail('VALIDATION', 'reason: is required to cancel an approved request.', { request });
  } else {
    requireRequester(call, request, 'cancel');
  }
  const status = transition(request.status, event);
  const saved = await call.repos.requests.update(request.id, request.version, { status }, call.now);
  if (!saved) throw fail('CONFLICT', `${request.requestNo} was changed by someone else. Re-read it and try again.`, { request });
  await skipPendingSteps(call, request);
  await call.audit({ request, eventType: 'REQUEST_CANCELLED', writeCall: true, payload: { from: request.status, event, reason } });
  await syncJira(call, request.id, [{ kind: 'label' }]);
  return { requestNo: request.requestNo, status, version: request.version + 1 };
}
