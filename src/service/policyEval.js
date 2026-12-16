/**
 * Evaluate policy for a request (FR-09 to FR-11, spec 8.1 and 8.2): budget
 * impact, required steps, quote rule, need-by rule, duplicate warning, and
 * the approval chain resolved to real people. The result is deterministic and
 * is stored on the request as `policy_snapshot`.
 */
import { evaluatePolicy, lineTotal, requestImpact, resolveApprovalChain } from '../domain/index.js';
import { budgetDateOf, budgetFor } from './budget.js';

/** Who approves each step role for this cost center (spec 8.2 step 3). */
export function approversFor(call, costCenter) {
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
async function findDuplicate(call, request, lines, totalMinor) {
  const vendors = new Set(lines.map((l) => (l.vendor || '').toLowerCase()).filter(Boolean));
  if (vendors.size === 0 || totalMinor <= 0) return null;
  const since = new Date(call.now.getTime() - call.cfg.policy.duplicateWindowDays * 86_400_000);
  const similar = await call.repos.requests.listSimilar(request.requesterAccountId, totalMinor, since, request.id);
  for (const other of similar.filter((r) => r.status !== 'CANCELLED')) {
    const otherLines = await call.repos.lines.listByRequest(other.id);
    if (otherLines.some((l) => vendors.has((l.vendor || '').toLowerCase()))) return { requestNo: other.requestNo };
  }
  return null;
}

/**
 * @param {object} call
 * @param {{request:object, lines:object[], quoteCount:number, costCenter:object}} p
 *   `request` may be an in-memory draft of the change (not yet saved).
 * @returns {Promise<{snapshot:object, chain:object[], blockers:object[], status:object, impact:object, totalMinor:number}>}
 */
export async function evaluateRequest(call, { request, lines, quoteCount, costCenter }) {
  const totalMinor = lineTotal(lines);
  const status = await budgetFor(call, costCenter, { date: budgetDateOf(call, request), excludeRequestNo: request.requestNo });
  const impact = requestImpact(status, totalMinor);
  const duplicateOf = await findDuplicate(call, request, lines, totalMinor);
  const policy = evaluatePolicy({
    totalMinor,
    overBudget: impact.overBudget,
    categories: lines.map((l) => l.category).filter(Boolean),
    quoteCount,
    needBy: request.needBy,
    today: call.today,
    duplicateOf,
  }, call.cfg.policy);
  const resolved = resolveApprovalChain(policy.steps, approversFor(call, costCenter), request.requesterAccountId, {
    allowSamePersonTwice: call.cfg.roles.allowSamePersonTwice === true,
  });
  const blockers = [...policy.violations, ...resolved.violations];
  if (!status.hasBudget) {
    policy.warnings.push({ rule: 'BUDGET', message: `No budget is set for ${costCenter.code} in ${status.period.label}.` });
  }
  const snapshot = {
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
export function policyView(call, snapshot) {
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
