/**
 * Purchase order, goods receipt, three-way match and close (spec 8.3, 8.5,
 * FR-21 to FR-24). People only; never exposed over MCP.
 *
 * Segregation of duties (spec 11.2):
 *  - whoever approved the request cannot create its PO;
 *  - whoever created the PO cannot record its receipts, unless an admin
 *    switched that check off (roles.allowPoCreatorReceipt).
 */
import { lineTotal, threeWayMatch, transition, validateReceipt, validateString } from '../domain/index.js';
import { loadVisibleRequest, requirePerson } from './access.js';
import { fail } from './errors.js';
import { conflict } from './edit.js';
import { syncJira } from './jiraSync.js';
import { currentRound } from './steps.js';

/** Procurement or Finance only (spec 11.1). */
async function requireBuyer(call, request, action) {
  const roles = await call.roles();
  if (!roles.isProcurement && !roles.isFinance) {
    throw fail('FORBIDDEN', `Only Procurement or Finance can ${action}.`, { request });
  }
}

/** PO-0001 style number. */
export function formatPoNo(n) {
  return `PO-${String(n).padStart(4, '0')}`;
}

/** Match tolerance in basis points (2 percent -> 200). */
function toleranceBps(call) {
  return Math.round(Number(call.cfg.roles.matchTolerancePct ?? 2) * 100);
}

/** createPurchaseOrder {requestNo, terms?, confirm}: APPROVED -> ORDERED. */
export async function createPurchaseOrder(call, input) {
  requirePerson(call, 'create a purchase order');
  const request = await loadVisibleRequest(call, input);
  await requireBuyer(call, request, 'create a purchase order');
  if (request.status !== 'APPROVED') {
    throw fail('INVALID_TRANSITION', `A purchase order needs an APPROVED request; ${request.requestNo} is ${request.status}.`, { request });
  }
  const live = currentRound(await call.repos.approvalSteps.listByRequest(request.id));
  if (live.some((s) => s.status === 'approved' && (s.decidedBy ?? s.approverId) === call.ctx.accountId)) {
    throw fail('FORBIDDEN', `You approved ${request.requestNo}, so someone else must create its purchase order.`, { request });
  }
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
  const status = transition(request.status, 'CREATE_PO');
  if (!(await call.repos.requests.update(request.id, request.version, { status }, call.now))) throw conflict(request);
  const po = {
    id: call.repos.newId(), requestId: request.id, poNo: formatPoNo(await call.repos.counters.next('po')),
    vendor, totalMinor: poTotalMinor, terms, issuedAt: call.now, issuedBy: call.ctx.accountId,
  };
  await call.repos.purchaseOrders.insert(po);
  await call.audit({ request, eventType: 'PO_CREATED', writeCall: true, payload: { poNo: po.poNo, total: call.dec(poTotalMinor), vendor, terms } });
  await syncJira(call, request.id, [{ kind: 'label' }, { kind: 'comment', text: `Purchase order ${po.poNo} was created for ${call.fmt(poTotalMinor)}${vendor ? ` from ${vendor}` : ''}.` }]);
  return { requestNo: request.requestNo, poNo: po.poNo, status, total: call.dec(poTotalMinor), vendor, currency: call.cfg.currency, version: request.version + 1 };
}

/**
 * recordReceipt {requestNo, lineNo, quantity}. Partial receipts accumulate;
 * when everything has arrived the three-way match runs: pass -> CLOSED
 * (committed moves to spent), fail -> stays RECEIVED with a variance flag
 * until Finance accepts it.
 */
export async function recordReceipt(call, input) {
  requirePerson(call, 'record a receipt');
  const request = await loadVisibleRequest(call, input);
  await requireBuyer(call, request, 'record a receipt');
  if (!['ORDERED', 'PARTIALLY_RECEIVED'].includes(request.status)) {
    throw fail('INVALID_TRANSITION', `Receipts need an ordered request; ${request.requestNo} is ${request.status}.`, { request });
  }
  const po = await call.repos.purchaseOrders.getByRequest(request.id);
  if (po.issuedBy === call.ctx.accountId && call.cfg.roles.allowPoCreatorReceipt !== true) {
    throw fail('FORBIDDEN', `You created ${po.poNo}, so someone else must record what was received.`, { request });
  }
  if (!Number.isInteger(input.lineNo)) throw fail('VALIDATION', 'lineNo: must be a whole number.');
  const lines = await call.repos.lines.listByRequest(request.id);
  const line = lines.find((l) => l.lineNo === input.lineNo);
  if (!line) throw fail('VALIDATION', `lineNo: ${request.requestNo} has no line ${input.lineNo}.`, { request });
  const receipts = await call.repos.receipts.listByPo(po.id);
  const receivedQty = (lineId) => receipts.filter((r) => r.lineId === lineId).reduce((s, r) => s + r.quantity, 0);
  const check = validateReceipt({ orderedQty: line.quantity, alreadyReceivedQty: receivedQty(line.id), newQty: input.quantity });
  if (!check.ok) throw fail(check.code, check.message, { request });

  // Work out the new totals in memory.
  const matchLines = lines.map((l) => ({
    lineId: l.id, orderedQty: l.quantity, unitPriceMinor: l.unitPriceMinor,
    receivedQty: receivedQty(l.id) + (l.id === line.id ? input.quantity : 0),
  }));
  const receivedMinor = matchLines.reduce((s, l) => s + l.receivedQty * l.unitPriceMinor, 0);
  const allReceived = matchLines.every((l) => l.receivedQty === l.orderedQty);
  let status = transition(request.status, allReceived ? 'RECEIVE_ALL' : 'RECEIVE_PARTIAL');
  let match = null;
  if (allReceived) {
    match = threeWayMatch({ approvedTotalMinor: request.approvedTotalMinor ?? request.totalMinor, poTotalMinor: po.totalMinor, lines: matchLines, toleranceBps: toleranceBps(call) });
    if (match.passed) status = transition(status, 'CLOSE');
  }
  const matchResult = match ? { passed: match.passed, checks: match.checks.map((c) => ({ name: c.name, passed: c.passed })), at: call.now.toISOString() } : undefined;
  if (!(await call.repos.requests.update(request.id, request.version, { status, receivedMinor, matchResult }, call.now))) throw conflict(request);
  await call.repos.receipts.insert({ id: call.repos.newId(), poId: po.id, lineId: line.id, quantity: input.quantity, receivedAt: call.now, receivedBy: call.ctx.accountId });

  await call.audit({ request, eventType: 'RECEIPT_RECORDED', writeCall: true, payload: { poNo: po.poNo, lineNo: line.lineNo, quantity: input.quantity, received: call.dec(receivedMinor), status } });
  const jira = [{ kind: 'label' }];
  if (match?.passed) {
    await call.audit({ request, eventType: 'REQUEST_CLOSED', payload: { receivedValue: call.dec(receivedMinor), match: matchResult } });
  } else if (match) {
    await call.audit({ request, eventType: 'MATCH_VARIANCE', payload: { match: matchResult } });
    jira.push({ kind: 'comment', text: `${request.requestNo}: the three-way match found a variance. Finance must review and accept it.` });
  }
  await syncJira(call, request.id, jira);
  return {
    requestNo: request.requestNo,
    status,
    version: request.version + 1,
    currency: call.cfg.currency,
    line: { lineNo: line.lineNo, ordered: line.quantity, received: receivedQty(line.id) + input.quantity },
    receivedTotal: call.dec(receivedMinor),
    orderedTotal: call.dec(po.totalMinor),
    match: matchResult ?? null,
  };
}

/** acceptVariance {requestNo, comment}: Finance or admin closes a RECEIVED request with a variance (FR-24). */
export async function acceptVariance(call, input) {
  requirePerson(call, 'accept a variance');
  const request = await loadVisibleRequest(call, input);
  const roles = await call.roles();
  if (!roles.isFinance && !roles.isAdmin) throw fail('FORBIDDEN', 'Only Finance or a Jira admin can accept a variance.', { request });
  if (request.status !== 'RECEIVED') {
    throw fail('INVALID_TRANSITION', `Only a RECEIVED request with a match variance can be accepted; ${request.requestNo} is ${request.status}.`, { request });
  }
  const comment = validateString('comment', input.comment, { max: 1000 });
  const status = transition(request.status, 'CLOSE');
  const matchResult = { ...(request.matchResult ?? {}), accepted: { by: call.ctx.accountId, at: call.now.toISOString(), comment } };
  if (!(await call.repos.requests.update(request.id, request.version, { status, matchResult }, call.now))) throw conflict(request);
  await call.audit({ request, eventType: 'VARIANCE_ACCEPTED', writeCall: true, payload: { comment, received: call.dec(request.receivedMinor) } });
  await syncJira(call, request.id, [{ kind: 'label' }]);
  return { requestNo: request.requestNo, status, version: request.version + 1 };
}
