/**
 * Three-way match (spec 8.5, FR-22 to FR-24): approved total vs PO total vs
 * received. Tolerance is in basis points (200 = 2 percent) to keep integer maths.
 */

export const DEFAULT_TOLERANCE_BPS = 200;

export interface MatchLine {
  lineId: unknown;
  orderedQty: number;
  receivedQty: number;
  unitPriceMinor: number;
}

/** One of the three comparisons, with the figures it used. */
export type MatchCheck =
  | { name: 'PO_VS_APPROVED'; passed: boolean; detail: { approvedTotalMinor: number; poTotalMinor: number } }
  | { name: 'QTY_RECEIVED_VS_ORDERED'; passed: boolean; detail: { lines: Omit<MatchLine, 'unitPriceMinor'>[] } }
  | { name: 'VALUE_RECEIVED_VS_PO'; passed: boolean; detail: { poTotalMinor: number; receivedValueMinor: number } };

export interface MatchResult {
  passed: boolean;
  checks: MatchCheck[];
  receivedValueMinor: number;
  variance: { matchVariance: true; checks: MatchCheck[] } | null;
}

/**
 * @param p
 * @param p.approvedTotalMinor total approved by the chain
 * @param p.poTotalMinor total on the purchase order
 * @param p.lines
 * @param [p.toleranceBps]
 */
export function threeWayMatch({ approvedTotalMinor, poTotalMinor, lines, toleranceBps = DEFAULT_TOLERANCE_BPS }: {
  approvedTotalMinor: number;
  poTotalMinor: number;
  lines: readonly MatchLine[];
  toleranceBps?: number;
}): MatchResult {
  const allowance = (base: number) => Math.floor((base * toleranceBps) / 10_000);
  const receivedValueMinor = lines.reduce((s, l) => s + l.receivedQty * l.unitPriceMinor, 0);

  const checks: MatchCheck[] = [
    {
      name: 'PO_VS_APPROVED',
      passed: poTotalMinor <= approvedTotalMinor + allowance(approvedTotalMinor),
      detail: { approvedTotalMinor, poTotalMinor },
    },
    {
      name: 'QTY_RECEIVED_VS_ORDERED', // tolerance 0 on quantity
      passed: lines.every((l) => l.receivedQty === l.orderedQty),
      detail: { lines: lines.map((l) => ({ lineId: l.lineId, orderedQty: l.orderedQty, receivedQty: l.receivedQty })) },
    },
    {
      name: 'VALUE_RECEIVED_VS_PO',
      passed: Math.abs(poTotalMinor - receivedValueMinor) <= allowance(poTotalMinor),
      detail: { poTotalMinor, receivedValueMinor },
    },
  ];
  const passed = checks.every((c) => c.passed);
  return { passed, checks, receivedValueMinor, variance: passed ? null : { matchVariance: true, checks: checks.filter((c) => !c.passed) } };
}

/**
 * Check a receipt against ordered quantity (FR-22): over-receipt is rejected.
 */
export function validateReceipt({ orderedQty, alreadyReceivedQty, newQty }: {
  orderedQty: number;
  alreadyReceivedQty: number;
  newQty: number;
}): { ok: true } | { ok: false; code: string; message: string } {
  if (!Number.isInteger(orderedQty) || orderedQty < 0 || !Number.isInteger(alreadyReceivedQty) || alreadyReceivedQty < 0) {
    return { ok: false, code: 'VALIDATION', message: 'Ordered and already received quantities must be whole numbers.' };
  }
  if (!Number.isInteger(newQty) || newQty < 1) return { ok: false, code: 'VALIDATION', message: 'Quantity must be a whole number of at least 1.' };
  if (alreadyReceivedQty + newQty > orderedQty) {
    return { ok: false, code: 'VALIDATION', message: `Cannot receive ${newQty}: only ${orderedQty - alreadyReceivedQty} left on this line.` };
  }
  return { ok: true };
}
