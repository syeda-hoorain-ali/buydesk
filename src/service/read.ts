/**
 * Read-only use cases: budget status, policy check, request status, lists,
 * dashboard and audit. None of them writes business data (FR-09).
 */
import { periodFor, validateString } from '../domain/index';
import type { ApprovalRole, PolicyFinding, RequestStatus } from '../domain/index';
import type { ApprovalStepRecord, AuditPayload, PurchaseRequest, Source } from '../db/types';
import type { RequestFilters } from '../db/repos/requests';
import { canRead, loadVisibleRequest } from './access';
import type { RequestInput } from './access';
import { budgetFor, budgetView, budgetWarning, impactOf } from './budget';
import type { BudgetView } from './budget';
import { canSeeBudget, isAccountId, isFinanceFor } from './call';
import type { Call } from './call';
import { costCenterView, findCostCenter, resolveCostCenter } from './costCenters';
import type { CostCenterView } from './costCenters';
import { csvCell } from './csv';
import { fail } from './errors';
import { evaluateRequest, policyView } from './policyEval';
import type { PolicyView } from './policyEval';
import { isDemoMode } from './config';
import { isLiveStep, roleLabel } from './steps';
import { activityView, requestView } from './views';
import type { ActivityView, PersonView, RequestView } from './views';

export interface GetBudgetStatusInput {
  costCenter?: unknown;
  period?: unknown;
}

export interface CheckPolicyInput {
  costCenter?: unknown;
  totalAmount?: unknown;
  category?: unknown;
  quoteCount?: unknown;
}

/** The filters listRequests understands. */
export interface ListRequestsFilters {
  state?: unknown;
  /** Accepted instead of `state`. */
  status?: unknown;
  costCenter?: unknown;
  requester?: unknown;
  source?: unknown;
  from?: unknown;
  to?: unknown;
}

/** The filters may be nested in `filters` or sent flat. */
export interface ListRequestsInput extends ListRequestsFilters {
  filters?: unknown;
}

export interface ExportAuditCsvInput {
  afterSeq?: unknown;
}

/** getBudgetStatus */
export interface BudgetStatusView extends BudgetView {
  costCenter: CostCenterView;
  warning?: PolicyFinding;
}

/** checkPolicy; `budget` is null for people who may not see that budget. */
export interface CheckPolicyView extends Omit<PolicyView, 'steps'> {
  steps: { role: ApprovalRole; label: string; approverAccountId: string }[];
  budget: BudgetView | null;
  costCenter: CostCenterView;
  total: number;
  currency: string;
}

/** One open approval step the caller can decide. */
export interface MyApprovalView {
  requestNo: string;
  issueKey: string | null;
  title: string;
  requester: PersonView;
  costCenter: string | null;
  total: number;
  role: ApprovalRole;
  roleLabel: string;
  stepNo: number;
  since: string | null;
  overBudget: boolean;
  amountOver: number;
  remainingAfter: number | null;
  overrideNoteRequired: boolean;
}

/** listMyApprovals; `items` is the same list as `approvals`. */
export interface MyApprovalsView {
  currency: string;
  approvals: MyApprovalView[];
  items: MyApprovalView[];
  count: number;
}

export interface RequestListItemView {
  requestNo: string;
  issueKey: string | null;
  title: string;
  state: RequestStatus;
  total: number;
  costCenter: string | null;
  requester: PersonView;
  createdAt: string;
  submittedAt: string | null;
  source: Source;
  clientLabel: string | null;
  matchVariance: boolean;
}

/** listRequests */
export interface RequestListView {
  currency: string;
  requests: RequestListItemView[];
}

/** An approval that has waited longer than the reminder threshold. */
export interface WaitingApprovalView {
  requestNo: string;
  issueKey: string | null;
  title: string;
  role: ApprovalRole;
  approver: PersonView;
  approverName: string | null;
  hoursWaiting: number;
}

/** getDashboard */
export interface DashboardView {
  currency: string;
  period: string;
  asOf: string;
  costCenters: (BudgetView & { code: string; name: string; nearLimit: boolean })[];
  byState: { state: RequestStatus; count: number; total: number }[];
  waitingLong: WaitingApprovalView[];
  matchFlags: { requestNo: string; issueKey: string | null; title: string; message: string }[];
  myApprovalCount: number;
}

/** listAudit */
export interface AuditTrailView {
  requestNo: string;
  events: (ActivityView & { seq: number; payload: AuditPayload })[];
}

/** exportAuditCsv */
export interface AuditCsvView {
  filename: string;
  rows: number;
  truncated: boolean;
  nextAfterSeq: number;
  csv: string;
}

/** An open step together with its request. */
interface OpenStep {
  step: ApprovalStepRecord;
  request: PurchaseRequest;
}

/** '2027-Q1' or '2027-02' -> a date inside that period; undefined -> today. */
export function dateForPeriod(call: Pick<Call, 'today'>, period: unknown): string {
  if (period === undefined || period === null || period === '') return call.today;
  const text = String(period).trim().toUpperCase();
  let m = /^(\d{4})-Q([1-4])$/.exec(text);
  if (m) return `${m[1]}-${String((Number(m[2]) - 1) * 3 + 1).padStart(2, '0')}-01`;
  m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (m) return `${m[1]}-${m[2]}-01`;
  throw fail('VALIDATION', 'period: use a quarter such as 2027-Q1 or a month such as 2027-02.');
}

/**
 * getBudgetStatus {costCenter?, period?} (FR-06). Budget figures are private
 * to the cost center: Procurement, Finance and admins see every cost center;
 * everyone else only the ones they own, are finance for, or belong to through
 * a mapped Jira group (FORBIDDEN otherwise).
 */
export async function getBudgetStatus(call: Call, input: GetBudgetStatusInput): Promise<BudgetStatusView> {
  const cc = await resolveCostCenter(call, input.costCenter);
  if (!canSeeBudget(await call.roles(), cc.id)) {
    throw fail('FORBIDDEN', `You can only see budgets of your own cost centers; ${cc.code} is not one of them.`);
  }
  const status = await budgetFor(call, cc, { date: dateForPeriod(call, input.period) });
  const warning = budgetWarning(status, cc);
  return { costCenter: costCenterView(cc), ...budgetView(call, status), ...(warning ? { warning } : {}) };
}

/** checkPolicy {costCenter, totalAmount, category?, quoteCount?}: writes nothing (FR-09). */
export async function checkPolicy(call: Call, input: CheckPolicyInput): Promise<CheckPolicyView> {
  const cc = await findCostCenter(call, validateString('costCenter', input.costCenter, { max: 120 }));
  if (typeof input.totalAmount !== 'number' || !Number.isFinite(input.totalAmount) || input.totalAmount <= 0) {
    throw fail('VALIDATION', 'totalAmount: must be a number above 0.');
  }
  const quoteCount = input.quoteCount ?? 0;
  if (typeof quoteCount !== 'number' || !Number.isInteger(quoteCount) || quoteCount < 0) throw fail('VALIDATION', 'quoteCount: must be a whole number of 0 or more.');
  const category = validateString('category', input.category, { max: 64, required: false });
  const totalMinor = call.toMinor(input.totalAmount);
  // Evaluate a hypothetical one-line request by the caller.
  const request = { id: '', requestNo: null, requesterAccountId: call.ctx.accountId, needBy: undefined, submittedAt: null };
  const lines = [{ quantity: 1, unitPriceMinor: totalMinor, category }];
  const result = await evaluateRequest(call, { request, lines, quoteCount, costCenter: cc });
  const view = policyView(call, result.snapshot);
  // The over-budget flag is part of the policy answer; the figures behind it
  // are only shown to people who may see that cost center's budget.
  const showBudget = canSeeBudget(await call.roles(), cc.id);
  return {
    ...view,
    steps: result.chain.map((s) => ({ role: s.role, label: roleLabel(s.role), approverAccountId: s.approverId })),
    budget: showBudget ? budgetView(call, result.status, result.impact) : null,
    costCenter: costCenterView(cc),
    total: input.totalAmount,
    currency: call.cfg.currency,
  };
}

/** getRequestStatus {requestNo} or {issueKey}. */
export async function getRequestStatus(call: Call, input: RequestInput): Promise<RequestView> {
  const request = await loadVisibleRequest(call, input);
  return requestView(call, request);
}

/**
 * Open steps the caller can decide, each with its request: steps assigned
 * to the caller, plus open Finance steps when the caller is Finance (global
 * Finance: every cost center; a cost center's finance account: only that
 * cost center). Only PENDING_APPROVAL requests, never the caller's own.
 * @returns oldest first
 */
async function openStepsFor(call: Call): Promise<OpenStep[]> {
  const roles = await call.roles();
  const mine = await call.repos.approvalSteps.listOpenForApprover(call.ctx.accountId);
  const canFinance = roles.isFinance || roles.financeCostCenterIds.length > 0;
  const finance = canFinance ? await call.repos.approvalSteps.listOpen('finance') : [];
  const byId = new Map([...mine, ...finance].map((s) => [s.id, s]));
  const result: OpenStep[] = [];
  for (const step of [...byId.values()].sort((a, b) => String(a.openedAt).localeCompare(String(b.openedAt)))) {
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || request.status !== 'PENDING_APPROVAL') continue;
    // Never the caller's own request, except in demo mode (one person plays every role).
    if (request.requesterAccountId === call.ctx.accountId && !isDemoMode(call)) continue;
    if (step.approverId !== call.ctx.accountId && !isFinanceFor(roles, request)) continue;
    if (!(await isLiveStep(call, step))) continue; // an older round's leftover, not a real task
    result.push({ step, request });
  }
  return result;
}

/** listMyApprovals {}: oldest first, with budget effect. */
export async function listMyApprovals(call: Call): Promise<MyApprovalsView> {
  const open = await openStepsFor(call);
  const names = await call.userNames(open.map((o) => o.request.requesterAccountId));
  const approvals: MyApprovalView[] = [];
  for (const { step, request } of open) {
    const cc = await call.repos.costCenters.getById(request.costCenterId);
    const { impact } = await impactOf(call, request, cc!); // cost centers in use are only deactivated, never deleted
    approvals.push({
      requestNo: request.requestNo,
      issueKey: request.issueKey,
      title: request.title,
      requester: { accountId: request.requesterAccountId, displayName: names[request.requesterAccountId] ?? null },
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

/**
 * Requests the caller may see, filtered in SQL where possible: everything
 * for privileged roles; otherwise their own, those assigned to them, and
 * (for a cost center's finance account) that cost center's requests.
 */
async function visibleRequests(call: Call, filters: RequestFilters): Promise<PurchaseRequest[]> {
  const roles = await call.roles();
  if (roles.privileged) return call.repos.requests.list(filters);
  const own = await call.repos.requests.list({ ...filters, requesterAccountId: call.ctx.accountId });
  const assignedIds = await call.repos.approvalSteps.listRequestIdsForApprover(call.ctx.accountId);
  const assigned = await call.repos.requests.list({ ...filters, ids: assignedIds });
  const finance = roles.financeCostCenterIds.length
    ? await call.repos.requests.list({ ...filters, costCenterIds: roles.financeCostCenterIds })
    : [];
  const byId = new Map([...own, ...assigned, ...finance].map((r) => [r.id, r]));
  return [...byId.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * listRequests {filters:{state|status, costCenter, requester, source, from, to}}.
 * `requester` is an account id (exact match, done in SQL) or otherwise a
 * case-insensitive part of the requester's display name.
 */
export async function listRequests(call: Call, input: ListRequestsInput): Promise<RequestListView> {
  // Not checked to be an object: any other value simply has none of the fields below, so nothing is filtered.
  const f = (input.filters ?? input ?? {}) as ListRequestsFilters;
  const filters: RequestFilters = {};
  const state = f.state ?? f.status;
  if (state) filters.status = String(state).toUpperCase();
  if (f.costCenter) filters.costCenterId = (await findCostCenter(call, f.costCenter)).id;
  let requesterName: string | null = null;
  if (f.requester) {
    const requester = validateString('requester', f.requester, { max: 128 });
    if (isAccountId(requester)) filters.requesterAccountId = requester;
    else requesterName = (requester as string).toLowerCase(); // isAccountId's "no" makes TypeScript rule out every string
  }
  if (f.source) filters.source = String(f.source).toLowerCase();
  if (f.from) filters.from = dateForDay(f.from, 'from');
  if (f.to) filters.to = dateForDay(f.to, 'to');
  let rows = await visibleRequests(call, filters);
  const names = await call.userNames(rows.map((r) => r.requesterAccountId));
  // The cast repeats the check in front of it, which TypeScript forgets inside the callback.
  if (requesterName) rows = rows.filter((r) => (names[r.requesterAccountId] ?? '').toLowerCase().includes(requesterName as string));
  // listAll: old requests of a removed (deactivated) cost center still show its code.
  const centers = new Map((await call.repos.costCenters.listAll()).map((c) => [c.id, c]));
  return {
    currency: call.cfg.currency,
    requests: rows.map((r) => ({
      requestNo: r.requestNo,
      issueKey: r.issueKey,
      title: r.title,
      state: r.status,
      total: call.dec(r.totalMinor),
      costCenter: centers.get(r.costCenterId)?.code ?? null,
      requester: { accountId: r.requesterAccountId, displayName: names[r.requesterAccountId] ?? null },
      createdAt: r.createdAt,
      submittedAt: r.submittedAt,
      source: r.source,
      clientLabel: r.clientLabel,
      matchVariance: r.matchResult?.passed === false && !r.matchResult?.accepted,
    })),
  };
}

function dateForDay(value: unknown, field: string): string {
  const text = validateString(field, value, { max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw fail('VALIDATION', `${field}: must be a date as YYYY-MM-DD.`);
  return text;
}

/**
 * getDashboard {}: budget bars, requests by state, long waits, match flags
 * (FR-32, AC-14). Privileged roles see the whole company; everyone else sees
 * only the cost centers whose budget they may see and counts of the requests
 * they may read.
 */
export async function getDashboard(call: Call): Promise<DashboardView> {
  const roles = await call.roles();
  const centers = (await call.repos.costCenters.list()).filter((cc) => canSeeBudget(roles, cc.id));
  const costCenters: DashboardView['costCenters'] = [];
  for (const cc of centers) {
    const status = await budgetFor(call, cc);
    costCenters.push({
      code: cc.code,
      name: cc.name,
      ...budgetView(call, status),
      nearLimit: status.hasBudget && status.budgetMinor > 0 && status.remainingMinor * 10 < status.budgetMinor,
    });
  }
  let byState: DashboardView['byState'];
  if (roles.privileged) {
    byState = (await call.repos.requests.countByStatus()).map((s) => ({ state: s.status, count: s.count, total: call.dec(s.totalMinor) }));
  } else {
    const counts = new Map<RequestStatus, { state: RequestStatus; count: number; totalMinor: number }>();
    for (const r of await visibleRequests(call, { limit: 1000 })) {
      const c = counts.get(r.status) ?? { state: r.status, count: 0, totalMinor: 0 };
      c.count += 1;
      c.totalMinor += r.totalMinor;
      counts.set(r.status, c);
    }
    byState = [...counts.values()].map((c) => ({ state: c.state, count: c.count, total: call.dec(c.totalMinor) }));
  }

  // Long waits and match flags reveal titles, so only show requests the caller may read.
  const thresholdMs = call.cfg.roles.reminderHours * 3_600_000;
  const waiting: (OpenStep & { waitedMs: number })[] = [];
  for (const step of await call.repos.approvalSteps.listOpen()) {
    const waitedMs = call.now.getTime() - new Date(step.openedAt!).getTime(); // openedAt is set when a step opens
    if (waitedMs < thresholdMs) continue;
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || request.status !== 'PENDING_APPROVAL' || !(await canRead(call, request))) continue;
    if (!(await isLiveStep(call, step))) continue;
    waiting.push({ step, request, waitedMs });
  }
  const names = await call.userNames(waiting.map((w) => w.step.approverId));
  const waitingLong = waiting.map(({ step, request, waitedMs }) => ({
    requestNo: request.requestNo,
    issueKey: request.issueKey,
    title: request.title,
    role: step.role,
    approver: { accountId: step.approverId, displayName: names[step.approverId] ?? null },
    approverName: names[step.approverId] ?? null,
    hoursWaiting: Math.floor(waitedMs / 3_600_000),
  }));
  const received = await visibleRequests(call, { status: 'RECEIVED' });
  const matchFlags = received.filter((r) => r.matchResult?.passed === false && !r.matchResult?.accepted).map((r) => ({ requestNo: r.requestNo, issueKey: r.issueKey, title: r.title, message: 'Three-way match variance waits for Finance.' }));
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
export async function listAudit(call: Call, input: RequestInput): Promise<AuditTrailView> {
  const request = await loadVisibleRequest(call, input);
  const events = await call.repos.audit.listByRequest(request.id, 500);
  const names = await call.userNames(events.map((e) => e.actorAccountId));
  return {
    requestNo: request.requestNo,
    events: events.map((e) => ({ seq: e.seq, ...activityView(e, names), payload: e.payload })),
  };
}

/** CSV export paging: rows per database round trip, and the most rows and bytes one export returns. */
export const AUDIT_EXPORT_PAGE = 1000;
export const AUDIT_EXPORT_MAX_ROWS = 2_000;
export const AUDIT_EXPORT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * exportAuditCsv {afterSeq?}: GLOBAL Finance and admins only (FR-31); a cost
 * center's finance account cannot export the whole company's trail.
 *
 * One call returns at most 2,000 rows and about 4 MB of CSV (a resolver
 * response must stay small), oldest first, read in keyset pages by seq.
 * The answer ALWAYS carries:
 *  - `truncated`: true when more events exist after this chunk;
 *  - `nextAfterSeq`: the seq of the last exported row (or the afterSeq that
 *    was passed when nothing was exported). Pass it back as afterSeq to get
 *    the next chunk; keep going while truncated is true.
 */
export async function exportAuditCsv(call: Call, input: ExportAuditCsvInput = {}): Promise<AuditCsvView> {
  const roles = await call.roles();
  if (!roles.isFinance && !roles.isAdmin) throw fail('FORBIDDEN', 'Only Finance and Jira admins can export the audit trail.');
  const startAfter = input.afterSeq === undefined || input.afterSeq === null ? 0 : Number(input.afterSeq);
  if (!Number.isSafeInteger(startAfter) || startAfter < 0) throw fail('VALIDATION', 'afterSeq: must be a whole number of 0 or more.');
  const header = ['seq', 'at', 'requestNo', 'actorAccountId', 'source', 'clientLabel', 'eventType', 'payload'];
  const csvLine = (cells: readonly unknown[]) => cells.map(csvCell).join(',');
  const lines = [csvLine(header)];
  let bytes = Buffer.byteLength(lines[0]!); // the header line added just above
  let after = startAfter;
  let truncated = false;
  // Read pages until the trail ends or a limit is hit. Each line is sized
  // as it is added (+2 bytes for the CRLF separator) so the byte cap holds.
  outer: for (;;) {
    const page = await call.repos.audit.listPage(after, AUDIT_EXPORT_PAGE);
    for (const e of page) {
      const line = csvLine([e.seq, e.at, e.requestNo, e.actorAccountId, e.source, e.clientLabel, e.eventType, e.payload]);
      const size = Buffer.byteLength(line) + 2;
      if (lines.length - 1 >= AUDIT_EXPORT_MAX_ROWS || bytes + size > AUDIT_EXPORT_MAX_BYTES) {
        truncated = true;
        break outer;
      }
      lines.push(line);
      bytes += size;
      after = e.seq;
    }
    if (page.length < AUDIT_EXPORT_PAGE) break;
  }
  // Hitting the row cap exactly at the end of the trail is not "truncated".
  if (!truncated && lines.length - 1 >= AUDIT_EXPORT_MAX_ROWS) truncated = (await call.repos.audit.listPage(after, 1)).length > 0;
  const rows = lines.length - 1;
  await call.audit({ eventType: 'AUDIT_EXPORTED', payload: { rows, afterSeq: startAfter, nextAfterSeq: after, truncated } });
  return { filename: `buydesk-audit-${call.today}.csv`, rows, truncated, nextAfterSeq: after, csv: lines.join('\r\n') };
}

