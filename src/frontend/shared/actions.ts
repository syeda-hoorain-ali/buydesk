/**
 * Maps a UI action id to the exact service method + payload to invoke.
 * Pure so it is unit tested. Identity is never in the payload: the resolver
 * takes the caller from the Forge context (architecture contract).
 */
import { parseAmount } from './format';
import type { ActionId, RequestStatus, ServiceError, ServiceName, ServicePayload, ServiceResult } from './types';

/** The {ok, data, error} envelope before anything about it has been checked. */
interface RawEnvelope {
  ok?: unknown;
  data?: unknown;
  error?: ServiceError;
}

/**
 * Normalise whatever invoke() returned into {ok:true,data} | {ok:false,error}.
 * Resolvers should already return that shape, but a thrown bridge error or an
 * undefined result must not crash the UI.
 *
 * @param raw value resolved by invoke()
 */
export function toResult(raw: unknown): ServiceResult<unknown> {
  // Cast: TypeScript cannot look inside `unknown`; every field is checked below.
  const envelope = raw as RawEnvelope | null | undefined;
  if (envelope && typeof envelope === 'object' && typeof envelope.ok === 'boolean') {
    if (envelope.ok) return { ok: true, data: envelope.data };
    return { ok: false, error: envelope.error || { code: 'ERROR', message: 'Request failed.' } };
  }
  if (raw === undefined || raw === null) {
    return { ok: false, error: { code: 'EMPTY_RESPONSE', message: 'The server returned no data.' } };
  }
  return { ok: true, data: raw };
}

/**
 * Cancelling a request that was already approved or ordered is a Finance/admin
 * decision and the service requires a written reason for it (spec 11.1).
 * A requester withdrawing their own request before approval needs no reason.
 *
 * @param state current request state
 * @returns true when the cancel dialog must ask for a reason
 */
export function cancelNeedsReason(state: RequestStatus): boolean {
  return state === 'APPROVED' || state === 'ORDERED';
}

/** What the dialogs collect on top of the action itself. */
export interface ActionExtra {
  comment?: string;
  selectedQuoteId?: string | null;
  lineNo?: number;
  quantity?: number;
}

/**
 * @param action action id from buttons.ts
 * @param requestNo e.g. BD-0001
 * @param [extra]
 *   For `cancel`, `comment` is the cancellation reason and is sent as `reason`.
 */
export function buildActionCall(action: ActionId, requestNo: string, extra: ActionExtra = {}): { method: ServiceName; payload: ServicePayload } {
  const comment = (extra.comment || '').trim();
  switch (action) {
    case 'submit':
    case 'resubmit': {
      const payload: ServicePayload = { requestNo, confirm: true };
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
      const payload: ServicePayload = { requestNo, confirm: true };
      if (comment) payload.reason = comment;
      return { method: 'cancelRequest', payload };
    }
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

/** The add-quote form fields that are validated, as typed. */
export interface QuoteForm {
  vendor: string;
  total: string;
  deliveryDays: string;
}

/**
 * Validate the add-quote form. Returns a map of field -> message (empty = valid).
 */
export function validateQuote(f: QuoteForm): Partial<Record<keyof QuoteForm, string>> {
  const errors: Partial<Record<keyof QuoteForm, string>> = {};
  if (!String(f.vendor || '').trim()) errors.vendor = 'Vendor is required.';
  const total = Number(String(f.total || '').replace(/,/g, ''));
  if (!(total > 0)) errors.total = 'Enter a total above 0.';
  const days = Number(f.deliveryDays);
  if (!Number.isInteger(days) || days < 0) errors.deliveryDays = 'Enter whole delivery days (0 or more).';
  return errors;
}

/**
 * Validate a receipt entry against what is still outstanding on the line.
 * @param outstanding ordered minus already received
 */
export function validateReceipt(f: { quantity: string }, outstanding: number): string | null {
  const q = Number(f.quantity);
  if (!Number.isInteger(q) || q < 1) return 'Enter a whole quantity of at least 1.';
  if (q > outstanding) return `Only ${outstanding} still outstanding on this line.`;
  return null;
}

/** The Edit dialog's form: everything is text, as typed. */
export interface EditForm {
  title: string;
  needBy: string;
  justification: string;
}
export interface EditLineForm {
  lineNo: number;
  quantity: string;
  unitPrice: string;
  vendor: string;
}

/**
 * Check the Edit dialog before saving, for fast feedback; the server checks again.
 * @param hadNeedBy the request has a need-by date now (it may be changed, not removed)
 * @returns the problem, or null when the form can be saved
 */
export function validateEdit(form: EditForm, lines: readonly EditLineForm[], hadNeedBy: boolean): string | null {
  if (hadNeedBy && !form.needBy) return 'A need-by date is required.';
  const badLine = lines.some((l) => !Number.isInteger(Number(l.quantity)) || Number(l.quantity) < 1 || !(parseAmount(l.unitPrice) >= 0));
  return badLine ? 'Each line needs a whole quantity of at least 1 and a unit price of 0 or more.' : null;
}

/**
 * The `fields` of updateRequest. A cleared vendor is sent as '' (the server
 * stores "no vendor"). Sending undefined instead would drop the key from the
 * JSON, and the server would silently keep the old vendor.
 */
export function buildEditFields(form: EditForm, lines: readonly EditLineForm[]) {
  return {
    title: form.title.trim(),
    needBy: form.needBy || undefined,
    justification: form.justification.trim(),
    lines: lines.map((l) => ({
      lineNo: l.lineNo,
      quantity: Number(l.quantity),
      unitPrice: parseAmount(l.unitPrice),
      vendor: l.vendor.trim(),
    })),
  };
}
