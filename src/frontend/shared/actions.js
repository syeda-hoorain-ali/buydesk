/**
 * Maps a UI action id to the exact service method + payload to invoke.
 * Pure so it is unit tested. Identity is never in the payload: the resolver
 * takes the caller from the Forge context (architecture contract).
 */

/**
 * Normalise whatever invoke() returned into {ok:true,data} | {ok:false,error}.
 * Resolvers should already return that shape, but a thrown bridge error or an
 * undefined result must not crash the UI.
 *
 * @param {any} raw value resolved by invoke()
 * @returns {{ok:true,data:any}|{ok:false,error:{code:string,message:string}}}
 */
export function toResult(raw) {
  if (raw && typeof raw === 'object' && typeof raw.ok === 'boolean') {
    if (raw.ok) return { ok: true, data: raw.data };
    return { ok: false, error: raw.error || { code: 'ERROR', message: 'Request failed.' } };
  }
  if (raw === undefined || raw === null) {
    return { ok: false, error: { code: 'EMPTY_RESPONSE', message: 'The server returned no data.' } };
  }
  return { ok: true, data: raw };
}

/**
 * Cancelling a request that was already approved or ordered is a Finance/admin
 * decision and the service requires a written reason for it (spec 11.1).
 * Draft cancellations (the requester withdrawing) need no reason.
 *
 * @param {string} state current request state
 * @returns {boolean} true when the cancel dialog must ask for a reason
 */
export function cancelNeedsReason(state) {
  return state === 'APPROVED' || state === 'ORDERED';
}

/**
 * @param {string} action action id from buttons.js
 * @param {string} requestNo e.g. BD-0001
 * @param {{comment?:string, selectedQuoteId?:string, lineNo?:number, quantity?:number}} [extra]
 *   For `cancel`, `comment` is the cancellation reason and is sent as `reason`.
 * @returns {{method:string, payload:object}}
 */
export function buildActionCall(action, requestNo, extra = {}) {
  const comment = (extra.comment || '').trim();
  switch (action) {
    case 'submit':
    case 'resubmit': {
      const payload = { requestNo, confirm: true };
      if (extra.selectedQuoteId) payload.selectedQuoteId = extra.selectedQuoteId;
      return { method: 'submitRequest', payload };
    }
    case 'approve':
    case 'reject':
    case 'request_changes':
      return { method: 'decideRequest', payload: { requestNo, decision: action, comment, confirm: true } };
    case 'create_po':
      return { method: 'createPurchaseOrder', payload: { requestNo, confirm: true } };
    case 'record_receipt':
      return { method: 'recordReceipt', payload: { requestNo, lineNo: extra.lineNo, quantity: extra.quantity } };
    case 'accept_variance':
      return { method: 'acceptVariance', payload: { requestNo, comment } };
    case 'cancel': {
      // The service names the cancel comment "reason"; only send it when given.
      const payload = { requestNo, confirm: true };
      if (comment) payload.reason = comment;
      return { method: 'cancelRequest', payload };
    }
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

/**
 * Validate the add-quote form. Returns a map of field -> message (empty = valid).
 * @param {{vendor:string,total:string,deliveryDays:string,validUntil?:string}} f
 */
export function validateQuote(f) {
  const errors = {};
  if (!String(f.vendor || '').trim()) errors.vendor = 'Vendor is required.';
  const total = Number(String(f.total || '').replace(/,/g, ''));
  if (!(total > 0)) errors.total = 'Enter a total above 0.';
  const days = Number(f.deliveryDays);
  if (!Number.isInteger(days) || days < 0) errors.deliveryDays = 'Enter whole delivery days (0 or more).';
  return errors;
}

/**
 * Validate a receipt entry against what is still outstanding on the line.
 * @param {{quantity:string}} f
 * @param {number} outstanding ordered minus already received
 */
export function validateReceipt(f, outstanding) {
  const q = Number(f.quantity);
  if (!Number.isInteger(q) || q < 1) return 'Enter a whole quantity of at least 1.';
  if (q > outstanding) return `Only ${outstanding} still outstanding on this line.`;
  return null;
}
