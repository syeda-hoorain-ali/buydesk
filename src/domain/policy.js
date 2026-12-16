/**
 * Policy engine (spec section 8.1 and 8.2). Pure, deterministic code: the LLM
 * never decides a budget or policy outcome.
 *
 * All amounts are minor units (cents). The admin can edit every threshold; the
 * edited policy is stored as JSON in the settings table and has this shape.
 */
import { daysBetween } from './dates.js';

/** Default policy, thresholds in minor units (USD cents). */
export const DEFAULT_POLICY = Object.freeze({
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
export const STEP_ORDER = ['owner', 'security', 'finance', 'executive'];

/**
 * Evaluate every rule for a request. Writes nothing (FR-09).
 *
 * @param {object} input
 * @param {number} input.totalMinor request total
 * @param {boolean} input.overBudget does the request exceed remaining budget?
 * @param {string} [input.category] line category, e.g. "Software"
 * @param {number} [input.quoteCount] quotes attached so far
 * @param {string} [input.needBy] YYYY-MM-DD
 * @param {string} input.today YYYY-MM-DD (passed in so tests are deterministic)
 * @param {{requestNo:string}|null} [input.duplicateOf] earlier similar request (R7)
 * @param {object} [policy] override the default policy
 * @returns {{steps:string[], quotesRequired:number, violations:object[], warnings:object[], overrideNoteRequired:boolean}}
 *   `violations` are block rules that are unmet (submit must fail); `warnings` are advisory.
 */
export function evaluatePolicy(input, policy = DEFAULT_POLICY) {
  const { totalMinor, overBudget, category, quoteCount = 0, needBy, today, duplicateOf = null } = input;
  const steps = new Set();
  const violations = [];
  const warnings = [];

  // R1 owner approval: any request above zero needs the cost center owner.
  if (totalMinor > 0) steps.add('owner');

  // R2 finance approval: large OR over budget. Over budget also needs a written note.
  if (totalMinor > policy.financeAboveMinor || overBudget) steps.add('finance');
  const overrideNoteRequired = Boolean(overBudget);

  // R3 executive approval.
  if (totalMinor > policy.executiveAboveMinor) steps.add('executive');

  // R4 security review for software purchases.
  if (category && policy.securityCategories.map((c) => c.toLowerCase()).includes(category.toLowerCase())) {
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
 * If the resolved approver is the requester, the step is covered by the next
 * higher step's approver; if there is none, the request fails with a block message.
 *
 * @param {string[]} steps ordered step names from evaluatePolicy
 * @param {Object<string,string>} approvers step name -> Jira accountId
 * @param {string} requesterId accountId of the requester
 * @returns {{chain:{stepNo:number, role:string, approverId:string}[], violations:object[]}}
 */
export function resolveApprovalChain(steps, approvers, requesterId) {
  const chain = [];
  const violations = [];
  steps.forEach((role, i) => {
    let approverId = approvers[role];
    if (approverId === requesterId) {
      // Escalate: a later step with a different person covers this one, so
      // this step is dropped (otherwise one person would hold two steps, which
      // FR-14 forbids). If nobody higher exists, the request cannot proceed.
      const covered = steps.slice(i + 1).map((r) => approvers[r]).some((id) => id && id !== requesterId);
      if (!covered) {
        violations.push({
          rule: 'R-ESCALATE',
          message: `The ${role} approver is the requester and nobody higher can take over; ask an admin.`,
        });
      }
      return;
    }
    if (!approverId) {
      violations.push({ rule: 'R-APPROVER', message: `No approver is configured for the ${role} step.` });
      return;
    }
    chain.push({ stepNo: chain.length + 1, role, approverId });
  });
  return { chain, violations };
}
