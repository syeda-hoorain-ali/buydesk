/**
 * Read models: turn stored rows into the compact, decimal JSON the panel,
 * the Rovo agent and MCP tools show (shapes agreed in docs/UI_NEEDS.md).
 */
import { allowedEvents, lineTotal, openStep } from '../domain/index';
import type { ApprovalRole, RequestEvent, RequestStatus } from '../domain/index';
import type {
  ApprovalStepRecord, AuditEvent, PolicySnapshot, PurchaseOrder, PurchaseRequest, Receipt, RequestLine, Source, StoredMatchResult,
} from '../db/types';
import { budgetView, panelBudget } from './budget';
import type { BudgetEffect, BudgetFigures, BudgetImpact, BudgetView } from './budget';
import { isFinanceFor } from './call';
import type { Call } from './call';
import { evaluateRequest, policyView } from './policyEval';
import type { PolicyView } from './policyEval';
import { isDemoMode } from './config';
import { currentRound, roleLabel } from './steps';

/** A person as the UI shows them; displayName is null when Jira does not know the account. */
export interface PersonView {
  accountId: string;
  displayName: string | null;
}

/** One row of the activity list. */
export interface ActivityView {
  at: string;
  source: Source;
  actor: string;
  actorName: string | null;
  clientLabel: string | null;
  eventType: string;
  summary: string;
  demoMode?: true;
}

export interface RequestLineView {
  lineNo: number;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  vendor: string | null;
  category: string | null;
  /** Only once a purchase order exists. */
  ordered?: number;
  received?: number;
}

export interface QuoteView {
  id: string;
  vendor: string;
  total: number;
  unitPrice: number | null;
  deliveryDays: number;
  validUntil: string | null;
  terms: string;
  selected: boolean;
}

export interface PurchaseOrderView {
  poNo: string;
  vendor: string | null;
  total: number;
  terms: string;
  issuedAt: string;
  issuedBy: string;
}

/** The request itself; `state` and `status` are the same value. */
export interface RequestDetailView {
  requestNo: string;
  issueKey: string | null;
  title: string;
  description: string;
  justification: string;
  state: RequestStatus;
  status: RequestStatus;
  version: number;
  total: number;
  needBy: string | null;
  costCenter: string | null;
  costCenterName: string | null;
  requester: PersonView;
  source: Source;
  clientLabel: string | null;
  selectedQuoteId: string | null;
  createdAt: string;
  submittedAt: string | null;
  lines: RequestLineView[];
  quotes: QuoteView[];
  purchaseOrder: PurchaseOrderView | null;
}

/** One required step in the policy box. */
export interface PolicyStepView {
  role: ApprovalRole;
  label: string;
  approverAccountId: string;
  status: 'pending' | 'done' | 'open' | 'blocked';
}

/** The policy box: the stored policy view, but `steps` carry a status and `unmet` repeats the violations. */
export interface PolicyPanelView extends Partial<Omit<PolicyView, 'steps' | 'violations' | 'warnings' | 'approvalSteps'>>,
  Pick<PolicyView, 'violations' | 'warnings' | 'approvalSteps'> {
  steps: PolicyStepView[];
  unmet: PolicyView['violations'];
}

/** One row of the approval trail. */
export interface ApprovalView {
  step: number;
  stepNo: number;
  round: number;
  role: ApprovalRole;
  roleLabel: string;
  status: string;
  decidedAt: string | null;
  openedAt: string | null;
  comment: string;
  source: Source | null;
  approver: PersonView;
  approverName: string | null;
  decidedBy: string | null;
  approverUnavailable?: true;
  demoMode?: true;
}

/** Three-way match box: `ordered`/`received` are units, the rest is money. */
export interface MatchView {
  ordered: number;
  received: number;
  orderedValue: number;
  receivedValue: number;
  variance: number;
  passed: boolean | null | undefined;
  accepted: NonNullable<StoredMatchResult['accepted']> | null;
  flags: { check: string; message: string }[];
}

/** What the caller is relative to this request; decides which buttons show. */
export interface ViewerView {
  accountId: string;
  isRequester: boolean;
  isOpenStepApprover: boolean;
  isProcurement: boolean;
  isFinance: boolean;
  isAdmin: boolean;
}

/** getRequestStatus */
export interface RequestView {
  currency: string;
  demoMode: boolean;
  request: RequestDetailView;
  budget: (BudgetView & { effect: BudgetEffect }) | null;
  policy: PolicyPanelView;
  approvals: ApprovalView[];
  match: MatchView | null;
  activity: ActivityView[];
  viewer: ViewerView;
  allowedEvents: RequestEvent[];
}

/** Statuses in which the requester may still edit lines and quotes. */
export const EDITABLE: readonly RequestStatus[] = ['DRAFT', 'CHANGES_REQUESTED'];

/** Approval step status as the panel shows it. */
function stepStatusForUi(status: string): string {
  return ({ approved: 'done', waiting: 'pending' } as Record<string, string | undefined>)[status] ?? status;
}

/** One-line summary of an audit event for the activity list. */
export function summarizeEvent(e: Pick<AuditEvent, 'eventType' | 'payload'>): string {
  const p = e.payload ?? {};
  switch (e.eventType) {
    case 'DRAFT_CREATED': return `Draft created (${p.total ?? ''} ${p.currency ?? ''})`.trim();
    case 'SUBMITTED': return 'Submitted for approval';
    case 'DECISION': return `${p.decision === 'approve' ? 'Approved' : p.decision === 'reject' ? 'Rejected' : 'Changes requested'} (${roleLabel(p.role as string)})${p.comment ? `: ${p.comment}` : ''}`;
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

/**
 * Compact activity row (newest first lists are built by the caller).
 * @param e audit event
 * @param [names] accountId -> display name (from call.userNames)
 */
export function activityView(e: AuditEvent, names: Record<string, string> = {}): ActivityView {
  const actorName = e.actorAccountId === 'system' ? 'BuyDesk' : names[e.actorAccountId] ?? null;
  return {
    at: e.at, source: e.source, actor: e.actorAccountId, actorName, clientLabel: e.clientLabel, eventType: e.eventType, summary: summarizeEvent(e),
    // Allowed only because demo mode relaxed segregation of duties (audit payload demo_mode).
    ...(isDemoEvent(e) ? { demoMode: true } : {}),
  };
}

/** True when an audit event is marked demo_mode (a demo-mode-only decision). */
export function isDemoEvent(e: Pick<AuditEvent, 'payload'> | null | undefined): boolean {
  return e?.payload?.demo_mode === true;
}

/**
 * True when the decision on approval step `s` was only possible in demo mode.
 * New DECISION events carry the step id; older ones are matched by step
 * number, role and decider, made after the step opened.
 */
export function isDemoStep(
  s: Pick<ApprovalStepRecord, 'id' | 'stepNo' | 'role' | 'decidedBy' | 'openedAt'>,
  events: readonly AuditEvent[],
): boolean {
  if (!s.decidedBy) return false;
  return events.some((e) => {
    if (e.eventType !== 'DECISION' || !isDemoEvent(e)) return false;
    const p = e.payload;
    if (p.stepId) return p.stepId === s.id;
    return p.stepNo === s.stepNo && p.role === s.role && e.actorAccountId === s.decidedBy && (!s.openedAt || String(e.at) >= String(s.openedAt));
  });
}

/** How many audit events the panel's activity list shows. */
const ACTIVITY_LIMIT = 10;

/**
 * Optional port check (spec 11.6 "Approver leaves or is deactivated"): true
 * when Jira says the account is no longer active. Ports without the method,
 * and any error, count as "available".
 */
async function isUnavailable(call: Call, accountId: string): Promise<boolean> {
  if (typeof call.jira.isAccountActive !== 'function') return false;
  try {
    return (await call.jira.isAccountActive(accountId)) === false;
  } catch {
    return false;
  }
}

/**
 * Everything the issue panel and get-request-status need for one request.
 */
export async function requestView(call: Call, request: PurchaseRequest): Promise<RequestView> {
  const { repos } = call;
  const [lines, quotes, steps, po, costCenter, events, roles] = await Promise.all([
    repos.lines.listByRequest(request.id),
    repos.quotes.listByRequest(request.id),
    repos.approvalSteps.listByRequest(request.id),
    repos.purchaseOrders.getByRequest(request.id),
    repos.costCenters.getById(request.costCenterId),
    // The whole trail (oldest first): decisions mark demo-mode steps; the
    // activity list shows only the newest ACTIVITY_LIMIT events.
    repos.audit.listByRequest(request.id, 500),
    call.roles(),
  ]);
  const recent = events.slice(-ACTIVITY_LIMIT);
  const receipts = po ? await repos.receipts.listByPo(po.id) : [];
  const receivedByLine = (lineId: string) => receipts.filter((r) => r.lineId === lineId).reduce((s, r) => s + r.quantity, 0);

  // Drafts are re-evaluated live so budget and need-by warnings are current;
  // submitted requests show the policy snapshot stored at the last evaluation.
  // The BUDGET figures, however, are always live (see panelBudget): a draft is
  // not counted yet, so the live evaluation's figures (which leave the draft
  // out) already equal the dashboard's and are reused; every other status
  // reads the cost center's live figures WITH this request included.
  let snapshot = request.policySnapshot;
  let budgetStatus: BudgetFigures | undefined;
  let impact: BudgetImpact | null | undefined;
  let budgetEffect: BudgetEffect = 'none';
  if (EDITABLE.includes(request.status) && costCenter) {
    const evaluation = await evaluateRequest(call, { request, lines, quoteCount: quotes.length, costCenter });
    ({ snapshot, status: budgetStatus, impact } = evaluation);
    budgetEffect = 'pending';
  } else if (costCenter) {
    ({ status: budgetStatus, impact, effect: budgetEffect } = await panelBudget(call, request, costCenter));
  }
  const live = currentRound(steps);
  // Only a pending request has a step anyone can act on.
  const open = request.status === 'PENDING_APPROVAL' ? openStep(live) : undefined;
  const me = call.ctx.accountId;
  const financeHere = isFinanceFor(roles, request);
  const viewer = {
    accountId: me,
    isRequester: request.requesterAccountId === me,
    isOpenStepApprover: Boolean(open && (open.approverId === me || (open.role === 'finance' && financeHere))) && (request.requesterAccountId !== me || isDemoMode(call)),
    isProcurement: roles.isProcurement,
    // Finance for THIS request: global Finance or this cost center's finance account.
    isFinance: financeHere,
    isAdmin: roles.isAdmin,
  };
  // One batched name look-up for everyone shown on the panel.
  // Name look-up and the "approver unavailable" check are independent Jira calls: run them together.
  const [names, unavailable] = await Promise.all([
    call.userNames([
      request.requesterAccountId, ...steps.map((s) => s.approverId), ...steps.map((s) => s.decidedBy), ...recent.map((e) => e.actorAccountId),
    ]),
    open ? isUnavailable(call, open.approverId) : false,
  ]);

  return {
    currency: call.cfg.currency,
    // The panel shows a warning banner while demo mode relaxes segregation of duties.
    demoMode: isDemoMode(call),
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
      requester: { accountId: request.requesterAccountId, displayName: names[request.requesterAccountId] ?? null },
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
    // `effect` says how this request relates to the figures: 'pending' (not
    // counted yet, `after` deducts it), 'included' (already in spent or
    // committed, `after` equals `remaining`) or 'none' (rejected/cancelled).
    budget: budgetStatus ? { ...budgetView(call, budgetStatus, impact ?? undefined), effect: budgetEffect } : null,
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
      approver: { accountId: s.approverId, displayName: names[s.approverId] ?? null },
      approverName: names[s.approverId] ?? null,
      decidedBy: s.decidedBy,
      ...(open && s.id === open.id && unavailable ? { approverUnavailable: true } : {}),
      // Decided only because demo mode relaxed segregation of duties.
      ...(isDemoStep(s, events) ? { demoMode: true } : {}),
    })),
    match: matchView(call, request, po, lines, receipts),
    activity: [...recent].reverse().map((e) => activityView(e, names)),
    viewer,
    allowedEvents: allowedEvents(request.status),
  };
}

/** Policy box: required steps with a status each, unmet rules, warnings. */
function policyForPanel(call: Call, snapshot: Partial<PolicySnapshot> | null, liveSteps: readonly ApprovalStepRecord[]): PolicyPanelView {
  const view = policyView(call, snapshot) ?? { violations: [], warnings: [], approvalSteps: [] };
  const chain = snapshot?.chain ?? [];
  const steps = chain.map((c) => {
    const live = liveSteps.find((s) => s.stepNo === c.stepNo && s.role === c.role);
    let status: PolicyStepView['status'] = 'pending';
    if (live?.status === 'approved') status = 'done';
    else if (live?.status === 'open') status = 'open';
    else if (live && ['rejected', 'changes_requested'].includes(live.status)) status = 'blocked';
    return { role: c.role, label: roleLabel(c.role), approverAccountId: c.approverId, status };
  });
  return { ...view, steps, unmet: view.violations };
}

/** Three-way match box (after order). */
function matchView(
  call: Call, request: PurchaseRequest, po: PurchaseOrder | null, lines: readonly RequestLine[], receipts: readonly Receipt[],
): MatchView | null {
  if (!po) return null;
  const ordered = lines.reduce((s, l) => s + l.quantity, 0);
  const received = receipts.reduce((s, r) => s + r.quantity, 0);
  const result = request.matchResult;
  const flags: MatchView['flags'] = [];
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
