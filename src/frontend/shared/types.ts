/**
 * Types of everything the three BuyDesk UIs read from and send to the
 * resolvers. The shapes follow docs/UI_NEEDS.md.
 *
 * They are written down here on purpose instead of being imported from
 * src/service: the UI bundles must never depend on backend code. Type-only
 * imports from the pure domain layer are fine, they disappear when compiled.
 *
 * Money is always a DECIMAL number in the install currency (never minor
 * units). `null` means the server knows there is no value; an optional field
 * (`?`) may be missing altogether.
 */
import type { ApprovalRole, RequestStatus } from '../../domain/index';

export type { ApprovalRole, RequestStatus };

/* ---------------------------------------------------------------------------
 * Results and errors
 * ------------------------------------------------------------------------- */

/** One policy finding: a rule that is not met, or an advisory warning. */
export interface Finding {
  rule?: string;
  message: string;
}

/** The error half of every service answer. */
export interface ServiceError {
  /** Machine code such as NOT_FOUND, VALIDATION or NOT_CONFIGURED. */
  code: string;
  message: string;
  /** A refused submit lists every unmet policy rule here. */
  details?: { violations?: Partial<Finding>[] };
}

/** What every resolver call resolves to; check `ok` before reading `data`. */
export type ServiceResult<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

/** Anything describeError() can turn into a text, including thrown Errors. */
export type ErrorLike = Partial<ServiceError> | string | null | undefined;

/* ---------------------------------------------------------------------------
 * People
 * ------------------------------------------------------------------------- */

/** A Jira user; displayName is null when Jira does not know the account. */
export interface PersonRef {
  accountId: string;
  displayName?: string | null;
}

/** whoAmI */
export interface WhoAmI {
  accountId: string;
  isAdmin: boolean;
}

/** What the viewer is relative to ONE request; decides which buttons show. */
export interface ViewerFlags {
  isRequester: boolean;
  isOpenStepApprover: boolean;
  isProcurement: boolean;
  isFinance: boolean;
  isAdmin: boolean;
}

/* ---------------------------------------------------------------------------
 * Issue panel: getRequestStatus
 * ------------------------------------------------------------------------- */

/** Where an event or request came from: panel, rovo, mcp or system. */
export type EventSource = string;

export interface RequestLine {
  lineNo: number;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal?: number;
  vendor?: string | null;
  category?: string | null;
  /** Only present once a purchase order exists. */
  ordered?: number;
  received?: number;
}

export interface Quote {
  id: string;
  vendor: string;
  total: number;
  deliveryDays?: number | null;
  validUntil?: string | null;
  terms?: string | null;
}

/** The request itself, as the panel shows it. */
export interface RequestDetail {
  requestNo: string;
  issueKey?: string | null;
  title: string;
  state: RequestStatus;
  /** Sent back as expectedVersion so two people cannot overwrite each other. */
  version: number;
  total: number;
  needBy?: string | null;
  justification?: string | null;
  costCenter?: string | null;
  requester?: PersonRef;
  selectedQuoteId?: string | null;
  lines: RequestLine[];
  quotes: Quote[];
}

/** Budget figures of the request's cost center plus the request's own effect. */
export interface BudgetView {
  period: string;
  /** null when no budget was ever set for the cost center. */
  budget: number | null;
  spent: number;
  committed: number;
  remaining: number | null;
  /** How the request relates to the figures; see budgetEffectText(). */
  effect?: 'pending' | 'included' | 'none';
  after?: number | null;
  overBudget?: boolean;
  amountOver?: number | null;
}

/** One required approval step in the policy box. */
export interface PolicyStep {
  role: ApprovalRole;
  label?: string;
  status: string;
}

export interface PolicyBoxView {
  steps: PolicyStep[];
  unmet: Finding[];
  warnings: Finding[];
}

/** One row of the approval trail. */
export interface ApprovalStep {
  step: number;
  role: ApprovalRole;
  roleLabel?: string;
  status: string;
  decidedAt?: string | null;
  comment?: string | null;
  approver?: PersonRef;
  approverName?: string | null;
  /** True when only demo mode allowed this decision. */
  demoMode?: boolean;
}

/** Three-way match: `ordered`/`received` are unit counts, the rest is money. */
export interface MatchView {
  ordered: number;
  received: number;
  orderedValue: number;
  receivedValue: number;
  variance: number;
  passed: boolean | null;
  accepted: boolean | null;
  flags?: { message: string }[];
}

/** One audit event in the activity list. */
export interface ActivityEvent {
  at: string;
  source: EventSource;
  /** Jira accountId, or 'system'. */
  actor?: string | null;
  actorName?: string | null;
  summary?: string;
  /** Tolerated older name of `summary`. */
  event?: string;
  demoMode?: boolean;
}

/**
 * getRequestStatus as it arrives. Everything is optional because the UI must
 * survive a partial answer; normalizeStatus() turns it into RequestStatusView.
 */
export interface RequestStatusResponse {
  currency?: string;
  demoMode?: boolean;
  request?: Partial<RequestDetail> & { currency?: string };
  /** Tolerated older position of the lines and quotes (now inside `request`). */
  lines?: RequestLine[];
  quotes?: Quote[];
  budget?: BudgetView | null;
  policy?: Partial<PolicyBoxView> & { violations?: Finding[] };
  approvals?: ApprovalStep[];
  match?: MatchView | null;
  activity?: ActivityEvent[];
  viewer?: ViewerView | null;
}

/** The server's viewer block; a missing flag is derived by deriveViewer(). */
export type ViewerView = Partial<ViewerFlags> & { accountId?: string };

/** getRequestStatus after normalizeStatus(): lists are always there. */
export interface RequestStatusView {
  request: RequestDetail;
  lines: RequestLine[];
  quotes: Quote[];
  /** Empty object when there is no budget information. */
  budget: Partial<BudgetView>;
  policy: PolicyBoxView;
  approvals: ApprovalStep[];
  match: MatchView | null;
  activity: ActivityEvent[];
  currency: string;
  viewer: ViewerView | null;
  demoMode: boolean;
}

/** compareQuotes */
export interface QuoteComparison {
  ranked?: {
    rank?: number;
    vendor: string;
    total: number;
    deliveryDays?: number | null;
    warnings?: { message: string }[];
  }[];
  rationale?: string;
}

/* ---------------------------------------------------------------------------
 * Actions (buttons)
 * ------------------------------------------------------------------------- */

/** Every action a button can start (see buttons.ts). */
export type ActionId =
  | 'edit'
  | 'add_quote'
  | 'submit'
  | 'cancel'
  | 'approve'
  | 'reject'
  | 'request_changes'
  | 'resubmit'
  | 'create_po'
  | 'record_receipt'
  | 'accept_variance';

/** What a confirm dialog says before the call is sent. */
export interface ActionSummary {
  title: string;
  lines: string[];
  confirmLabel: string;
}

/* ---------------------------------------------------------------------------
 * Global page
 * ------------------------------------------------------------------------- */

/** One cost center's budget bar on the dashboard. */
export interface DashboardCostCenter {
  code: string;
  name?: string;
  budget: number | null;
  spent: number;
  committed: number;
  remaining: number | null;
}

/** An approval that has waited longer than the reminder threshold. */
export interface WaitingApproval {
  requestNo: string;
  issueKey?: string | null;
  title: string;
  approver?: PersonRef;
  approverName?: string | null;
  hoursWaiting: number;
}

/** getDashboard */
export interface DashboardView {
  currency: string;
  costCenters: DashboardCostCenter[];
  byState: { state: RequestStatus; count: number; total: number }[];
  waitingLong: WaitingApproval[];
}

/** One row of the Requests tab. */
export interface RequestListItem {
  requestNo: string;
  issueKey?: string | null;
  title: string;
  state: RequestStatus;
  total: number;
  costCenter?: string | null;
  requester?: PersonRef;
  createdAt?: string | null;
  source: EventSource;
}

/** listRequests */
export interface RequestList {
  currency: string;
  requests: RequestListItem[];
}

/** One open approval step the viewer can decide. */
export interface MyApproval {
  requestNo: string;
  issueKey?: string | null;
  title: string;
  requester?: PersonRef;
  total: number;
  since: string | null;
  overBudget: boolean;
  amountOver?: number | null;
  remainingAfter?: number | null;
}

/** listMyApprovals */
export interface MyApprovals {
  currency: string;
  approvals: MyApproval[];
}

/* ---------------------------------------------------------------------------
 * Admin page
 * ------------------------------------------------------------------------- */

/** The five setup steps, in tab order. */
export type SetupStep = 'project' | 'currency' | 'costCenters' | 'policy' | 'roles';

/** Which setup steps are done; a missing step counts as not done. */
export type SetupSteps = Partial<Record<SetupStep, boolean>>;

/** getSetupStatus */
export interface SetupStatus {
  steps: SetupSteps;
  complete: boolean;
}

export type PeriodType = 'quarter' | 'month';

export interface ProjectSettings {
  projectKey: string;
  workType: string;
}

export interface CurrencySettings {
  code: string;
  periodType: PeriodType;
  firstPeriod: string | null;
}

export interface CostCenterSettings {
  code: string;
  name: string;
  ownerAccountId: string | null;
  financeAccountId: string | null;
  groups: string[];
  budget: number | null;
  /** Label of the period `budget` belongs to, e.g. 2026-Q4. */
  period?: string;
  /** Never sent by the server; only the admin form's own rows carry it. */
  saved?: boolean;
}

export interface PolicySettings {
  financeAbove: number;
  executiveAbove: number;
  securityCategories: string[];
  twoQuotesAbove: number;
  threeQuotesAbove: number;
  needByWarnDays: number;
  duplicateWindowDays: number;
}

export interface RoleSettings {
  procurementGroup: string | null;
  financeGroup: string | null;
  defaultFinanceAccountId: string | null;
  securityAccountId: string | null;
  executiveAccountId: string | null;
  reminderHours: number;
  matchTolerancePct: number;
}

/** The part of getSettings only admins receive; null = step never saved. */
export interface AdminSettings {
  project: ProjectSettings | null;
  currency: CurrencySettings | null;
  costCenters: CostCenterSettings[];
  policy: PolicySettings;
  roles: RoleSettings;
}

/** getSettings */
export interface SettingsView {
  periodType: PeriodType;
  /** Label of the current budget period, e.g. 2026-Q4 or 2026-12. */
  period: string;
  demoMode: boolean;
  mcpEndpoint: string;
  /** Missing when the server cannot tell. */
  rovoEnabled?: boolean;
  settings?: AdminSettings;
}

/** checkPolicy: what a hypothetical amount would require. */
export interface PolicyPreview {
  steps?: (string | { role: ApprovalRole; label?: string })[];
  quotesRequired?: number;
  overrideNoteRequired?: boolean;
  violations?: Finding[];
  warnings?: Finding[];
}

/** The parts of seedDemoData's answer the admin page reads. */
export interface SeedResult {
  /** True when one account plays every demo role. */
  singleAccount: boolean;
  message?: string;
}

/* ---------------------------------------------------------------------------
 * Admin form state: raw text exactly as typed ('' = empty)
 * ------------------------------------------------------------------------- */

export interface ProjectForm {
  projectKey: string;
  workType: string;
}

export interface CurrencyForm {
  code: string;
  periodType: PeriodType;
  firstPeriod: string;
}

/** One cost center being edited. */
export interface CostCenterRow {
  /** Stable React key; never sent to the server. */
  uid: string;
  code: string;
  name: string;
  ownerAccountId: string;
  financeAccountId: string;
  /** Comma separated group names. */
  groups: string;
  budget: string;
  period: string;
  /** True when the server already knows this row. */
  saved: boolean;
}

export type PolicyForm = Record<keyof PolicySettings, string>;

export type RolesForm = Record<keyof RoleSettings, string>;

/** The "what would this amount need?" box below the policy form. */
export interface PolicyPreviewForm {
  amount: string;
  costCenter: string;
  category: string;
}

/** The people the demo data is built around. */
export type DemoRole = 'requester' | 'designOwner' | 'engineeringOwner' | 'marketingOwner' | 'finance' | 'procurement';

/** Demo role -> accountId; '' or missing = played by the current admin. */
export type DemoPeople = Partial<Record<DemoRole, string>>;

/* ---------------------------------------------------------------------------
 * Resolver catalogue
 * ------------------------------------------------------------------------- */

/**
 * Resolver name -> the data it returns when `ok` is true. callService() and
 * useService() look the type up here, so a misspelled resolver name does not
 * compile. `unknown` = the UI only checks `ok` and ignores the data.
 */
export interface ServiceResponses {
  whoAmI: WhoAmI;
  getRequestStatus: RequestStatusResponse;
  compareQuotes: QuoteComparison;
  getDashboard: DashboardView;
  listRequests: RequestList;
  listMyApprovals: MyApprovals;
  getSettings: SettingsView;
  getSetupStatus: SetupStatus;
  checkPolicy: PolicyPreview;
  seedDemoData: SeedResult;
  removeDemoData: unknown;
  saveSettings: unknown;
  addQuote: unknown;
  selectQuote: unknown;
  updateRequest: unknown;
  submitRequest: unknown;
  decideRequest: unknown;
  createPurchaseOrder: unknown;
  recordReceipt: unknown;
  acceptVariance: unknown;
  cancelRequest: unknown;
}

/** Name of a resolver the UI may call. */
export type ServiceName = keyof ServiceResponses;

/** Request payload: plain JSON. Keys with the value undefined are not sent. */
export type ServicePayload = Record<string, unknown>;
