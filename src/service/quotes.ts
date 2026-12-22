/**
 * Quote use cases: addQuote, compareQuotes, selectQuote (spec 8.4, FR-18 to FR-20).
 *
 * Ranking, warnings and the recommendation are deterministic domain code. The
 * LLM only writes a short explanation; its text is rejected if it mentions a
 * number that is not in the data we gave it, and a fixed template is used
 * instead. Quote text is untrusted and never sent to the model raw.
 */
import {
  compareQuotes as rankQuotes, differencesFromRecommended, rationaleProblem, templateRationale, validateDate, validateDeliveryDays,
  validateRawText, validateString,
} from '../domain/index';
import type { QuoteWarning, RankedQuote } from '../domain/index';
import type { Quote, RequestLine } from '../db/types';
import { loadVisibleRequest } from './access';
import type { RequestInput } from './access';
import { isFinanceFor } from './call';
import type { Call } from './call';
import { fail, notFound } from './errors';
import type { RequestRef } from './errors';
import { applyEdit, conflict } from './edit';
import type { EditResult, LineUpdate } from './edit';
import { evaluateRequest } from './policyEval';
import type { LlmPort } from './ports';
import { EDITABLE } from './views';

export interface AddQuoteInput extends RequestInput {
  vendor?: unknown;
  totalAmount?: unknown;
  /** Accepted instead of totalAmount. */
  total?: unknown;
  deliveryDays?: unknown;
  unitPrice?: unknown;
  terms?: unknown;
  validUntil?: unknown;
  rawText?: unknown;
}

export interface SelectQuoteInput extends RequestInput {
  quoteId?: unknown;
  expectedVersion?: unknown;
}

/** addQuote */
export interface AddQuoteView {
  requestNo: string;
  quoteId: string;
  quoteCount: number;
  quotesRequired: number;
  version: number;
  currency: string;
}

/** One row of the ranked quote table (decimal amounts). */
export interface RankedQuoteView {
  rank: number;
  quoteId: string;
  vendor: string;
  total: number;
  deliveryDays: number;
  validUntil: string | null;
  terms: string;
  late: boolean;
  warnings: Pick<QuoteWarning, 'type' | 'message'>[];
  recommended: boolean;
}

/** The recommended quote or its cheaper alternative. */
export interface QuotePick {
  quoteId: string;
  vendor: string;
  total: number;
  deliveryDays: number;
}

/** compareQuotes; `rows` is the same list as `ranked`. */
export interface CompareQuotesView {
  requestNo: string;
  currency: string;
  needBy: string | null;
  ranked: RankedQuoteView[];
  rows: RankedQuoteView[];
  warnings: RankedQuoteView['warnings'];
  recommended: QuotePick | null;
  cheaper: QuotePick | null;
  premium: number | null;
  premiumPct: number | null;
  premiumWithinLimit: boolean;
  allLate: boolean;
  rationale: string;
  rationaleSource: 'llm' | 'template';
  note?: string;
}

/** selectQuote */
export interface SelectQuoteView extends EditResult {
  selectedQuoteId: string;
  pricesCopied: boolean;
}

/** The LLM call gets at most this long before we use the template (spec 7). */
export const LLM_TIMEOUT_MS = 20_000;

/** Positive decimal amount -> minor units, or VALIDATION naming the field. */
function amount(call: Call, field: string, value: unknown, required: true): number;
function amount(call: Call, field: string, value: unknown, required: boolean): number | null;
function amount(call: Call, field: string, value: unknown, required: boolean): number | null {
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
export async function addQuote(call: Call, input: AddQuoteInput): Promise<AddQuoteView> {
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
  // Cost centers in use are only deactivated, never deleted, so the row always exists.
  const evaluation = await evaluateRequest(call, { request, lines, quoteCount: quotes.length + 1, costCenter: costCenter! });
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
async function explainWithTimeout(llm: LlmPort, data: object): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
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
export async function compareQuotes(call: Call, input: RequestInput): Promise<CompareQuotesView> {
  const request = await loadVisibleRequest(call, input);
  const quotes = await call.repos.quotes.listByRequest(request.id);
  const result = rankQuotes(quotes, { needBy: request.needBy, today: call.today });
  const row = (q: RankedQuote<Quote>): RankedQuoteView => ({
    rank: q.rank, quoteId: q.id, vendor: q.vendor, total: call.dec(q.totalMinor), deliveryDays: q.deliveryDays,
    validUntil: q.validUntil, terms: q.terms, late: q.late, warnings: q.warnings.map((w) => ({ type: w.type, message: w.message })),
    recommended: result.recommended?.id === q.id,
  });
  const ranked = result.rows.map(row);
  const pick = (q: Quote | null): QuotePick | null => (q ? { quoteId: q.id, vendor: q.vendor, total: call.dec(q.totalMinor), deliveryDays: q.deliveryDays } : null);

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
    quoteCount: ranked.length,
    comparedWithRecommended: differencesFromRecommended(result).map(({ priceDifferenceMinor, ...d }) => ({ ...d, priceDifference: call.dec(priceDifferenceMinor) })),
  };
  let rationale: string | null = null;
  let rationaleSource: CompareQuotesView['rationaleSource'] = 'template';
  let note: string | undefined;
  if (ranked.length > 0) {
    const text = await explainWithTimeout(call.llm, llmInput);
    const problem = rationaleProblem(text, llmInput);
    if (text && !problem) {
      rationale = text.trim();
      rationaleSource = 'llm';
    } else {
      note = 'explanation unavailable';
      // Say why, or a model that is always rejected looks just like one that never answers.
      console.warn('BuyDesk: quote explanation not used:', problem);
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
 */
export function quoteLineUpdates(lines: readonly RequestLine[], quote: Quote): { updates: LineUpdate[]; pricesCopied: boolean } {
  const updates: LineUpdate[] = lines.map((l) => ({ lineNo: l.lineNo, fields: { vendor: quote.vendor } }));
  let pricesCopied = false;
  if (Array.isArray(quote.lines) && quote.lines.length) {
    for (const ql of quote.lines as { lineNo?: unknown; unitPriceMinor?: unknown }[]) { // stored JSON, checked below
      const u = updates.find((x) => x.lineNo === ql.lineNo);
      if (u && typeof ql.unitPriceMinor === 'number' && Number.isInteger(ql.unitPriceMinor) && ql.unitPriceMinor > 0) {
        u.fields.unitPriceMinor = ql.unitPriceMinor;
        pricesCopied = true;
      }
    }
  } else if (lines.length === 1) {
    // There is exactly one line here, and `updates` has one entry per line, so [0] exists in both.
    const unit = quote.unitPriceMinor ?? Math.round(quote.totalMinor / lines[0]!.quantity);
    if (unit > 0) {
      updates[0]!.fields.unitPriceMinor = unit;
      pricesCopied = true;
    }
  }
  return { updates, pricesCopied };
}

/** Find a quote of this request or NOT_FOUND. */
export async function quoteOf(call: Call, request: RequestRef, quoteId: unknown): Promise<Quote> {
  validateString('quoteId', quoteId, { max: 64 });
  const quote = await call.repos.quotes.getById(quoteId as string); // validateString throws for anything but a string
  if (!quote || quote.requestId !== request.id) throw notFound(`Quote ${String(quoteId).slice(0, 64)} on ${request.requestNo}`);
  return quote;
}

/** selectQuote {requestNo, quoteId}: the requester picks a quote; prices copy into the lines. */
export async function selectQuote(call: Call, input: SelectQuoteInput): Promise<SelectQuoteView> {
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
