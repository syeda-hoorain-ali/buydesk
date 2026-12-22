/**
 * Policy engine (spec section 8.1 and 8.2). Pure, deterministic code: the LLM
 * never decides a budget or policy outcome.
 *
 * All amounts are minor units (cents). The admin can edit every threshold; the
 * edited policy is stored as JSON in the settings table and has this shape.
 */
import { daysBetween } from './dates';

/** Approval roles, in the fixed order their steps run. */
export type ApprovalRole = 'owner' | 'security' | 'finance' | 'executive';

export interface Policy {
  financeAboveMinor: number;
  executiveAboveMinor: number;
  securityCategories: readonly string[];
  quotes: readonly { aboveMinor: number; count: number }[];
  needByWarnDays: number;
  duplicateWindowDays: number;
}

/** A rule that was not met (blocks submit) or an advisory warning. */
export interface PolicyFinding {
  rule: string;
  message: string;
  link?: string;
}

export interface PolicyInput {
  totalMinor: number;
  overBudget: boolean;
  category?: string | null;
  categories?: readonly string[];
  quoteCount?: number;
  needBy?: string | null;
  today: string;
  duplicateOf?: { requestNo: string } | null;
}

export interface PolicyResult {
  steps: ApprovalRole[];
  quotesRequired: number;
  violations: PolicyFinding[];
  warnings: PolicyFinding[];
  overrideNoteRequired: boolean;
}

/** One person assigned to one approval step. */
export interface ChainStep {
  stepNo: number;
  role: ApprovalRole;
  approverId: string;
  selfApproval?: boolean;
}

/** Default policy, thresholds in minor units (USD cents). */
export const DEFAULT_POLICY: Readonly<Policy> = Object.freeze({
  financeAboveMinor: 500_000, // R2: total above 5,000 needs Finance
  executiveAboveMinor: 2_500_000, // R3: total above 25,000 needs Executive
  securityCategories: ['Software', 'SaaS'], // R4
  quotes: [
    { aboveMinor: 1_000_000, count: 3 }, // R5: above 10,000 needs 3 quotes
    { aboveMinor: 200_000, count: 2 }, // R5: above 2,000 needs 2 quotes
  ],
  needByWarnDays: 7, // R6: fewer days than this warns
  duplicateWindowDays: 7, // R7
});

/** Approval steps in the fixed order they run (spec 8.2 step 2). */
export const STEP_ORDER: readonly ApprovalRole[] = ['owner', 'security', 'finance', 'executive'];

/**
 * Evaluate every rule for a request. Writes nothing (FR-09).
 *
 * @param input
 * @param input.totalMinor request total
 * @param input.overBudget does the request exceed remaining budget?
 * @param [input.category] line category, e.g. "Software"
 * @param [input.quoteCount] quotes attached so far
 * @param [input.needBy] YYYY-MM-DD
 * @param input.today YYYY-MM-DD (passed in so tests are deterministic)
 * @param [input.duplicateOf] earlier similar request (R7)
 * @param [policy] override the default policy
 *   `violations` are block rules that are unmet (submit must fail); `warnings` are advisory.
 */
export function evaluatePolicy(input: PolicyInput, customPolicy: Partial<Policy> = {}): PolicyResult {
  // Merge with defaults so an admin policy that sets only some thresholds still works.
  const policy = { ...DEFAULT_POLICY, ...customPolicy };
  const { totalMinor, overBudget, category, quoteCount = 0, needBy, today, duplicateOf = null } = input;
  // A request can have several lines with different categories (R4 checks all of them).
  const categories = [...(input.categories ?? []), ...(category ? [category] : [])];
  const steps = new Set<ApprovalRole>();
  const violations: PolicyFinding[] = [];
  const warnings: PolicyFinding[] = [];

  // A total that is not a whole number above zero can never be approved: block early (FR-04).
  if (!Number.isInteger(totalMinor) || totalMinor <= 0) {
    violations.push({ rule: 'R-TOTAL', message: 'The request total must be above zero.' });
  }

  // R1 owner approval: any request above zero needs the cost center owner.
  if (totalMinor > 0) steps.add('owner');

  // R2 finance approval: large OR over budget. Over budget also needs a written note.
  if (totalMinor > policy.financeAboveMinor || overBudget) steps.add('finance');
  const overrideNoteRequired = Boolean(overBudget);

  // R3 executive approval.
  if (totalMinor > policy.executiveAboveMinor) steps.add('executive');

  // R4 security review for software purchases.
  const securityList = policy.securityCategories.map((c) => c.toLowerCase());
  if (categories.some((c) => securityList.includes(String(c).toLowerCase()))) {
    steps.add('security');
  }

  // R5 quotes: the first matching tier (highest threshold first) decides.
  const tier = [...policy.quotes].sort((a, b) => b.aboveMinor - a.aboveMinor).find((t) => totalMinor > t.aboveMinor);
  const quotesRequired = tier ? tier.count : 0;
  if (quoteCount < quotesRequired) {
    violations.push({
      rule: 'R5',
      message: `This request needs ${quotesRequired} quotes; ${quoteCount} attached.`,
    });
  }

  // R6 need-by date: past blocks, soon warns.
  if (needBy) {
    const daysLeft = daysBetween(today, needBy);
    if (daysLeft < 0) violations.push({ rule: 'R6', message: `The need-by date ${needBy} is in the past.` });
    else if (daysLeft < policy.needByWarnDays) {
      warnings.push({ rule: 'R6', message: `The need-by date is only ${daysLeft} day(s) away.` });
    }
  }

  // R7 duplicate: warn only, never block.
  if (duplicateOf) {
    warnings.push({ rule: 'R7', message: `Looks like a duplicate of ${duplicateOf.requestNo}.`, link: duplicateOf.requestNo });
  }

  return {
    steps: STEP_ORDER.filter((s) => steps.has(s)),
    quotesRequired,
    violations,
    warnings,
    overrideNoteRequired,
  };
}

/**
 * Turn required step names into people (spec 8.2 steps 3 and 4).
 *
 * - A step whose approver is the requester escalates to the next HIGHER
 *   configured approver in STEP_ORDER (owner -> security -> finance -> executive),
 *   even if that role is not otherwise required. If nobody higher exists the
 *   request is blocked with a message to ask an admin.
 * - One person never holds two steps (FR-14): if the same approver appears in
 *   more than one step (adjacent or not, e.g. owner=A, security=B, finance=A)
 *   only their HIGHEST step is kept, unless `allowSamePersonTwice`. Steps are
 *   in ascending seniority (STEP_ORDER), so "highest" means "last".
 *
 * - DEMO MODE (`allowRequesterApproval`, an explicit admin setting for tests
 *   and demos where one person plays every role): when nobody higher can take
 *   over, the step is NOT blocked; it is assigned to the requester and marked
 *   `selfApproval: true` so the service can audit it. Escalation to a
 *   different person is still preferred when one exists.
 *
 * @param steps ordered step names from evaluatePolicy
 * @param approvers step name -> Jira accountId
 * @param requesterId accountId of the requester
 * @param [opts]
 */
export function resolveApprovalChain(
  steps: readonly ApprovalRole[],
  approvers: Partial<Record<ApprovalRole, string | null>>,
  requesterId: string,
  opts: { allowSamePersonTwice?: boolean; allowRequesterApproval?: boolean } = {},
): { chain: ChainStep[]; violations: PolicyFinding[] } {
  const violations: PolicyFinding[] = [];
  const resolved: Omit<ChainStep, 'stepNo'>[] = [];
  for (const role of steps) {
    let approverId = approvers[role];
    if (approverId === requesterId) {
      // Look upward through every later role in the fixed order, not just required ones.
      const higher = STEP_ORDER.slice(STEP_ORDER.indexOf(role) + 1)
        .map((r) => approvers[r])
        .find((id) => id && id !== requesterId);
      if (!higher && opts.allowRequesterApproval) {
        // Demo mode: keep the requester on this step instead of blocking.
        resolved.push({ role, approverId, selfApproval: true });
        continue;
      }
      if (!higher) {
        violations.push({
          rule: 'R-ESCALATE',
          message: `The ${role} approver is the requester and nobody higher can take over; ask an admin.`,
        });
        continue;
      }
      approverId = higher;
    }
    if (!approverId) {
      violations.push({ rule: 'R-APPROVER', message: `No approver is configured for the ${role} step.` });
      continue;
    }
    resolved.push({ role, approverId });
  }
  // De-duplicate people: keep a step only if the same person does not hold a later
  // (more senior) step. With allowSamePersonTwice the admin opted out of this rule.
  const deduped = opts.allowSamePersonTwice
    ? resolved
    : resolved.filter((r, i) => !resolved.slice(i + 1).some((later) => later.approverId === r.approverId));
  return { chain: deduped.map((r, i) => ({ stepNo: i + 1, ...r })), violations };
}
