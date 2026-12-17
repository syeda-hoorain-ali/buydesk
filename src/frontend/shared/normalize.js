/**
 * Defensive normalisation of resolver payloads. The UI tolerates missing
 * optional fields (empty arrays, null budget) so a partial response renders an
 * empty state instead of crashing. The expected shapes are documented in
 * docs/UI_NEEDS.md.
 */

/**
 * @param {any} data getRequestStatus data
 * @returns {{request:object, budget:object, policy:{steps:object[],unmet:object[],warnings:object[]}, lines:object[], quotes:object[], approvals:object[], match:object|null, activity:object[], currency:string, viewer:object|null}}
 */
export function normalizeStatus(data) {
  const d = data || {};
  const request = d.request || {};
  const policy = d.policy || {};
  return {
    request: {
      ...request,
      lines: request.lines || d.lines || [],
      quotes: request.quotes || d.quotes || [],
    },
    lines: request.lines || d.lines || [],
    quotes: request.quotes || d.quotes || [],
    budget: d.budget || {},
    policy: {
      steps: policy.steps || [],
      unmet: policy.unmet || policy.violations || [],
      warnings: policy.warnings || [],
    },
    approvals: d.approvals || [],
    match: d.match || null,
    activity: (d.activity || []).slice(0, 10),
    currency: d.currency || request.currency || 'USD',
    viewer: d.viewer || null,
    // True while an admin has demo mode on (segregation-of-duties checks relaxed).
    demoMode: d.demoMode === true,
  };
}

/**
 * Sort approvals by step number so the trail always reads in order.
 * @param {{step?:number}[]} approvals
 */
export function sortApprovals(approvals) {
  return [...(approvals || [])].sort((a, b) => (a.step || 0) - (b.step || 0));
}

/**
 * Outstanding quantity per line for the receipt form.
 * @param {{ordered?:number,quantity?:number,received?:number}} line
 */
export function outstandingQty(line) {
  const ordered = Number(line.ordered !== undefined ? line.ordered : line.quantity) || 0;
  return Math.max(0, ordered - (Number(line.received) || 0));
}
