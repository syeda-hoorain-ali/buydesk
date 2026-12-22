/**
 * Pure formatting helpers shared by the three BuyDesk UIs.
 *
 * Nothing in this file imports React or Forge, so everything here is unit
 * tested with node:test (see test/frontend/format.test.js).
 */
import type { LozengeProps } from '@forge/react';
import type {
  ActionId,
  ActionSummary,
  BudgetView,
  DashboardCostCenter,
  ErrorLike,
  EventSource,
  MatchView,
  PolicyBoxView,
  RequestStatus,
  RequestStatusView,
} from './types';

/** An amount or quantity as it may arrive: number, numeric text or nothing. */
type NumberLike = number | string | null | undefined;

/**
 * Format a DECIMAL amount (the service always returns decimals in the install
 * currency, never minor units) as a currency string, e.g. "$1,250.00".
 * Falls back to a plain "1250.00 USD" string if Intl rejects the currency.
 *
 * @param amount decimal amount
 * @param [currency] ISO 4217 code, default USD
 * @param [locale] BCP 47 tag; undefined = runtime default
 */
export function formatMoney(amount: NumberLike, currency = 'USD', locale?: string): string {
  if (amount === null || amount === undefined || amount === '' || Number.isNaN(Number(amount))) {
    return '-';
  }
  const value = Number(amount);
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value);
  } catch (e) {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/**
 * Format an ISO date or datetime for display. Date-only strings (YYYY-MM-DD)
 * are shown without a time and without timezone shifting.
 */
export function formatDate(iso: string | null | undefined, locale?: string): string {
  if (!iso) return '-';
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  // A date-only string parsed by Date is UTC midnight; format it in UTC so a
  // viewer west of Greenwich does not see the previous day.
  const d = new Date(dateOnly ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const options: Intl.DateTimeFormatOptions = dateOnly
    ? { dateStyle: 'medium', timeZone: 'UTC' }
    : { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(locale, options).format(d);
  } catch (e) {
    return dateOnly ? iso : d.toISOString();
  }
}

/** Label, colour and glyph of one request state. */
interface StateMeta {
  label: string;
  appearance: LozengeProps['appearance'];
  icon: string;
}

/**
 * State metadata. Status is NEVER conveyed by colour alone (spec 9.5), so each
 * state carries a text glyph that is rendered inside the lozenge label.
 *
 * The type allows any string key, so an unknown state gives undefined and
 * needs a fallback; `satisfies` still checks that no known state is missing.
 */
const STATE_META: Record<string, StateMeta> = {
  DRAFT: { label: 'Draft', appearance: 'default', icon: '✎' },
  PENDING_APPROVAL: { label: 'Pending approval', appearance: 'inprogress', icon: '⏳' },
  CHANGES_REQUESTED: { label: 'Changes requested', appearance: 'moved', icon: '↩' },
  APPROVED: { label: 'Approved', appearance: 'success', icon: '✔' },
  REJECTED: { label: 'Rejected', appearance: 'removed', icon: '✖' },
  ORDERED: { label: 'Ordered', appearance: 'new', icon: '📦' },
  PARTIALLY_RECEIVED: { label: 'Partially received', appearance: 'inprogress', icon: '◐' },
  RECEIVED: { label: 'Received', appearance: 'success', icon: '●' },
  CLOSED: { label: 'Closed', appearance: 'default', icon: '■' },
  CANCELLED: { label: 'Cancelled', appearance: 'default', icon: '⊘' },
} satisfies Record<RequestStatus, StateMeta>;

/**
 * @param state one of the request states
 *   `text` is icon + label, ready for a Lozenge child.
 */
export function stateMeta(state: string): StateMeta & { text: string } {
  const meta = STATE_META[state] || { label: String(state || 'Unknown'), appearance: 'default', icon: '?' };
  return { ...meta, text: `${meta.icon} ${meta.label}` };
}

/** Label and colour of one source badge. */
interface SourceMeta {
  label: string;
  appearance: LozengeProps['appearance'];
}

/** Source badge metadata (spec 9.1: Person (panel), Rovo, MCP, System). */
const SOURCE_META: Record<string, SourceMeta> = {
  panel: { label: 'Person', appearance: 'accent-blue' },
  rovo: { label: 'Rovo', appearance: 'accent-purple' },
  mcp: { label: 'MCP', appearance: 'accent-teal' },
  system: { label: 'System', appearance: 'accent-gray' },
};

/**
 * @param source panel | rovo | mcp | system
 */
export function sourceMeta(source: EventSource): SourceMeta {
  return SOURCE_META[source] || { label: String(source || 'Unknown'), appearance: 'accent-gray' };
}

/** All source options for filter dropdowns. */
export const SOURCE_OPTIONS = Object.keys(SOURCE_META).map((value) => ({
  value,
  label: SOURCE_META[value]!.label, // `!`: value is one of this object's own keys
}));

/** All state options for filter dropdowns. */
export const STATE_OPTIONS = Object.keys(STATE_META).map((value) => ({
  value,
  label: STATE_META[value]!.label, // `!`: value is one of this object's own keys
}));

/**
 * Policy step status -> icon + text (never colour only).
 * @param status done | open | pending | blocked
 */
export function stepStatusText(status: string): string {
  switch (status) {
    case 'done':
    case 'approved':
      return '✔ Approved';
    case 'open':
      return '⏳ Waiting';
    case 'rejected':
      return '✖ Rejected';
    case 'changes_requested':
      return '↩ Changes requested';
    case 'blocked':
      return '⛔ Blocked';
    default:
      return '○ Not started';
  }
}

/** Human title for an approval role code. */
export function roleLabel(role: string): string {
  const labels: Record<string, string> = { owner: 'Cost center owner', finance: 'Finance', executive: 'Executive', security: 'Security' };
  return labels[role] || String(role || '');
}

/**
 * Turn a service error object ({code,message}) or a thrown value into one
 * display string that always includes the machine code (spec 9.4).
 */
export function describeError(err: ErrorLike): { code: string; message: string; text: string } {
  if (!err) return { code: 'UNKNOWN', message: 'Something went wrong.', text: 'Something went wrong. (UNKNOWN)' };
  if (typeof err === 'string') return { code: 'ERROR', message: err, text: `${err} (ERROR)` };
  const code = err.code || 'ERROR';
  const message = err.message || 'Something went wrong.';
  return { code, message, text: `${message} (${code})` };
}

/** True when this error means an admin must finish setup first. */
export function isNotConfigured(err: { code?: string } | null | undefined): boolean {
  return Boolean(err && err.code === 'NOT_CONFIGURED');
}

/**
 * Is a written comment mandatory for this decision? (FR-15 + spec 9.1)
 * Reject and request-changes always need one; approvals need one when the
 * request is over budget (the Finance override note).
 */
export function commentRequired(decision: ActionId, overBudget: boolean | undefined): boolean {
  if (decision === 'reject' || decision === 'request_changes') return true;
  return decision === 'approve' && Boolean(overBudget);
}

/** The request facts a confirm dialog restates. */
export interface ActionInfo {
  requestNo: string;
  total: number;
  currency?: string;
  budget?: Pick<Partial<BudgetView>, 'after' | 'overBudget' | 'amountOver'>;
}

/**
 * Describe what a confirm-modal click will do, restating number, total and
 * effect (spec 9.1). Returns plain strings so the modal just renders them.
 *
 * @param action submit | resubmit | approve | reject | request_changes | create_po | accept_variance | cancel
 */
export function describeAction(action: ActionId, info: ActionInfo): ActionSummary {
  const { requestNo, total, currency = 'USD', budget = {} } = info;
  const money = formatMoney(total, currency);
  const head = `${requestNo} for ${money}`;
  const over = budget.overBudget
    ? `This request is ${formatMoney(budget.amountOver, currency)} over the remaining budget.`
    : null;
  const after = budget.after !== undefined && budget.after !== null
    ? `Budget remaining after this request: ${formatMoney(budget.after, currency)}.`
    : null;
  const compact = (arr: (string | null)[]) => arr.filter((line): line is string => Boolean(line));

  switch (action) {
    case 'submit':
    case 'resubmit':
      return {
        title: action === 'submit' ? `Submit ${requestNo}?` : `Resubmit ${requestNo}?`,
        lines: compact([
          head,
          'Effect: the request moves to Pending approval and the first approver is notified in Jira.',
          after,
          over,
        ]),
        confirmLabel: action === 'submit' ? 'Submit request' : 'Resubmit request',
      };
    case 'approve':
      return {
        title: `Approve ${requestNo}?`,
        lines: compact([
          head,
          'Effect: your approval step is recorded; the next step opens, or the request becomes Approved if yours is the last.',
          over,
        ]),
        confirmLabel: 'Approve',
      };
    case 'reject':
      return {
        title: `Reject ${requestNo}?`,
        lines: compact([head, 'Effect: the request is closed as Rejected and cannot be reopened.']),
        confirmLabel: 'Reject',
      };
    case 'request_changes':
      return {
        title: `Request changes on ${requestNo}?`,
        lines: compact([head, 'Effect: the request returns to the requester, who can edit and resubmit.']),
        confirmLabel: 'Request changes',
      };
    case 'create_po':
      return {
        title: `Create purchase order for ${requestNo}?`,
        lines: compact([head, 'Effect: a purchase order is created and the request moves to Ordered.']),
        confirmLabel: 'Create PO',
      };
    case 'accept_variance':
      return {
        title: `Accept variance on ${requestNo}?`,
        lines: compact([head, 'Effect: the three-way match mismatch is accepted and the request closes.']),
        confirmLabel: 'Accept variance',
      };
    case 'cancel':
      return {
        title: `Cancel ${requestNo}?`,
        lines: compact([head, 'Effect: the request is Cancelled and any committed budget is released.']),
        confirmLabel: 'Cancel request',
      };
    default:
      return { title: `Confirm ${requestNo}`, lines: [head], confirmLabel: 'Confirm' };
  }
}

/**
 * Remove empty values from a filter object so the server only sees filters the
 * user actually set.
 *
 * @param ui raw filter state from the form
 */
export function buildFilters(ui: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  Object.keys(ui || {}).forEach((key) => {
    const v = ui[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') out[key] = String(v).trim();
  });
  return out;
}

/** One bar segment of the budget chart. */
export interface ChartRow {
  costCenter: string;
  series: 'Spent' | 'Committed' | 'Remaining';
  amount: number;
}

/**
 * Build long-form rows for StackBarChart: one row per cost center and series.
 * "Remaining" is clamped at 0 so an overspent centre does not draw a negative bar.
 */
export function chartRows(centers: Omit<DashboardCostCenter, 'budget'>[]): ChartRow[] {
  const rows: ChartRow[] = [];
  (centers || []).forEach((c) => {
    const costCenter = c.name ? `${c.name} (${c.code})` : c.code;
    rows.push({ costCenter, series: 'Spent', amount: Number(c.spent) || 0 });
    rows.push({ costCenter, series: 'Committed', amount: Number(c.committed) || 0 });
    rows.push({ costCenter, series: 'Remaining', amount: Math.max(0, Number(c.remaining) || 0) });
  });
  return rows;
}

/**
 * Parse a user-typed decimal ("1,250.50") into a number, or NaN if invalid.
 */
export function parseAmount(text: string | null | undefined): number {
  if (text === null || text === undefined) return NaN;
  const cleaned = String(text).replace(/[,\s]/g, '');
  if (cleaned === '' || !/^-?\d+(\.\d+)?$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

/**
 * Work out how to show a person attached to a row, tolerating every shape the
 * service may send while it moves to batch-resolved names:
 *   row.<prefix>Name               e.g. approverName, actorName (flat string)
 *   row.<prefix>.displayName/name  e.g. approver: {accountId, displayName}
 *   row.<prefix> as a string       e.g. actor: '5b10...' (an accountId)
 *   row.<prefix>AccountId          e.g. approverAccountId
 * Returns the best name we have and the accountId (so the UI can fall back to
 * the UI Kit <User> component, which resolves the name in the browser).
 *
 * @param row any object holding the person
 * @param prefix 'requester' | 'approver' | 'actor' | ...
 */
export function personOf(row: object | null | undefined, prefix: string): { name: string | null; accountId: string | null } {
  if (!row || typeof row !== 'object') return { name: null, accountId: null };
  // Cast: the field names are built from `prefix`, so read the row as a plain
  // dictionary of unknown values; clean() below accepts only real strings.
  const fields = row as Record<string, unknown>;
  const nested = fields[prefix];
  const obj: { displayName?: unknown; name?: unknown; accountId?: unknown } = nested && typeof nested === 'object' ? nested : {};
  const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const name = clean(fields[`${prefix}Name`]) || clean(obj.displayName) || clean(obj.name);
  const accountId = clean(obj.accountId) || clean(fields[`${prefix}AccountId`]) || (typeof nested === 'string' ? clean(nested) : null);
  return { name, accountId };
}

/**
 * Keep only a real calendar date (YYYY-MM-DD) from a DatePicker, anything
 * else (empty, null, a half-typed or invalid value) becomes '' = "no date".
 * Used for the From/To filters so an empty filter is really empty.
 *
 * @param value what the DatePicker reported
 */
export function dateOrEmpty(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  return Number.isNaN(Date.parse(`${text}T00:00:00Z`)) ? '' : text;
}

/**
 * The individual reasons inside a service error, if it carries any. A refused
 * submit answers VALIDATION with details.violations [{rule, message}], and the
 * dialog lists every one so the person knows exactly what to fix.
 */
export function errorReasons(err: Exclude<ErrorLike, string>): string[] {
  const list = err && err.details && Array.isArray(err.details.violations) ? err.details.violations : [];
  return list.map((v) => (v && typeof v.message === 'string' ? v.message : String(v))).filter(Boolean);
}

/**
 * What the Submit dialog must show BEFORE the person confirms: blocking
 * policy violations (Confirm stays disabled while there are any) and warnings.
 * For drafts the server re-evaluates the policy on every load, so these are
 * current; the server still re-checks on submit.
 *
 * @param status normalised getRequestStatus data
 */
export function submitChecks(status: Pick<RequestStatusView, 'policy'> | null): { blockers: string[]; warnings: string[]; blocked: boolean } {
  const policy: Partial<PolicyBoxView> = (status && status.policy) || {};
  const blockers = (policy.unmet || []).map((u) => u.message || String(u));
  const warnings = (policy.warnings || []).map((w) => w.message || String(w));
  return { blockers, warnings, blocked: blockers.length > 0 };
}

/**
 * Format a quantity of items as a plain whole number with a unit word,
 * e.g. 1 -> "1 unit", 12 -> "12 units". Quantities are NEVER money: the
 * three-way match block used to pass them to formatMoney and showed
 * "US$1.00" for one laptop.
 */
export function formatQuantity(qty: NumberLike): string {
  if (qty === null || qty === undefined || qty === '' || Number.isNaN(Number(qty))) return '-';
  const n = Number(qty);
  // Integer quantities are the normal case; keep any fraction as-is just in case.
  const text = Number.isInteger(n) ? n.toLocaleString('en-US') : String(n);
  return `${text} ${n === 1 ? 'unit' : 'units'}`;
}

/**
 * Display texts for the panel's three-way match block. The service's match
 * view has quantities (`ordered`, `received`) and money values
 * (`orderedValue`, `receivedValue`, `variance`); this keeps them apart.
 */
export function matchTexts(match: Partial<MatchView> | null, currency = 'USD', locale?: string): { quantities: string; orderedValue: string; receivedValue: string; variance: string } {
  const m: Partial<MatchView> = match || {};
  return {
    quantities: `Ordered ${formatQuantity(m.ordered)}, received ${formatQuantity(m.received)}`,
    orderedValue: formatMoney(m.orderedValue, currency, locale),
    receivedValue: formatMoney(m.receivedValue, currency, locale),
    variance: formatMoney(m.variance, currency, locale),
  };
}

/**
 * Label and help text for the panel's "after this request" figure, from the
 * service's budget `effect` (see docs/UI_NEEDS.md, budget view):
 *   pending  -> the request is not counted yet; `after` deducts it
 *   included -> already in spent/committed; `after` equals `remaining`
 *   none     -> rejected/cancelled; no effect is shown (null)
 */
export function budgetEffectText(budget: Pick<BudgetView, 'effect'> | null): { label: string; note: string } | null {
  const effect = (budget && budget.effect) || 'pending';
  if (effect === 'none') return null;
  if (effect === 'included') {
    return { label: 'Remaining (this request included)', note: 'This request is already counted in Spent or Committed.' };
  }
  return { label: 'Remaining after this request', note: 'This request is not counted yet; it is deducted here.' };
}

/**
 * Whether the "add a quote to compare vendors" hint applies: only while the
 * requester can still add quotes (DRAFT or CHANGES_REQUESTED).
 * @param state request state
 */
export function showsQuoteHint(state: RequestStatus): boolean {
  return state === 'DRAFT' || state === 'CHANGES_REQUESTED';
}

/**
 * Status text of one cost center on the dashboard. `remaining` is null when
 * the cost center has no budget at all; the service then treats every request
 * as over budget, so it must never read "Within budget".
 */
export function budgetStatusText(remaining: number | null | undefined): string {
  if (remaining === null || remaining === undefined) return '⚠ No budget set';
  return Number(remaining) < 0 ? '✖ Over budget' : '✔ Within budget';
}
