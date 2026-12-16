/**
 * Read models: turn stored rows into the compact, decimal JSON the panel,
 * the Rovo agent and MCP tools show (shapes agreed in docs/UI_NEEDS.md).
 */
import { allowedEvents, lineTotal, openStep } from '../domain/index.js';
import { budgetView, impactOf } from './budget.js';
import { evaluateRequest, policyView } from './policyEval.js';
import { currentRound, roleLabel } from './steps.js';

/** Statuses in which the requester may still edit lines and quotes. */
export const EDITABLE = ['DRAFT', 'CHANGES_REQUESTED'];

/** Approval step status as the panel shows it. */
function stepStatusForUi(status) {
  return { approved: 'done', waiting: 'pending' }[status] ?? status;
}

/** One-line summary of an audit event for the activity list. */
export function summarizeEvent(e) {
  const p = e.payload ?? {};
  switch (e.eventType) {
    case 'DRAFT_CREATED': return `Draft created (${p.total ?? ''} ${p.currency ?? ''})`.trim();
    case 'SUBMITTED': return 'Submitted for approval';
    case 'DECISION': return `${p.decision === 'approve' ? 'Approved' : p.decision === 'reject' ? 'Rejected' : 'Changes requested'} (${roleLabel(p.role)})${p.comment ? `: ${p.comment}` : ''}`;
    case 'APPROVALS_RESET': return `Approvals reset: ${p.reason ?? 'material edit'}`;
    case 'QUOTE_ADDED': return `Quote added from ${p.vendor}`;
    case 'QUOTE_SELECTED': return `Quote selected: ${p.vendor}`;
    case 'PO_CREATED': return `Purchase order ${p.poNo} created`;
    case 'RECEIPT_RECORDED': return `Received ${p.quantity} on line ${p.lineNo}`;
    case 'REQUEST_CLOSED': return 'Closed after three-way match';
    case 'MATCH_VARIANCE': return 'Three-way match found a variance';
    case 'VARIANCE_ACCEPTED': return `Variance accepted: ${p.comment ?? ''}`;
    case 'REFUSED': return `Refused ${p.method}: ${p.code}`;
    default: return e.eventType.toLowerCase().replaceAll('_', ' ');
  }
}

/** Compact activity row (newest first lists are built by the caller). */
export function activityView(e) {
  return { at: e.at, source: e.source, actor: e.actorAccountId, clientLabel: e.clientLabel, eventType: e.eventType, summary: summarizeEvent(e) };
}

/**
 * Everything the issue panel and get-request-status need for one request.
 * @param {object} call
 * @param {object} request
 */
export async function requestView(call, request) {
  const { repos } = call;
  const [lines, quotes, steps, po, costCenter, events, roles] = await Promise.all([
    repos.lines.listByRequest(request.id),
    repos.quotes.listByRequest(request.id),
    repos.approvalSteps.listByRequest(request.id),
    repos.purchaseOrders.getByRequest(request.id),
    repos.costCenters.getById(request.costCenterId),
    repos.audit.listByRequest(request.id, 10),
    call.roles(),
  ]);
  const receipts = po ? await repos.receipts.listByPo(po.id) : [];
  const receivedByLine = (lineId) => receipts.filter((r) => r.lineId === lineId).reduce((s, r) => s + r.quantity, 0);

  // Drafts are re-evaluated live so budget and need-by warnings are current;
  // submitted requests show the snapshot stored at the last evaluation.
  let snapshot = request.policySnapshot;
  if (EDITABLE.includes(request.status) && costCenter) {
    snapshot = (await evaluateRequest(call, { request, lines, quoteCount: quotes.length, costCenter })).snapshot;
  }
  const { status: budgetStatus, impact } = costCenter ? await impactOf(call, request, costCenter) : {};
  const live = currentRound(steps);
  const open = openStep(live);
  const me = call.ctx.accountId;
  const viewer = {
    accountId: me,
    isRequester: request.requesterAccountId === me,
    isOpenStepApprover: Boolean(open && (open.approverId === me || (open.role === 'finance' && roles.isFinance))) && request.requesterAccountId !== me,
    isProcurement: roles.isProcurement,
    isFinance: roles.isFinance,
    isAdmin: roles.isAdmin,
  };

  return {
    currency: call.cfg.currency,
    request: {
      requestNo: request.requestNo,
      issueKey: request.issueKey,
      title: request.title,
      description: request.description,
      justification: request.justification,
      state: request.status,
      status: request.status,
      version: request.version,
      total: call.dec(request.totalMinor),
      needBy: request.needBy,
      costCenter: costCenter?.code ?? null,
      costCenterName: costCenter?.name ?? null,
      requester: { accountId: request.requesterAccountId, displayName: null },
      source: request.source,
      clientLabel: request.clientLabel,
      selectedQuoteId: request.selectedQuoteId,
      createdAt: request.createdAt,
      submittedAt: request.submittedAt,
      lines: lines.map((l) => ({
        lineNo: l.lineNo,
        description: l.description,
        quantity: l.quantity,
        unitPrice: call.dec(l.unitPriceMinor),
        lineTotal: call.dec(lineTotal([l])),
        vendor: l.vendor,
        category: l.category,
        ...(po ? { ordered: l.quantity, received: receivedByLine(l.id) } : {}),
      })),
      quotes: quotes.map((q) => ({
        id: q.id, vendor: q.vendor, total: call.dec(q.totalMinor), unitPrice: call.dec(q.unitPriceMinor),
        deliveryDays: q.deliveryDays, validUntil: q.validUntil, terms: q.terms, selected: q.id === request.selectedQuoteId,
      })),
      purchaseOrder: po ? { poNo: po.poNo, vendor: po.vendor, total: call.dec(po.totalMinor), terms: po.terms, issuedAt: po.issuedAt, issuedBy: po.issuedBy } : null,
    },
    budget: budgetStatus ? budgetView(call, budgetStatus, impact) : null,
    policy: policyForPanel(call, snapshot, live),
    approvals: steps.map((s, i) => ({
      step: i + 1,
      stepNo: s.stepNo,
      round: s.roundNo,
      role: s.role,
      roleLabel: roleLabel(s.role),
      status: stepStatusForUi(s.status),
      decidedAt: s.decidedAt,
      openedAt: s.openedAt,
      comment: s.comment,
      source: s.source,
      approver: { accountId: s.approverId, displayName: null },
      decidedBy: s.decidedBy,
    })),
    match: matchView(call, request, po, lines, receipts),
    activity: [...events].reverse().map(activityView),
    viewer,
    allowedEvents: allowedEvents(request.status),
  };
}

/** Policy box: required steps with a status each, unmet rules, warnings. */
function policyForPanel(call, snapshot, liveSteps) {
  const view = policyView(call, snapshot) ?? { violations: [], warnings: [], approvalSteps: [] };
  const chain = snapshot?.chain ?? [];
  const steps = chain.map((c) => {
    const live = liveSteps.find((s) => s.stepNo === c.stepNo && s.role === c.role);
    let status = 'pending';
    if (live?.status === 'approved') status = 'done';
    else if (live?.status === 'open') status = 'open';
    else if (live && ['rejected', 'changes_requested'].includes(live.status)) status = 'blocked';
    return { role: c.role, label: roleLabel(c.role), approverAccountId: c.approverId, status };
  });
  return { ...view, steps, unmet: view.violations };
}

/** Three-way match box (after order). */
function matchView(call, request, po, lines, receipts) {
  if (!po) return null;
  const ordered = lines.reduce((s, l) => s + l.quantity, 0);
  const received = receipts.reduce((s, r) => s + r.quantity, 0);
  const result = request.matchResult;
  const flags = [];
  if (result && result.passed === false) {
    for (const c of result.checks ?? []) if (!c.passed) flags.push({ check: c.name, message: `Match check ${c.name} failed.` });
  }
  return {
    ordered,
    received,
    orderedValue: call.dec(po.totalMinor),
    receivedValue: call.dec(request.receivedMinor),
    variance: call.dec(po.totalMinor - request.receivedMinor),
    passed: result ? result.passed : null,
    accepted: result?.accepted ?? null,
    flags,
  };
}
