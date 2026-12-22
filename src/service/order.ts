/**
 * Purchase order, goods receipt, three-way match and close (spec 8.3, 8.5,
 * FR-21 to FR-24). People only; never exposed over MCP.
 *
 * Segregation of duties (spec 11.1 matrix and 11.2):
 *  - the requester never creates the PO, records receipts or accepts a
 *    variance on their own request;
 *  - whoever approved the request (in ANY approval round) cannot create its PO;
 *  - whoever created the PO cannot record its receipts, unless an admin
 *    switched that check off (roles.allowPoCreatorReceipt).
 *
 * Crash safety: child rows (PO, receipt) are written first with keys that
 * make a retry reuse them, and the request's status change is the LAST write
 * (the commit point). Receipts are the source of truth for what arrived; the
 * request's received value is always re-derived from them.
 */
import { lineTotal, threeWayMatch, transition, validateReceipt, validateString } from '../domain/index';
import type { MatchResult, RequestStatus } from '../domain/index';
import type { ApprovalStepRecord, NewReceipt, PurchaseOrder, PurchaseRequest, Receipt, RequestLine, StoredMatchResult } from '../db/types';
import { loadVisibleRequest, requirePerson } from './access';
import type { RequestInput } from './access';
import { isFinanceFor } from './call';
import type { Call } from './call';
import { isDemoMode } from './config';
import { fail } from './errors';
import type { ErrorCode, RequestRef } from './errors';
import { conflict } from './edit';
import { syncJira } from './jiraSync';
import type { JiraSyncItem } from './jiraSync';
import { isDuplicateKeyError } from '../db/port';

// Inputs come from an agent or a browser: every field is `unknown` until validated.
export interface CreatePurchaseOrderInput extends RequestInput {
  terms?: unknown;
  confirm?: unknown;
}
export interface RecordReceiptInput extends RequestInput {
  lineNo?: unknown;
  quantity?: unknown;
}
export interface AcceptVarianceInput extends RequestInput {
  comment?: unknown;
}

export interface PurchaseOrderResult {
  requestNo: string;
  poNo: string;
  status: RequestStatus;
  total: number;
  vendor: string | null;
  currency: string;
  version: number;
}

export interface ReceiptResult {
  requestNo: string;
  status: RequestStatus;
  version: number;
  currency: string;
  line: { lineNo: number; ordered: number; received: number };
  receivedTotal: number;
  orderedTotal: number;
  match: StoredMatchResult | null;
}

export interface VarianceResult {
  requestNo: string;
  status: RequestStatus;
  version: number;
}

/** What the receipts table says about a request (see receiptState). */
export interface ReceiptState {
  lines: RequestLine[];
  receipts: Receipt[];
  /** Quantity received so far for one line id. */
  receivedQty: (lineId: string) => number;
  receivedMinor: number;
  status: RequestStatus;
  match: MatchResult | null;
  /** undefined when the match did not run ("leave unchanged" for the repository). */
  matchResult: StoredMatchResult | undefined;
}

/** What settleReceipts changed. */
export interface SettledReceipts {
  /** The request as it was read, before the update. */
  request: PurchaseRequest;
  state: ReceiptState;
  from: RequestStatus;
  po: PurchaseOrder;
}

/** Procurement, global Finance, or this cost center's finance account (spec 11.1). */
async function requireBuyer(call: Call, request: PurchaseRequest, action: string): Promise<void> {
  const roles = await call.roles();
  if (!roles.isProcurement && !isFinanceFor(roles, request)) {
    throw fail('FORBIDDEN', `Only Procurement or Finance can ${action}.`, { request });
  }
}

/** The PO of a request, or a clear error instead of a TypeError when it is missing. */
async function requirePo(call: Call, request: RequestRef): Promise<PurchaseOrder> {
  const po = await call.repos.purchaseOrders.getByRequest(request.id);
  if (!po) throw fail('CONFLICT', `${request.requestNo} has no purchase order record. Ask Procurement to check it.`, { request });
  return po;
}

/**
 * Segregation-of-duties check with the demo-mode escape hatch.
 * Strict (default): a breach throws FORBIDDEN with `message`.
 * Demo mode (admin setting, one person plays every role): the breach is
 * allowed and recorded in `breaches`, so the caller audits demo_mode: true.
 * @param call
 * @param breached is the same person acting twice?
 * @param message refusal shown in strict mode
 * @param request
 * @param breaches collects the names of the rules demo mode relaxed
 * @param rule short name for the audit payload
 */
function segregation(call: Call, breached: boolean, message: string, request: RequestRef, breaches: string[], rule: string): void {
  if (!breached) return;
  if (!isDemoMode(call)) throw fail('FORBIDDEN', message, { request });
  breaches.push(rule);
}

/** Audit payload fields for decisions that relied on demo mode. */
function demoMarker(breaches: string[]): { demo_mode?: true; relaxedChecks?: string[] } {
  return breaches.length ? { demo_mode: true, relaxedChecks: breaches } : {};
}

/** True when the account decided an approval step of this request in any round (approve or otherwise). */
function decidedAnyStep(steps: readonly ApprovalStepRecord[], accountId: string): boolean {
  return steps.some((s) => (s.decidedBy ?? (s.status === 'approved' ? s.approverId : null)) === accountId);
}

/** PO-0001 style number. */
export function formatPoNo(n: number): string {
  return `PO-${String(n).padStart(4, '0')}`;
}

/** Match tolerance in basis points (2 percent -> 200). */
function toleranceBps(call: Call): number {
  return Math.round(Number(call.cfg.roles.matchTolerancePct ?? 2) * 100);
}

/** createPurchaseOrder {requestNo, terms?, confirm}: APPROVED -> ORDERED. */
export async function createPurchaseOrder(call: Call, input: CreatePurchaseOrderInput): Promise<PurchaseOrderResult> {
  requirePerson(call, 'create a purchase order');
  const request = await loadVisibleRequest(call, input);
  await requireBuyer(call, request, 'create a purchase order');
  const breaches: string[] = [];
  segregation(call, request.requesterAccountId === call.ctx.accountId, `You requested ${request.requestNo}, so someone else must create its purchase order.`, request, breaches, 'requester_creates_po');
  if (request.status !== 'APPROVED') {
    throw fail('INVALID_TRANSITION', `A purchase order needs an APPROVED request; ${request.requestNo} is ${request.status}.`, { request });
  }
  // Every round counts: an approval that was later superseded is still an approval by this person.
  const allSteps = await call.repos.approvalSteps.listByRequest(request.id);
  segregation(call, decidedAnyStep(allSteps, call.ctx.accountId), `You approved ${request.requestNo}, so someone else must create its purchase order.`, request, breaches, 'approver_creates_po');
  const terms = validateString('terms', input.terms, { max: 1000, required: false }) ?? '';
  const lines = await call.repos.lines.listByRequest(request.id);
  const quote = request.selectedQuoteId ? await call.repos.quotes.getById(request.selectedQuoteId) : null;
  const vendor = quote?.vendor ?? lines.find((l) => l.vendor)?.vendor ?? null;
  const poTotalMinor = lineTotal(lines);
  const approvedTotalMinor = request.approvedTotalMinor ?? request.totalMinor;
  // Guard of spec 8.3: PO total within tolerance of the approved total.
  if (poTotalMinor > approvedTotalMinor + Math.floor((approvedTotalMinor * toleranceBps(call)) / 10_000)) {
    throw fail('VALIDATION', `The order total ${call.fmt(poTotalMinor)} is above the approved ${call.fmt(approvedTotalMinor)} plus tolerance.`, { request });
  }
  if (input.confirm !== true) {
    throw fail('CONFIRMATION_REQUIRED', `Create a purchase order for ${request.requestNo} "${request.title}": ${call.fmt(poTotalMinor)}${vendor ? ` from ${vendor}` : ''}? Ask the person to confirm, then call again with confirm=true.`, {
      details: { requestNo: request.requestNo, total: call.dec(poTotalMinor), vendor },
    });
  }
  // 1. The PO row first. purchase_orders.request_id is UNIQUE, so a retry after
  //    a crash (or a parallel click) finds and reuses the existing PO instead
  //    of creating a second one.
  let po: Omit<PurchaseOrder, 'issuedAt'> | null = await call.repos.purchaseOrders.getByRequest(request.id);
  if (!po) {
    const fresh = {
      id: call.repos.newId(), requestId: request.id, poNo: formatPoNo(await call.repos.counters.next('po')),
      vendor, totalMinor: poTotalMinor, terms, issuedAt: call.now, issuedBy: call.ctx.accountId,
    };
    try {
      await call.repos.purchaseOrders.insert(fresh);
      po = fresh;
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      po = await requirePo(call, request); // a parallel call won; its number is used
    }
  }
  // 2. Commit point: the status change.
  const status = transition(request.status, 'CREATE_PO');
  if (!(await call.repos.requests.update(request.id, request.version, { status }, call.now))) throw conflict(request);
  await call.audit({ request, eventType: 'PO_CREATED', writeCall: true, payload: { poNo: po.poNo, total: call.dec(po.totalMinor), vendor: po.vendor, terms: po.terms, ...demoMarker(breaches) } });
  await syncJira(call, request.id, [{ kind: 'label' }, { kind: 'comment', text: `Purchase order ${po.poNo} was created for ${call.fmt(po.totalMinor)}${po.vendor ? ` from ${po.vendor}` : ''}.` }]);
  return { requestNo: request.requestNo, poNo: po.poNo, status, total: call.dec(po.totalMinor), vendor: po.vendor, currency: call.cfg.currency, version: request.version + 1 };
}

/**
 * Work out a request's receipt state from the receipts table (the source of
 * truth): received value, whether everything arrived, the next status and
 * the three-way match. Pure apart from the reads.
 */
async function receiptState(call: Call, request: PurchaseRequest, po: Pick<PurchaseOrder, 'id' | 'totalMinor'>): Promise<ReceiptState> {
  const [lines, receipts] = await Promise.all([call.repos.lines.listByRequest(request.id), call.repos.receipts.listByPo(po.id)]);
  const receivedQty = (lineId: string) => receipts.filter((r) => r.lineId === lineId).reduce((s, r) => s + r.quantity, 0);
  const matchLines = lines.map((l) => ({ lineId: l.id, orderedQty: l.quantity, unitPriceMinor: l.unitPriceMinor, receivedQty: receivedQty(l.id) }));
  const receivedMinor = matchLines.reduce((s, l) => s + l.receivedQty * l.unitPriceMinor, 0);
  const anyReceived = matchLines.some((l) => l.receivedQty > 0);
  const allReceived = matchLines.length > 0 && matchLines.every((l) => l.receivedQty >= l.orderedQty);
  let status = request.status;
  let match: MatchResult | null = null;
  if (anyReceived && ['ORDERED', 'PARTIALLY_RECEIVED'].includes(request.status)) {
    status = transition(request.status, allReceived ? 'RECEIVE_ALL' : 'RECEIVE_PARTIAL');
    if (allReceived) {
      match = threeWayMatch({ approvedTotalMinor: request.approvedTotalMinor ?? request.totalMinor, poTotalMinor: po.totalMinor, lines: matchLines, toleranceBps: toleranceBps(call) });
      if (match.passed) status = transition(status, 'CLOSE');
    }
  }
  const matchResult = match ? { passed: match.passed, checks: match.checks.map((c) => ({ name: c.name, passed: c.passed })), at: call.now.toISOString() } : undefined;
  return { lines, receipts, receivedQty, receivedMinor, status, match, matchResult };
}

/**
 * Bring the request row in line with its receipts (status, received value,
 * match result). Retries the optimistic update with a fresh read, because the
 * receipts, not the row, decide the answer. Used by recordReceipt and by the
 * repair job (a crash after a receipt insert leaves the row behind).
 * @returns null when nothing changed
 */
export async function settleReceipts(call: Call, requestId: string): Promise<SettledReceipts | null> {
  for (let i = 0; i < 5; i += 1) {
    const request = await call.repos.requests.getById(requestId);
    if (!request || !['ORDERED', 'PARTIALLY_RECEIVED'].includes(request.status)) return null;
    const po = await call.repos.purchaseOrders.getByRequest(request.id);
    if (!po) return null;
    const state = await receiptState(call, request, po);
    if (state.status === request.status && state.receivedMinor === request.receivedMinor) return null;
    const saved = await call.repos.requests.update(request.id, request.version, {
      status: state.status, receivedMinor: state.receivedMinor, matchResult: state.matchResult,
    }, call.now);
    if (saved) return { request, state, from: request.status, po };
  }
  return null;
}

/**
 * recordReceipt {requestNo, lineNo, quantity}. Partial receipts accumulate;
 * when everything has arrived the three-way match runs: pass -> CLOSED
 * (committed moves to spent), fail -> stays RECEIVED with a variance flag
 * until Finance accepts it.
 */
export async function recordReceipt(call: Call, input: RecordReceiptInput): Promise<ReceiptResult> {
  requirePerson(call, 'record a receipt');
  const request = await loadVisibleRequest(call, input);
  await requireBuyer(call, request, 'record a receipt');
  const breaches: string[] = [];
  segregation(call, request.requesterAccountId === call.ctx.accountId, `You requested ${request.requestNo}, so someone else must record what was received.`, request, breaches, 'requester_receives');
  if (!['ORDERED', 'PARTIALLY_RECEIVED'].includes(request.status)) {
    throw fail('INVALID_TRANSITION', `Receipts need an ordered request; ${request.requestNo} is ${request.status}.`, { request });
  }
  const po = await requirePo(call, request);
  segregation(call, po.issuedBy === call.ctx.accountId && call.cfg.roles.allowPoCreatorReceipt !== true, `You created ${po.poNo}, so someone else must record what was received.`, request, breaches, 'po_creator_receives');
  if (!Number.isInteger(input.lineNo)) throw fail('VALIDATION', 'lineNo: must be a whole number.');
  const before = await receiptState(call, request, po);
  const line = before.lines.find((l) => l.lineNo === input.lineNo);
  if (!line) throw fail('VALIDATION', `lineNo: ${request.requestNo} has no line ${input.lineNo}.`, { request });
  // Not checked yet: validateReceipt refuses anything that is not a whole number of 1 or more.
  const quantity = input.quantity as number;
  const check = validateReceipt({ orderedQty: line.quantity, alreadyReceivedQty: before.receivedQty(line.id), newQty: quantity });
  // validateReceipt types its code as text, but only ever answers with VALIDATION.
  if (!check.ok) throw fail(check.code as ErrorCode, check.message, { request });

  // 1. The receipt row first: it is the fact that something arrived.
  const receipt: NewReceipt = { id: call.repos.newId(), poId: po.id, lineId: line.id, quantity, receivedAt: call.now, receivedBy: call.ctx.accountId };
  await call.repos.receipts.insert(receipt);
  // A parallel receipt for the same line may have slipped in between our check and insert:
  // re-check from the table and take ours back if together they over-receive.
  const after = await call.repos.receipts.listByPo(po.id);
  const lineTotalQty = after.filter((r) => r.lineId === line.id).reduce((s, r) => s + r.quantity, 0);
  if (lineTotalQty > line.quantity) {
    await call.repos.receipts.delete(receipt.id);
    throw fail('VALIDATION', `quantity: line ${line.lineNo} would receive ${lineTotalQty} of ${line.quantity} ordered. Someone recorded a receipt at the same time; re-read and try again.`, { request });
  }
  // 2. Commit point: re-derive the request's state from the receipts table.
  const settled = await settleReceipts(call, request.id);
  // Requests are never deleted while in use (only demo data is), so the row is still there.
  const fresh = (await call.repos.requests.getById(request.id))!;
  const state = settled?.state ?? await receiptState(call, fresh, po);
  const status = fresh.status;

  await call.audit({ request, eventType: 'RECEIPT_RECORDED', writeCall: true, payload: { poNo: po.poNo, lineNo: line.lineNo, quantity, received: call.dec(state.receivedMinor), status, ...demoMarker(breaches) } });
  const jira: JiraSyncItem[] = [{ kind: 'label' }];
  const matchResult = settled?.state.matchResult ?? null;
  if (settled && matchResult?.passed) {
    await call.audit({ request, eventType: 'REQUEST_CLOSED', payload: { receivedValue: call.dec(state.receivedMinor), match: matchResult } });
  } else if (settled && matchResult) {
    await call.audit({ request, eventType: 'MATCH_VARIANCE', payload: { match: matchResult } });
    jira.push({ kind: 'comment', text: `${request.requestNo}: the three-way match found a variance. Finance must review and accept it.` });
  }
  await syncJira(call, request.id, jira);
  return {
    requestNo: request.requestNo,
    status,
    version: fresh.version,
    currency: call.cfg.currency,
    line: { lineNo: line.lineNo, ordered: line.quantity, received: state.receivedQty(line.id) },
    receivedTotal: call.dec(state.receivedMinor),
    orderedTotal: call.dec(po.totalMinor),
    match: matchResult ?? fresh.matchResult ?? null,
  };
}

/** acceptVariance {requestNo, comment}: Finance or admin closes a RECEIVED request with a variance (FR-24). */
export async function acceptVariance(call: Call, input: AcceptVarianceInput): Promise<VarianceResult> {
  requirePerson(call, 'accept a variance');
  const request = await loadVisibleRequest(call, input);
  const roles = await call.roles();
  if (!isFinanceFor(roles, request) && !roles.isAdmin) throw fail('FORBIDDEN', 'Only Finance or a Jira admin can accept a variance.', { request });
  const breaches: string[] = [];
  segregation(call, request.requesterAccountId === call.ctx.accountId, `You requested ${request.requestNo}, so someone else must accept the variance.`, request, breaches, 'requester_accepts_variance');
  if (request.status !== 'RECEIVED') {
    throw fail('INVALID_TRANSITION', `Only a RECEIVED request with a match variance can be accepted; ${request.requestNo} is ${request.status}.`, { request });
  }
  const comment = validateString('comment', input.comment, { max: 1000 });
  const status = transition(request.status, 'CLOSE');
  const matchResult = { ...(request.matchResult ?? {}), accepted: { by: call.ctx.accountId, at: call.now.toISOString(), comment } };
  if (!(await call.repos.requests.update(request.id, request.version, { status, matchResult }, call.now))) throw conflict(request);
  await call.audit({ request, eventType: 'VARIANCE_ACCEPTED', writeCall: true, payload: { comment, received: call.dec(request.receivedMinor), ...demoMarker(breaches) } });
  await syncJira(call, request.id, [{ kind: 'label' }]);
  return { requestNo: request.requestNo, status, version: request.version + 1 };
}
