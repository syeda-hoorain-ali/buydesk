/**
 * Read-only use cases: budget status, policy check, request status, lists,
 * dashboard and audit. None of them writes business data (FR-09).
 */
import { periodFor, validateString } from '../domain/index.js';
import { canRead, loadVisibleRequest } from './access.js';
import { budgetFor, budgetView, impactOf } from './budget.js';
import { costCenterView, findCostCenter, resolveCostCenter } from './costCenters.js';
import { toCsv } from './csv.js';
import { fail } from './errors.js';
import { evaluateRequest, policyView } from './policyEval.js';
import { roleLabel } from './steps.js';
import { activityView, requestView } from './views.js';

/** '2027-Q1' or '2027-02' -> a date inside that period; undefined -> today. */
export function dateForPeriod(call, period) {
  if (period === undefined || period === null || period === '') return call.today;
  const text = String(period).trim().toUpperCase();
  let m = /^(\d{4})-Q([1-4])$/.exec(text);
  if (m) return `${m[1]}-${String((Number(m[2]) - 1) * 3 + 1).padStart(2, '0')}-01`;
  m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (m) return `${m[1]}-${m[2]}-01`;
  throw fail('VALIDATION', 'period: use a quarter such as 2027-Q1 or a month such as 2027-02.');
}

/** getBudgetStatus {costCenter?, period?} (FR-06). */
export async function getBudgetStatus(call, input) {
  const cc = await resolveCostCenter(call, input.costCenter);
  const status = await budgetFor(call, cc, { date: dateForPeriod(call, input.period) });
  return { costCenter: costCenterView(cc), hasBudget: status.hasBudget, ...budgetView(call, status) };
}

/** checkPolicy {costCenter, totalAmount, category?, quoteCount?}: writes nothing (FR-09). */
export async function checkPolicy(call, input) {
  const cc = await findCostCenter(call, validateString('costCenter', input.costCenter, { max: 120 }));
  if (typeof input.totalAmount !== 'number' || !Number.isFinite(input.totalAmount) || input.totalAmount <= 0) {
    throw fail('VALIDATION', 'totalAmount: must be a number above 0.');
  }
  const quoteCount = input.quoteCount ?? 0;
  if (!Number.isInteger(quoteCount) || quoteCount < 0) throw fail('VALIDATION', 'quoteCount: must be a whole number of 0 or more.');
  const category = validateString('category', input.category, { max: 64, required: false });
  const totalMinor = call.toMinor(input.totalAmount);
  // Evaluate a hypothetical one-line request by the caller.
  const request = { id: '', requestNo: null, requesterAccountId: call.ctx.accountId, needBy: undefined, submittedAt: null };
  const lines = [{ quantity: 1, unitPriceMinor: totalMinor, category }];
  const result = await evaluateRequest(call, { request, lines, quoteCount, costCenter: cc });
  const view = policyView(call, result.snapshot);
  return {
    ...view,
    steps: result.chain.map((s) => ({ role: s.role, label: roleLabel(s.role), approverAccountId: s.approverId })),
    budget: budgetView(call, result.status, result.impact),
    costCenter: costCenterView(cc),
    total: input.totalAmount,
    currency: call.cfg.currency,
  };
}

/** getRequestStatus {requestNo} or {issueKey}. */
export async function getRequestStatus(call, input) {
  const request = await loadVisibleRequest(call, input);
  return requestView(call, request);
}

/** Open steps for the caller, plus open Finance steps when the caller is Finance. */
async function openStepsFor(call) {
  const roles = await call.roles();
  const mine = await call.repos.approvalSteps.listOpenForApprover(call.ctx.accountId);
  const finance = roles.isFinance ? await call.repos.approvalSteps.listOpen('finance') : [];
  const byId = new Map([...mine, ...finance].map((s) => [s.id, s]));
  return [...byId.values()].sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)));
}

/** listMyApprovals {}: oldest first, with budget effect. */
export async function listMyApprovals(call) {
  const steps = await openStepsFor(call);
  const approvals = [];
  for (const step of steps) {
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || request.status !== 'PENDING_APPROVAL' || request.requesterAccountId === call.ctx.accountId) continue;
    const cc = await call.repos.costCenters.getById(request.costCenterId);
    const { impact } = await impactOf(call, request, cc);
    approvals.push({
      requestNo: request.requestNo,
      issueKey: request.issueKey,
      title: request.title,
      requester: { accountId: request.requesterAccountId, displayName: null },
      costCenter: cc?.code ?? null,
      total: call.dec(request.totalMinor),
      role: step.role,
      roleLabel: roleLabel(step.role),
      stepNo: step.stepNo,
      since: step.openedAt,
      overBudget: impact.overBudget,
      amountOver: call.dec(impact.amountOverMinor),
      remainingAfter: call.dec(impact.remainingAfterMinor),
      overrideNoteRequired: impact.overBudget,
    });
  }
  return { currency: call.cfg.currency, approvals, items: approvals, count: approvals.length };
}

/** Requests the caller may see, filtered in SQL where possible. */
async function visibleRequests(call, filters) {
  const roles = await call.roles();
  if (roles.privileged) return call.repos.requests.list(filters);
  const own = await call.repos.requests.list({ ...filters, requesterAccountId: call.ctx.accountId });
  const assignedIds = await call.repos.approvalSteps.listRequestIdsForApprover(call.ctx.accountId);
  const assigned = await call.repos.requests.list({ ...filters, ids: assignedIds });
  const byId = new Map([...own, ...assigned].map((r) => [r.id, r]));
  return [...byId.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** listRequests {filters:{state|status, costCenter, requester, source, from, to}}. */
export async function listRequests(call, input) {
  const f = input.filters ?? input ?? {};
  const filters = {};
  const state = f.state ?? f.status;
  if (state) filters.status = String(state).toUpperCase();
  if (f.costCenter) filters.costCenterId = (await findCostCenter(call, f.costCenter)).id;
  if (f.requester) filters.requesterAccountId = validateString('requester', f.requester, { max: 128 });
  if (f.source) filters.source = String(f.source).toLowerCase();
  if (f.from) filters.from = dateForDay(f.from, 'from');
  if (f.to) filters.to = dateForDay(f.to, 'to');
  const rows = await visibleRequests(call, filters);
  const centers = new Map((await call.repos.costCenters.list()).map((c) => [c.id, c]));
  return {
    currency: call.cfg.currency,
    requests: rows.map((r) => ({
      requestNo: r.requestNo,
      issueKey: r.issueKey,
      title: r.title,
      state: r.status,
      total: call.dec(r.totalMinor),
      costCenter: centers.get(r.costCenterId)?.code ?? null,
      requester: { accountId: r.requesterAccountId, displayName: null },
      createdAt: r.createdAt,
      submittedAt: r.submittedAt,
      source: r.source,
      clientLabel: r.clientLabel,
      matchVariance: r.matchResult?.passed === false && !r.matchResult?.accepted,
    })),
  };
}

function dateForDay(value, field) {
  const text = validateString(field, value, { max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw fail('VALIDATION', `${field}: must be a date as YYYY-MM-DD.`);
  return text;
}

/** getDashboard {}: budget bars, requests by state, long waits, match flags (FR-32, AC-14). */
export async function getDashboard(call) {
  const roles = await call.roles();
  const centers = await call.repos.costCenters.list();
  const costCenters = [];
  for (const cc of centers) {
    const status = await budgetFor(call, cc);
    costCenters.push({ code: cc.code, name: cc.name, hasBudget: status.hasBudget, ...budgetView(call, status), nearLimit: status.budgetMinor > 0 && status.remainingMinor * 10 < status.budgetMinor });
  }
  const byState = (await call.repos.requests.countByStatus()).map((s) => ({ state: s.status, count: s.count, total: call.dec(s.totalMinor) }));

  // Long waits and match flags reveal titles, so only show requests the caller may read.
  const thresholdMs = call.cfg.roles.reminderHours * 3_600_000;
  const waitingLong = [];
  for (const step of await call.repos.approvalSteps.listOpen()) {
    const waitedMs = call.now.getTime() - new Date(step.openedAt).getTime();
    if (waitedMs < thresholdMs) continue;
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || !(roles.privileged || (await canRead(call, request)))) continue;
    waitingLong.push({
      requestNo: request.requestNo, issueKey: request.issueKey, title: request.title, role: step.role,
      approver: { accountId: step.approverId, displayName: null }, approverName: null, hoursWaiting: Math.floor(waitedMs / 3_600_000),
    });
  }
  const received = await visibleRequests(call, { status: 'RECEIVED' });
  const matchFlags = received.filter((r) => r.matchResult?.passed === false).map((r) => ({ requestNo: r.requestNo, issueKey: r.issueKey, title: r.title, message: 'Three-way match variance waits for Finance.' }));
  const mine = await openStepsFor(call);
  return {
    currency: call.cfg.currency,
    period: periodFor(call.today, call.cfg.periodType).label,
    asOf: call.now.toISOString(),
    costCenters,
    byState,
    waitingLong,
    matchFlags,
    myApprovalCount: mine.length,
  };
}

/** listAudit {requestNo}: full trail of one request the caller may read. */
export async function listAudit(call, input) {
  const request = await loadVisibleRequest(call, input);
  const events = await call.repos.audit.listByRequest(request.id, 500);
  return {
    requestNo: request.requestNo,
    events: events.map((e) => ({ seq: e.seq, ...activityView(e), payload: e.payload })),
  };
}

/** exportAuditCsv {}: Finance and admins only (FR-31). */
export async function exportAuditCsv(call) {
  const roles = await call.roles();
  if (!roles.isFinance && !roles.isAdmin) throw fail('FORBIDDEN', 'Only Finance and Jira admins can export the audit trail.');
  const events = await call.repos.audit.listAll();
  const header = ['seq', 'at', 'requestNo', 'actorAccountId', 'source', 'clientLabel', 'eventType', 'payload'];
  const rows = events.map((e) => [e.seq, e.at, e.requestNo, e.actorAccountId, e.source, e.clientLabel, e.eventType, e.payload]);
  await call.audit({ eventType: 'AUDIT_EXPORTED', payload: { rows: rows.length } });
  return { filename: `buydesk-audit-${call.today}.csv`, rows: rows.length, csv: toCsv(header, rows) };
}

