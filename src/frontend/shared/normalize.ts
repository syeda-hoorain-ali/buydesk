/**
 * Defensive normalisation of resolver payloads. The UI tolerates missing
 * optional fields (empty arrays, null budget) so a partial response renders an
 * empty state instead of crashing. The expected shapes are documented in
 * docs/UI_NEEDS.md.
 */
import type { RequestDetail, RequestStatusResponse, RequestStatusView } from './types';

/**
 * @param data getRequestStatus data
 */
export function normalizeStatus(data: RequestStatusResponse | null | undefined): RequestStatusView {
  const d: RequestStatusResponse = data || {};
  const request: NonNullable<RequestStatusResponse['request']> = d.request || {};
  const policy: NonNullable<RequestStatusResponse['policy']> = d.policy || {};
  return {
    // Cast: a successful answer always carries the request's own fields
    // (requestNo, state, ...); only the lists get a fallback here.
    request: {
      ...request,
      lines: request.lines || d.lines || [],
      quotes: request.quotes || d.quotes || [],
    } as RequestDetail,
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
 */
export function sortApprovals<T extends { step?: number }>(approvals: readonly T[] | null | undefined): T[] {
  return [...(approvals || [])].sort((a, b) => (a.step || 0) - (b.step || 0));
}

/**
 * Outstanding quantity per line for the receipt form.
 */
export function outstandingQty(line: { ordered?: number; quantity?: number; received?: number }): number {
  const ordered = Number(line.ordered !== undefined ? line.ordered : line.quantity) || 0;
  return Math.max(0, ordered - (Number(line.received) || 0));
}
