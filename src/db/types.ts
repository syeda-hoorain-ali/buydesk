/**
 * The records BuyDesk stores, as the repositories return them (camelCase,
 * already converted from raw columns). Services import these types instead of
 * describing the same objects again.
 *
 * Money fields end in "Minor": integer minor units (cents).
 * Timestamps are ISO strings, dates are 'YYYY-MM-DD'.
 */
import type { ApprovalRole, ChainStep, PolicyFinding, RequestStatus, StepStatus } from '../domain/index';

/** Where a call or event came from. 'system' is reserved for scheduled jobs. */
export type Source = 'rovo' | 'mcp' | 'panel' | 'system';

/** The policy evaluation saved on a request (written by service/policyEval). */
export interface PolicySnapshot {
  evaluatedAt: string;
  totalMinor: number;
  steps: ApprovalRole[];
  chain: ChainStep[];
  quotesRequired: number;
  quoteCount: number;
  violations: PolicyFinding[];
  warnings: PolicyFinding[];
  overrideNoteRequired: boolean;
  overBudget: boolean;
  amountOverMinor: number;
  /** null when the cost center has no budget at all. */
  remainingMinor: number | null;
  period: string;
}

/** The three-way match outcome saved on a request. */
export interface StoredMatchResult {
  passed?: boolean;
  checks?: { name: string; passed: boolean }[];
  at?: string;
  /** Set when Finance accepted a variance. */
  accepted?: { by: string; at: string; comment: string };
}

/** Purchase request header (table `requests`). */
export interface PurchaseRequest {
  id: string;
  requestNo: string;
  issueKey: string | null;
  title: string;
  description: string;
  justification: string;
  requesterAccountId: string;
  costCenterId: string;
  needBy: string | null;
  status: RequestStatus;
  totalMinor: number;
  receivedMinor: number;
  approvedTotalMinor: number | null;
  /** Partial: rows saved by older versions may miss newer fields. */
  policySnapshot: Partial<PolicySnapshot> | null;
  matchResult: StoredMatchResult | null;
  selectedQuoteId: string | null;
  source: Source;
  clientLabel: string | null;
  clientRequestId: string | null;
  version: number;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  isDemo: boolean;
}

/** What `requests.insert` needs; everything else has a default. */
export type NewPurchaseRequest =
  & Pick<PurchaseRequest, 'id' | 'requestNo' | 'title' | 'requesterAccountId' | 'costCenterId' | 'status' | 'totalMinor' | 'source'>
  & Partial<Omit<PurchaseRequest, 'createdAt' | 'updatedAt' | 'submittedAt' | 'version'>>
  & { createdAt: Date | string; submittedAt?: Date | string | null };

/** Fields `requests.update` may change; `undefined` means "leave unchanged". */
export type PurchaseRequestChanges = Partial<
  Pick<PurchaseRequest,
    'issueKey' | 'title' | 'description' | 'justification' | 'costCenterId' | 'needBy' | 'status' | 'totalMinor'
    | 'receivedMinor' | 'approvedTotalMinor' | 'policySnapshot' | 'matchResult' | 'selectedQuoteId'>
  & { submittedAt: Date | string | null }
>;

/** One thing being bought (table `request_lines`). */
export interface RequestLine {
  id: string;
  requestId: string;
  lineNo: number;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  vendor: string | null;
  category: string | null;
  clientRequestId: string | null;
}
export type NewRequestLine = Omit<RequestLine, 'vendor' | 'category' | 'clientRequestId'>
  & Partial<Pick<RequestLine, 'vendor' | 'category' | 'clientRequestId'>>;
export type RequestLineChanges = Partial<Pick<RequestLine, 'description' | 'quantity' | 'unitPriceMinor' | 'vendor' | 'category'>>;

/** One priced line inside a vendor quote. */
export type QuoteLines = unknown;

/** Vendor quote (table `quotes`). */
export interface Quote {
  id: string;
  requestId: string;
  vendor: string;
  totalMinor: number;
  unitPriceMinor: number | null;
  lines: QuoteLines;
  deliveryDays: number;
  terms: string;
  validUntil: string | null;
  rawText: string | null;
  addedBy: string;
  createdAt: string;
}
export type NewQuote = Pick<Quote, 'id' | 'requestId' | 'vendor' | 'totalMinor' | 'deliveryDays' | 'addedBy'>
  & { createdAt: Date | string; unitPriceMinor?: number | null; lines?: QuoteLines; terms?: string | null; validUntil?: string | null; rawText?: string | null };

/** One approval step of one round (table `approval_steps`). */
export interface ApprovalStepRecord {
  id: string;
  requestId: string;
  roundNo: number;
  stepNo: number;
  role: ApprovalRole;
  approverId: string;
  status: StepStatus;
  openedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  comment: string;
  source: Source | null;
  lastRemindedAt: string | null;
}
type StepTimes = { openedAt?: Date | string | null; decidedAt?: Date | string | null; lastRemindedAt?: Date | string | null };
export type NewApprovalStep = Pick<ApprovalStepRecord, 'id' | 'requestId' | 'roundNo' | 'stepNo' | 'role' | 'approverId' | 'status'>
  & { decidedBy?: string | null; comment?: string | null; source?: Source | null } & StepTimes;
export type ApprovalStepChanges = { status?: StepStatus; approverId?: string; decidedBy?: string | null; comment?: string | null; source?: Source | null } & StepTimes;

export interface CostCenter {
  id: string;
  code: string;
  name: string;
  ownerAccountId: string;
  financeAccountId: string | null;
  isDemo: boolean;
  isActive: boolean;
}
export type NewCostCenter = Pick<CostCenter, 'id' | 'code' | 'name' | 'ownerAccountId'> & { financeAccountId?: string | null; isDemo?: boolean };

export interface CostCenterGroup {
  costCenterId: string;
  groupName: string;
}

export interface Budget {
  id: string;
  costCenterId: string;
  periodStart: string;
  periodEnd: string;
  amountMinor: number;
  isDemo: boolean;
}
export type NewBudget = Omit<Budget, 'isDemo'> & { isDemo?: boolean };

export interface PurchaseOrder {
  id: string;
  requestId: string;
  poNo: string;
  vendor: string | null;
  totalMinor: number;
  terms: string;
  issuedAt: string;
  issuedBy: string;
}
export type NewPurchaseOrder = Pick<PurchaseOrder, 'id' | 'requestId' | 'poNo' | 'totalMinor' | 'issuedBy'>
  & { vendor?: string | null; terms?: string | null; issuedAt: Date | string };

export interface Receipt {
  id: string;
  poId: string;
  lineId: string;
  quantity: number;
  receivedAt: string;
  receivedBy: string;
}
export type NewReceipt = Omit<Receipt, 'receivedAt'> & { receivedAt: Date | string };

export type AuditPayload = Record<string, unknown>;

export interface AuditEvent {
  id: string;
  seq: number;
  requestId: string | null;
  requestNo: string | null;
  at: string;
  actorAccountId: string;
  source: Source;
  clientLabel: string | null;
  eventType: string;
  writeCall: boolean;
  payload: AuditPayload;
}
export type NewAuditEvent = Pick<AuditEvent, 'actorAccountId' | 'source' | 'eventType'>
  & { at: Date | string; requestId?: string | null; requestNo?: string | null; clientLabel?: string | null; writeCall?: boolean; payload?: AuditPayload };

export type OutboxKind = 'createIssue' | 'label' | 'comment';
export interface OutboxPayload {
  text?: string;
  mentionAccountId?: string | null;
}
export interface OutboxItem {
  id: string;
  requestId: string | null;
  kind: OutboxKind;
  payload: OutboxPayload;
  status: 'pending' | 'sending' | 'done' | 'failed';
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
}
export type NewOutboxItem = Pick<OutboxItem, 'id' | 'kind'> & { requestId?: string | null; payload?: OutboxPayload; createdAt: Date | string };
