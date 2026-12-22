/**
 * Drafting use cases: draftRequest, addRequestLine, updateRequest,
 * removeLine, cancelRequest.
 */
import {
  LIMITS, canTransition, transition, validateDate, validateQuantity, validateString, validateUnitPrice,
} from '../domain/index';
import type { RequestEvent, RequestStatus } from '../domain/index';
import type { AuditPayload, NewPurchaseRequest, PurchaseRequest, RequestLine, RequestLineChanges } from '../db/types';
import { loadVisibleRequest, requireRequester } from './access';
import type { RequestInput } from './access';
import { isFinanceFor } from './call';
import type { Call } from './call';
import { budgetView } from './budget';
import type { BudgetView } from './budget';
import { findCostCenter, resolveCostCenter } from './costCenters';
import { fail } from './errors';
import { applyEdit } from './edit';
import type { EditResult, HeaderChanges, LineInsert, LineUpdate } from './edit';
import { syncJira } from './jiraSync';
import { evaluateRequest, policyView } from './policyEval';
import type { Evaluation, PolicyView } from './policyEval';
import { skipPendingSteps } from './steps';

/** One line as the caller sends it (decimal unit price). */
export interface LineInput {
  description?: unknown;
  quantity?: unknown;
  unitPrice?: unknown;
  vendor?: unknown;
  category?: unknown;
}

export interface DraftRequestInput extends LineInput {
  title?: unknown;
  needBy?: unknown;
  justification?: unknown;
  costCenter?: unknown;
  clientRequestId?: unknown;
}

export interface AddRequestLineInput extends RequestInput, LineInput {
  expectedVersion?: unknown;
  clientRequestId?: unknown;
}

export interface RemoveLineInput extends RequestInput {
  lineNo?: unknown;
  expectedVersion?: unknown;
}

export interface UpdateRequestInput extends RequestInput {
  expectedVersion?: unknown;
  /** See UpdateFields for what may be inside. */
  fields?: unknown;
}

export interface CancelRequestInput extends RequestInput {
  reason?: unknown;
}

/** What updateRequest looks for inside `fields`. */
interface UpdateFields extends LineInput {
  title?: unknown;
  justification?: unknown;
  needBy?: unknown;
  costCenter?: unknown;
  lines?: unknown;
  lineNo?: unknown;
}

/** One line edit inside updateRequest. */
interface LineEditInput extends LineInput {
  lineNo?: unknown;
  remove?: unknown;
}

/** The line changes updateRequest collects for applyEdit. */
interface LinePlan {
  lineUpdates: LineUpdate[];
  lineInserts: LineInsert[];
  lineDeletes: number[];
}

/** A validated line, in minor units. */
export type CleanLine = Pick<RequestLine, 'description' | 'quantity' | 'unitPriceMinor' | 'vendor' | 'category'>;

/** A notice that a call was a replay and changed nothing. */
export interface ReplayWarning {
  rule: string;
  message: string;
}

interface DraftExtras {
  duplicate: boolean;
  warnings: ReplayWarning[];
  nextStep: string;
  /** The Jira work item could not be created yet; the repair job will do it. */
  jiraPending?: true;
}

/** draftRequest */
export interface DraftView extends DraftExtras {
  requestNo: string;
  issueKey: string | null;
  status: RequestStatus;
  version: number;
  total: number;
  currency: string;
  policy: PolicyView;
  budgetImpact: BudgetView;
}

/** addRequestLine when the same clientRequestId was sent before. */
export interface ExistingLineView {
  requestNo: string;
  issueKey: string | null;
  status: RequestStatus;
  version: number;
  total: number;
  currency: string;
  lineNo: number;
  duplicate: true;
  warnings: ReplayWarning[];
}

/** cancelRequest */
export interface CancelRequestView {
  requestNo: string;
  status: RequestStatus;
  version: number;
}

/** BD-0001 style number from a counter value. */
export function formatRequestNo(n: number): string {
  return `BD-${String(n).padStart(4, '0')}`;
}

/** Validate and convert one line's inputs (decimal unit price -> minor units). */
export function cleanLine(call: Call, input: LineInput): CleanLine {
  return {
    description: validateString('description', input.description, { max: LIMITS.description }),
    quantity: validateQuantity(input.quantity),
    unitPriceMinor: validateUnitPrice(input.unitPrice, call.cfg.decimals),
    vendor: validateString('vendor', input.vendor, { max: 255, required: false }) ?? null,
    category: validateString('category', input.category, { max: 64, required: false }) ?? null,
  };
}

/** The short answer every draft-changing call returns. */
function draftResult(call: Call, request: PurchaseRequest, evaluation: Evaluation, extra: DraftExtras): DraftView {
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
function nextStepFor(evaluation: Evaluation, request: PurchaseRequest): string {
  const blockers = evaluation.blockers.map((b) => b.message);
  if (blockers.length) return `Before submitting: ${blockers.join(' ')}`;
  return `Review ${request.requestNo}; the requester can submit it from the Jira work item or the BuyDesk agent.`;
}

/** Same clientRequestId again: return the original draft (FR-27, AC-12). */
async function existingDraft(call: Call, existing: PurchaseRequest): Promise<DraftView> {
  if (existing.requesterAccountId !== call.ctx.accountId) {
    throw fail('CONFLICT', 'clientRequestId: this id was already used for another request. Use a new id.');
  }
  const [lines, quotes, costCenter] = await Promise.all([
    call.repos.lines.listByRequest(existing.id),
    call.repos.quotes.listByRequest(existing.id),
    call.repos.costCenters.getById(existing.costCenterId),
  ]);
  // Cost centers in use are only deactivated, never deleted, so the row always exists.
  const evaluation = await evaluateRequest(call, { request: existing, lines, quoteCount: quotes.length, costCenter: costCenter! });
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
export async function draftRequest(call: Call, input: DraftRequestInput): Promise<DraftView> {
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
  const request: Omit<NewPurchaseRequest, 'totalMinor' | 'submittedAt'> & { needBy: string; version: number } = {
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
  const lines = [{ ...line, id: call.repos.newId(), requestId: request.id, lineNo: 1 }] as const;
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
  const saved = (await call.repos.requests.getById(request.id))!; // inserted a few lines above
  return draftResult(call, saved, evaluation, {
    duplicate: false,
    warnings: [],
    nextStep: nextStepFor(evaluation, saved),
    ...(saved.issueKey ? {} : { jiraPending: true }),
  });
}

/** The answer for a repeated add-request-line call: the request as it is now, nothing added. */
async function existingLine(call: Call, request: PurchaseRequest, line: RequestLine): Promise<ExistingLineView> {
  const fresh = (await call.repos.requests.getById(request.id))!; // the caller just loaded this request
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
export async function addRequestLine(call: Call, input: AddRequestLineInput): Promise<EditResult | ExistingLineView> {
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
export async function removeLine(call: Call, input: RemoveLineInput): Promise<EditResult> {
  const request = await loadVisibleRequest(call, input);
  if (typeof input.lineNo !== 'number' || !Number.isInteger(input.lineNo)) throw fail('VALIDATION', 'lineNo: must be a whole number.');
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
function lineEdit(call: Call, edit: LineEditInput, plan: LinePlan): void {
  if (edit.remove === true) {
    // Not checked here: applyEdit refuses any value that is not the number of an existing line.
    plan.lineDeletes.push(edit.lineNo as number);
    return;
  }
  if (edit.lineNo === undefined || edit.lineNo === null) {
    plan.lineInserts.push(cleanLine(call, edit));
    return;
  }
  if (typeof edit.lineNo !== 'number' || !Number.isInteger(edit.lineNo)) throw fail('VALIDATION', 'lines[].lineNo: must be a whole number.');
  const fields: RequestLineChanges = {};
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
export async function updateRequest(call: Call, input: UpdateRequestInput): Promise<EditResult> {
  const request = await loadVisibleRequest(call, input);
  if (!Number.isInteger(input.expectedVersion)) throw fail('VALIDATION', 'expectedVersion: send the version you read (a whole number).');
  const f = (input.fields ?? {}) as UpdateFields; // checked to be an object on the next line
  if (typeof f !== 'object' || Array.isArray(f)) throw fail('VALIDATION', 'fields: must be an object.');
  const header: HeaderChanges = {};
  if (f.title !== undefined) header.title = validateString('title', f.title, { max: LIMITS.title });
  if (f.description !== undefined) header.description = validateString('description', f.description, { max: LIMITS.description });
  if (f.justification !== undefined) header.justification = validateString('justification', f.justification, { max: LIMITS.description, required: false }) ?? '';
  if (f.needBy !== undefined) header.needBy = validateDate('needBy', f.needBy);
  if (f.costCenter !== undefined) header.costCenterId = (await findCostCenter(call, f.costCenter)).id;

  const plan: LinePlan = { lineUpdates: [], lineInserts: [], lineDeletes: [] };
  if (Array.isArray(f.lines)) {
    if (f.lines.length > LIMITS.maxLines) throw fail('VALIDATION', `lines: at most ${LIMITS.maxLines} lines.`);
    for (const edit of f.lines as (LineEditInput | null | undefined)[]) lineEdit(call, edit ?? {}, plan);
  } else if ((['quantity', 'unitPrice', 'vendor', 'category'] as const).some((k) => f[k] !== undefined)) {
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
function cleanedEditForAudit(call: Call, header: HeaderChanges, plan: LinePlan, costCenterText: unknown): AuditPayload {
  const cut = (v: unknown) => (typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}...` : v);
  const out: AuditPayload = {};
  for (const [k, v] of Object.entries(header)) {
    if (k === 'costCenterId') out.costCenter = cut(String(costCenterText).toUpperCase());
    else out[k] = cut(v);
  }
  const lineView = (fields: RequestLineChanges) => {
    const view: AuditPayload = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'unitPriceMinor') view.unitPrice = call.dec(v as number); // Object.entries loses which key has which type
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
export async function cancelRequest(call: Call, input: CancelRequestInput): Promise<CancelRequestView> {
  const request = await loadVisibleRequest(call, input);
  const reason = validateString('reason', input.reason, { max: LIMITS.comment, required: false }) ?? '';
  let event: RequestEvent;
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
