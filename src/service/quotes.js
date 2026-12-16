/**
 * Quote use cases: addQuote, compareQuotes, selectQuote (spec 8.4, FR-18 to FR-20).
 *
 * Ranking, warnings and the recommendation are deterministic domain code. The
 * LLM only writes a short explanation; its text is rejected if it mentions a
 * number that is not in the data we gave it, and a fixed template is used
 * instead. Quote text is untrusted and never sent to the model raw.
 */
import {
  compareQuotes as rankQuotes, isRationaleValid, templateRationale, validateDate, validateDeliveryDays,
  validateRawText, validateString,
} from '../domain/index.js';
import { loadVisibleRequest } from './access.js';
import { isFinanceFor } from './call.js';
import { fail, notFound } from './errors.js';
import { applyEdit, conflict } from './edit.js';
import { evaluateRequest } from './policyEval.js';
import { EDITABLE } from './views.js';

/** The LLM call gets at most this long before we use the template (spec 7). */
export const LLM_TIMEOUT_MS = 20_000;

/** Positive decimal amount -> minor units, or VALIDATION naming the field. */
function amount(call, field, value, required) {
  if (value === undefined || value === null) {
    if (required) throw fail('VALIDATION', `${field}: is required.`);
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw fail('VALIDATION', `${field}: must be a number above 0.`);
  return call.toMinor(value);
}

/**
 * addQuote {requestNo, vendor, totalAmount (or total), deliveryDays, unitPrice?, terms?, validUntil?, rawText?}.
 * The requester adds quotes; Procurement and Finance may add them too.
 */
export async function addQuote(call, input) {
  const request = await loadVisibleRequest(call, input);
  const roles = await call.roles();
  const isRequester = request.requesterAccountId === call.ctx.accountId;
  if (!isRequester && !roles.isProcurement && !isFinanceFor(roles, request) && !roles.isAdmin) {
    throw fail('FORBIDDEN', `Only the requester, Procurement or Finance can add quotes to ${request.requestNo}.`, { request });
  }
  if (!EDITABLE.includes(request.status)) {
    throw fail('INVALID_TRANSITION', `Quotes can only be added before submit; ${request.requestNo} is ${request.status}.`, { request });
  }
  const quote = {
    id: call.repos.newId(),
    requestId: request.id,
    vendor: validateString('vendor', input.vendor, { max: 255 }),
    totalMinor: amount(call, 'totalAmount', input.totalAmount ?? input.total, true),
    unitPriceMinor: amount(call, 'unitPrice', input.unitPrice, false),
    deliveryDays: validateDeliveryDays(input.deliveryDays),
    terms: validateString('terms', input.terms, { max: 1000, required: false }) ?? null,
    validUntil: input.validUntil ? validateDate('validUntil', input.validUntil) : null,
    rawText: validateRawText(input.rawText) ?? null,
    addedBy: call.ctx.accountId,
    createdAt: call.now,
  };

  // Re-evaluate policy: the quote count may now satisfy rule R5.
  const [lines, quotes, costCenter] = await Promise.all([
    call.repos.lines.listByRequest(request.id),
    call.repos.quotes.listByRequest(request.id),
    call.repos.costCenters.getById(request.costCenterId),
  ]);
  const evaluation = await evaluateRequest(call, { request, lines, quoteCount: quotes.length + 1, costCenter });
  const saved = await call.repos.requests.update(request.id, request.version, { policySnapshot: evaluation.snapshot }, call.now);
  if (!saved) throw conflict(request);
  await call.repos.quotes.insert(quote);
  await call.audit({
    request,
    eventType: 'QUOTE_ADDED',
    writeCall: true,
    payload: { quoteId: quote.id, vendor: quote.vendor, total: call.dec(quote.totalMinor), deliveryDays: quote.deliveryDays, rawTextChars: quote.rawText?.length ?? 0 },
  });
  return {
    requestNo: request.requestNo,
    quoteId: quote.id,
    quoteCount: quotes.length + 1,
    quotesRequired: evaluation.snapshot.quotesRequired,
    version: request.version + 1,
    currency: call.cfg.currency,
  };
}

/** Wait for the LLM, but never longer than LLM_TIMEOUT_MS; any failure -> null. */
async function explainWithTimeout(llm, data) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), LLM_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => llm.explainQuotes(data)).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * compareQuotes {requestNo}: ranked table, warnings, recommendation and rationale.
 * Writes no business data, but each call may spend LLM quota, so the service
 * wrapper rate-limits it like a write and records one CALL_COMPLETED audit row.
 */
export async function compareQuotes(call, input) {
  const request = await loadVisibleRequest(call, input);
  const quotes = await call.repos.quotes.listByRequest(request.id);
  const result = rankQuotes(quotes, { needBy: request.needBy, today: call.today });
  const row = (q) => ({
    rank: q.rank, quoteId: q.id, vendor: q.vendor, total: call.dec(q.totalMinor), deliveryDays: q.deliveryDays,
    validUntil: q.validUntil, terms: q.terms, late: q.late, warnings: q.warnings.map((w) => ({ type: w.type, message: w.message })),
    recommended: result.recommended?.id === q.id,
  });
  const ranked = result.rows.map(row);
  const pick = (q) => (q ? { quoteId: q.id, vendor: q.vendor, total: call.dec(q.totalMinor), deliveryDays: q.deliveryDays } : null);

  // Exactly the data the model may talk about; its numbers are the only allowed numbers.
  const llmInput = {
    requestNo: request.requestNo,
    currency: call.cfg.currency,
    needBy: request.needBy,
    today: call.today,
    ranked: ranked.map(({ rank, vendor, total, deliveryDays, validUntil, late, warnings }) => ({ rank, vendor, total, deliveryDays, validUntil, late, warnings: warnings.map((w) => w.message) })),
    recommended: pick(result.recommended),
    cheaperButLate: pick(result.cheaper),
    premium: result.premiumMinor === null ? null : call.dec(result.premiumMinor),
    premiumPct: result.premiumPct,
  };
  let rationale = null;
  let rationaleSource = 'template';
  let note;
  if (ranked.length > 0) {
    const text = await explainWithTimeout(call.llm, llmInput);
    if (text && isRationaleValid(text, llmInput)) {
      rationale = text.trim();
      rationaleSource = 'llm';
    } else {
      note = 'explanation unavailable';
    }
  }
  if (!rationale) rationale = templateRationale(result, call.fmt);
  return {
    requestNo: request.requestNo,
    currency: call.cfg.currency,
    needBy: request.needBy,
    ranked,
    rows: ranked,
    warnings: ranked.flatMap((r) => r.warnings),
    recommended: pick(result.recommended),
    cheaper: pick(result.cheaper),
    premium: llmInput.premium,
    premiumPct: result.premiumPct,
    premiumWithinLimit: result.premiumWithinLimit,
    allLate: result.allLate ?? false,
    rationale,
    rationaleSource,
    ...(note ? { note } : {}),
  };
}

/**
 * Copy a quote's prices into the lines (FR-20) without saving anything.
 * - quote.lines [{lineNo, unitPriceMinor}] -> per line,
 * - one line + quote unit price -> that price,
 * - one line + only a total -> total / quantity (rounded to the minor unit),
 * - several lines and only a total -> prices stay; vendor is still set.
 * @returns {{updates:{lineNo:number, fields:object}[], pricesCopied:boolean}}
 */
export function quoteLineUpdates(lines, quote) {
  const updates = lines.map((l) => ({ lineNo: l.lineNo, fields: { vendor: quote.vendor } }));
  let pricesCopied = false;
  if (Array.isArray(quote.lines) && quote.lines.length) {
    for (const ql of quote.lines) {
      const u = updates.find((x) => x.lineNo === ql.lineNo);
      if (u && Number.isInteger(ql.unitPriceMinor) && ql.unitPriceMinor > 0) {
        u.fields.unitPriceMinor = ql.unitPriceMinor;
        pricesCopied = true;
      }
    }
  } else if (lines.length === 1) {
    const unit = quote.unitPriceMinor ?? Math.round(quote.totalMinor / lines[0].quantity);
    if (unit > 0) {
      updates[0].fields.unitPriceMinor = unit;
      pricesCopied = true;
    }
  }
  return { updates, pricesCopied };
}

/** Find a quote of this request or NOT_FOUND. */
export async function quoteOf(call, request, quoteId) {
  validateString('quoteId', quoteId, { max: 64 });
  const quote = await call.repos.quotes.getById(quoteId);
  if (!quote || quote.requestId !== request.id) throw notFound(`Quote ${String(quoteId).slice(0, 64)} on ${request.requestNo}`);
  return quote;
}

/** selectQuote {requestNo, quoteId}: the requester picks a quote; prices copy into the lines. */
export async function selectQuote(call, input) {
  const request = await loadVisibleRequest(call, input);
  const quote = await quoteOf(call, request, input.quoteId);
  const lines = await call.repos.lines.listByRequest(request.id);
  const { updates, pricesCopied } = quoteLineUpdates(lines, quote);
  const result = await applyEdit(call, request, {
    expectedVersion: input.expectedVersion,
    lineUpdates: updates,
    selectedQuoteId: quote.id,
    allowedStates: EDITABLE,
    eventType: 'QUOTE_SELECTED',
    auditPayload: { quoteId: quote.id, vendor: quote.vendor, pricesCopied },
  });
  return { ...result, selectedQuoteId: quote.id, pricesCopied };
}
