/**
 * Three-way match (spec 8.5, FR-22 to FR-24): approved total vs PO total vs
 * received. Tolerance is in basis points (200 = 2 percent) to keep integer maths.
 */

export const DEFAULT_TOLERANCE_BPS = 200;

/**
 * @param {object} p
 * @param {number} p.approvedTotalMinor total approved by the chain
 * @param {number} p.poTotalMinor total on the purchase order
 * @param {{lineId:*, orderedQty:number, receivedQty:number, unitPriceMinor:number}[]} p.lines
 * @param {number} [p.toleranceBps]
 * @returns {{passed:boolean, checks:object[], receivedValueMinor:number, variance:object|null}}
 */
export function threeWayMatch({ approvedTotalMinor, poTotalMinor, lines, toleranceBps = DEFAULT_TOLERANCE_BPS }) {
  const allowance = (base) => Math.floor((base * toleranceBps) / 10_000);
  const receivedValueMinor = lines.reduce((s, l) => s + l.receivedQty * l.unitPriceMinor, 0);

  const checks = [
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
 * @returns {{ok:boolean, code?:string, message?:string}}
 */
export function validateReceipt({ orderedQty, alreadyReceivedQty, newQty }) {
  if (!Number.isInteger(orderedQty) || orderedQty < 0 || !Number.isInteger(alreadyReceivedQty) || alreadyReceivedQty < 0) {
    return { ok: false, code: 'VALIDATION', message: 'Ordered and already received quantities must be whole numbers.' };
  }
  if (!Number.isInteger(newQty) || newQty < 1) return { ok: false, code: 'VALIDATION', message: 'Quantity must be a whole number of at least 1.' };
  if (alreadyReceivedQty + newQty > orderedQty) {
    return { ok: false, code: 'VALIDATION', message: `Cannot receive ${newQty}: only ${orderedQty - alreadyReceivedQty} left on this line.` };
  }
  return { ok: true };
}
