/**
 * Evaluate policy for a request (FR-09 to FR-11, spec 8.1 and 8.2): budget
 * impact, required steps, quote rule, need-by rule, duplicate warning, and
 * the approval chain resolved to real people. The result is deterministic and
 * is stored on the request as `policy_snapshot`.
 */
import { evaluatePolicy, lineTotal, resolveApprovalChain } from '../domain/index';
import type { ApprovalRole, ChainStep, PolicyFinding } from '../domain/index';
import type { CostCenter, PolicySnapshot, PurchaseRequest, RequestLine } from '../db/types';
import { budgetDateOf, budgetFor, budgetWarning, impactFor } from './budget';
import type { BudgetFigures, BudgetImpact } from './budget';
import type { Call } from './call';
import { isDemoMode } from './config';

/** The request fields policy looks at. The request may not be saved yet, so some can be missing. */
export type EvaluatedRequest = Pick<PurchaseRequest, 'id' | 'requesterAccountId'>
  & { requestNo?: string | null; needBy?: string | null; submittedAt?: string | null };

/** The line fields policy looks at. */
export type EvaluatedLine = Pick<RequestLine, 'quantity' | 'unitPriceMinor'> & Partial<Pick<RequestLine, 'vendor' | 'category'>>;

/** Everything evaluateRequest works out. */
export interface Evaluation {
  snapshot: PolicySnapshot;
  chain: ChainStep[];
  /** Unmet block rules: the request cannot be submitted while there are any. */
  blockers: PolicyFinding[];
  status: BudgetFigures;
  impact: BudgetImpact;
  totalMinor: number;
}

/** A policy snapshot as tools and the UI show it (decimal amounts). */
export interface PolicyView {
  approvalSteps: { stepNo: number; role: ApprovalRole; approverAccountId: string }[];
  steps: ApprovalRole[];
  quotesRequired: number;
  quoteCount: number;
  violations: { rule: string; message: string }[];
  warnings: PolicyFinding[];
  overrideNoteRequired: boolean;
  overBudget: boolean;
  amountOver: number;
}

/**
 * Options for resolveApprovalChain from the install settings. In demo mode
 * (one person plays every role) the requester may hold a step when nobody
 * else can, and one person may hold several steps, so the full chain still
 * runs step by step.
 */
export function chainOptions(call: Call): { allowSamePersonTwice: boolean; allowRequesterApproval: boolean } {
  const demo = isDemoMode(call);
  return { allowSamePersonTwice: call.cfg.roles.allowSamePersonTwice === true || demo, allowRequesterApproval: demo };
}

/** Who approves each step role for this cost center (spec 8.2 step 3). */
export function approversFor(
  call: Call,
  costCenter: Pick<CostCenter, 'ownerAccountId' | 'financeAccountId'>,
): Record<ApprovalRole, string | undefined> {
  const { roles } = call.cfg;
  return {
    owner: costCenter.ownerAccountId,
    finance: costCenter.financeAccountId || roles.defaultFinanceAccountId || undefined,
    security: roles.securityAccountId || undefined,
    executive: roles.executiveAccountId || undefined,
  };
}

/**
 * Earlier request by the same requester with the same total and a shared
 * vendor inside the duplicate window (rule R7, warning only).
 */
async function findDuplicate(
  call: Call,
  request: EvaluatedRequest,
  lines: readonly EvaluatedLine[],
  totalMinor: number,
): Promise<{ requestNo: string } | null> {
  const vendors = new Set(lines.map((l) => (l.vendor || '').toLowerCase()).filter(Boolean));
  if (vendors.size === 0 || totalMinor <= 0) return null;
  const since = new Date(call.now.getTime() - call.cfg.policy.duplicateWindowDays * 86_400_000);
  const similar = await call.repos.requests.listSimilar(request.requesterAccountId, totalMinor, since, request.id);
  // Load the candidates' lines in parallel (not one query after another), keep the first match in order.
  const candidates = similar.filter((r) => r.status !== 'CANCELLED');
  const lineLists = await Promise.all(candidates.map((other) => call.repos.lines.listByRequest(other.id)));
  // lineLists has exactly one entry per candidate, so [i] always exists.
  const hit = candidates.find((_, i) => lineLists[i]!.some((l) => vendors.has((l.vendor || '').toLowerCase())));
  return hit ? { requestNo: hit.requestNo } : null;
}

/**
 * Evaluate budget, policy and approval chain together; writes nothing.
 * `request` may be an in-memory draft of the change (not yet saved).
 */
export async function evaluateRequest(call: Call, { request, lines, quoteCount, costCenter }: {
  request: EvaluatedRequest;
  lines: readonly EvaluatedLine[];
  quoteCount: number;
  costCenter: CostCenter;
}): Promise<Evaluation> {
  const totalMinor = lineTotal(lines);
  // The budget figures and the duplicate search are independent reads: run them together.
  const [status, duplicateOf] = await Promise.all([
    budgetFor(call, costCenter, { date: budgetDateOf(call, request), excludeRequestNo: request.requestNo }),
    findDuplicate(call, request, lines, totalMinor),
  ]);
  const impact = impactFor(status, totalMinor);
  const policy = evaluatePolicy({
    totalMinor,
    overBudget: impact.overBudget,
    categories: lines.map((l) => l.category).filter((c): c is string => Boolean(c)),
    quoteCount,
    needBy: request.needBy,
    today: call.today,
    duplicateOf,
  }, call.cfg.policy);
  const resolved = resolveApprovalChain(policy.steps, approversFor(call, costCenter), request.requesterAccountId, chainOptions(call));
  const blockers = [...policy.violations, ...resolved.violations];
  const warning = budgetWarning(status, costCenter);
  if (warning) policy.warnings.push(warning);
  const snapshot: PolicySnapshot = {
    evaluatedAt: call.now.toISOString(),
    totalMinor,
    steps: policy.steps,
    chain: resolved.chain,
    quotesRequired: policy.quotesRequired,
    quoteCount,
    violations: blockers,
    warnings: policy.warnings,
    overrideNoteRequired: policy.overrideNoteRequired,
    overBudget: impact.overBudget,
    amountOverMinor: impact.amountOverMinor,
    remainingMinor: status.remainingMinor,
    period: status.period.label,
  };
  return { snapshot, chain: resolved.chain, blockers, status, impact, totalMinor };
}

/** Decimal view of a stored snapshot for tools (compact, read-aloud friendly). */
export function policyView(call: Call, snapshot: Partial<PolicySnapshot>): PolicyView;
export function policyView(call: Call, snapshot: Partial<PolicySnapshot> | null | undefined): PolicyView | null;
export function policyView(call: Call, snapshot: Partial<PolicySnapshot> | null | undefined): PolicyView | null {
  if (!snapshot) return null;
  return {
    approvalSteps: (snapshot.chain ?? []).map((s) => ({ stepNo: s.stepNo, role: s.role, approverAccountId: s.approverId })),
    steps: snapshot.steps ?? [],
    quotesRequired: snapshot.quotesRequired ?? 0,
    quoteCount: snapshot.quoteCount ?? 0,
    violations: (snapshot.violations ?? []).map((v) => ({ rule: v.rule, message: v.message })),
    warnings: (snapshot.warnings ?? []).map((w) => ({ rule: w.rule, message: w.message, ...(w.link ? { link: w.link } : {}) })),
    overrideNoteRequired: Boolean(snapshot.overrideNoteRequired),
    overBudget: Boolean(snapshot.overBudget),
    amountOver: call.dec(snapshot.amountOverMinor ?? 0),
  };
}
