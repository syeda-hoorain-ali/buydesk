/**
 * Demo seed data (spec section 3) and its removal. Admin only.
 *
 * Dates are RELATIVE to the day the seed runs: historical requests get submit
 * dates between the start of the current period and today, so the figures
 * below always land in the current period:
 *
 *   Design       budget 20,000  spent 11,200  committed 4,300  remaining 4,500
 *   Engineering  budget 40,000  spent 18,500  committed 6,000
 *   Marketing    budget 15,000  spent 12,800  committed 1,500
 *
 * BD-0001..BD-0008 are the Design rows of the spec table; BD-0007 is the
 * DRAFT used by the conversation starter "What is the status of BD-0007?".
 *
 * Demo people are Jira account ids passed by the admin page:
 *   seedDemoData(ctx, { accounts: { requester, designOwner, engineeringOwner,
 *                                   marketingOwner, finance, procurement } })
 * Any account left out defaults to the calling admin.
 */
import { addDays, daysBetween, evaluatePolicy, periodFor, resolveApprovalChain, validateString } from '../domain/index';
import type { ChainStep, Period, RequestStatus, StepStatus } from '../domain/index';
import type { NewCostCenter, NewPurchaseRequest, Source } from '../db/types';
import { isAccountId } from './call';
import type { Call } from './call';
import { DEFAULT_ROLES, defaultDecimalPolicy } from './config';
import type { RolesSetting, SetupSteps } from './config';
import { fail } from './errors';
import { formatRequestNo } from './draft';
import { syncJira } from './jiraSync';
import { formatPoNo } from './order';
import { approversFor, chainOptions } from './policyEval';
import { isDemoMode } from './config';
import { requireAdmin } from './setup';

/** The people the demo data needs. */
export type DemoAccountKey = 'requester' | 'designOwner' | 'engineeringOwner' | 'marketingOwner' | 'finance' | 'procurement';
type DemoAccounts = Record<DemoAccountKey, string>;

type SeedCostCenterCode = 'DESIGN' | 'ENG' | 'MKT';

export interface SeedCostCenter {
  code: SeedCostCenterCode;
  name: string;
  owner: DemoAccountKey;
  budget: number;
  groups: string[];
}

export interface SeedRequest {
  cc: SeedCostCenterCode;
  title: string;
  qty: number;
  unit: number;
  status: RequestStatus;
  vendor: string;
  category?: string;
  source?: Source;
  clientLabel?: string;
}

/** A demo cost center as inserted; Finance is always set. */
type SeededCostCenter = NewCostCenter & { financeAccountId: string };

/** What seedOne needs besides the row; it counts the purchase orders in `poCount`. */
interface SeedContext {
  centers: Record<SeedCostCenterCode, SeededCostCenter>;
  accounts: DemoAccounts;
  period: Period;
  span: number;
  poCount: number;
}

export interface SeedDemoDataInput {
  accounts?: unknown;
}

export interface SeedDemoDataView {
  requests: number;
  costCenters: string[];
  period: string;
  issuesCreated: number;
  issuesQueued: number;
  setupComplete: boolean;
  singleAccount: boolean;
  demoMode: boolean;
  demoModeRecommended: boolean;
  message?: string;
}

export interface RemoveDemoDataView {
  requestsRemoved: number;
  costCentersRemoved: number;
  keptCostCenters: string[];
}

/** Demo cost centers; `owner` names a key of the accounts object. */
export const SEED_COST_CENTERS: SeedCostCenter[] = [
  { code: 'DESIGN', name: 'Design', owner: 'designOwner', budget: 20_000, groups: ['design'] },
  { code: 'ENG', name: 'Engineering', owner: 'engineeringOwner', budget: 40_000, groups: ['engineering'] },
  { code: 'MKT', name: 'Marketing', owner: 'marketingOwner', budget: 15_000, groups: ['marketing'] },
];

/** Demo requests in request-number order. Amounts are in major units of the install currency (USD unless one is set). */
export const SEED_REQUESTS: SeedRequest[] = [
  { cc: 'DESIGN', title: 'Figma licenses, annual', qty: 12, unit: 300, status: 'CLOSED', vendor: 'Figma', category: 'SaaS' },
  { cc: 'DESIGN', title: '4 monitors', qty: 4, unit: 600, status: 'CLOSED', vendor: 'Dell' },
  { cc: 'DESIGN', title: '5 drawing tablets', qty: 5, unit: 340, status: 'CLOSED', vendor: 'Wacom' },
  { cc: 'DESIGN', title: 'Usability study panel', qty: 1, unit: 3500, status: 'CLOSED', vendor: 'UserPanel Co' },
  { cc: 'DESIGN', title: 'Font license', qty: 1, unit: 1300, status: 'APPROVED', vendor: 'TypeFoundry' },
  { cc: 'DESIGN', title: 'Studio lights', qty: 4, unit: 750, status: 'ORDERED', vendor: 'LightWorks' },
  { cc: 'DESIGN', title: 'Stock photo plan', qty: 1, unit: 900, status: 'DRAFT', vendor: 'StockHub', source: 'rovo' },
  { cc: 'DESIGN', title: 'Conference tickets', qty: 2, unit: 1100, status: 'REJECTED', vendor: 'DesignConf' },
  { cc: 'ENG', title: 'Build server', qty: 1, unit: 9000, status: 'CLOSED', vendor: 'Supermicro' },
  { cc: 'ENG', title: 'Developer laptops', qty: 5, unit: 1900, status: 'CLOSED', vendor: 'Lenovo' },
  { cc: 'ENG', title: 'Load testing service', qty: 1, unit: 4000, status: 'ORDERED', vendor: 'LoadLab' },
  { cc: 'ENG', title: 'Staging database license', qty: 1, unit: 2000, status: 'PENDING_APPROVAL', vendor: 'DataCo', source: 'mcp', clientLabel: 'Claude Code' },
  { cc: 'MKT', title: 'Trade show booth', qty: 1, unit: 8000, status: 'CLOSED', vendor: 'ExpoBuild' },
  { cc: 'MKT', title: 'Product video production', qty: 1, unit: 4800, status: 'CLOSED', vendor: 'FrameHouse' },
  { cc: 'MKT', title: 'Social media scheduling tool', qty: 1, unit: 1500, status: 'APPROVED', vendor: 'PostPilot' },
];

const ACCOUNT_KEYS: DemoAccountKey[] = ['requester', 'designOwner', 'engineeringOwner', 'marketingOwner', 'finance', 'procurement'];

/** Fill missing demo accounts with the caller. */
function demoAccounts(call: Call, input: SeedDemoDataInput): DemoAccounts {
  // Not checked to be an object: reading a key of any other value just gives undefined (= the caller).
  const given = (input.accounts ?? {}) as Partial<Record<DemoAccountKey, unknown>>;
  return Object.fromEntries(ACCOUNT_KEYS.map((k) => {
    const id = validateString(`accounts.${k}`, given[k], { max: 128, required: false }) ?? call.ctx.accountId;
    if (!isAccountId(id)) throw fail('VALIDATION', `accounts.${k}: must be an Atlassian account id.`);
    return [k, id];
  })) as DemoAccounts; // fromEntries forgets the key names; ACCOUNT_KEYS lists every one
}

/** Store demo defaults for every setup step except the Jira project (that needs a real project). */
async function seedSettings(call: Call, accounts: DemoAccounts, period: Period): Promise<void> {
  const raw = call.cfg.raw;
  if (!raw.currency) await call.repos.settings.set('currency', { code: 'USD', periodType: 'quarter', firstPeriod: period.start }, call.now);
  if (!raw.policy) await call.repos.settings.set('policy', defaultDecimalPolicy(2), call.now);
  const roles: RolesSetting = { ...DEFAULT_ROLES, ...(raw.roles ?? {}) };
  roles.defaultFinanceAccountId = roles.defaultFinanceAccountId ?? accounts.finance;
  roles.securityAccountId = roles.securityAccountId ?? accounts.procurement;
  roles.executiveAccountId = roles.executiveAccountId ?? accounts.procurement;
  roles.procurementAccountIds = [...new Set([...(roles.procurementAccountIds ?? []), accounts.procurement])];
  roles.financeAccountIds = [...new Set([...(roles.financeAccountIds ?? []), accounts.finance])];
  await call.repos.settings.set('roles', roles, call.now);
  const setupSteps: SetupSteps = { ...call.cfg.setupSteps, currency: true, costCenters: true, policy: true, roles: true };
  await call.repos.settings.set('setupSteps', setupSteps, call.now);
  await call.reloadConfig();
}

/** A timestamp on `date` that is never after "now" and never before the period start. */
function seedTime(call: Call, date: string, index: number, periodStart: string): Date {
  const startMs = Date.parse(`${periodStart}T00:00:00.000Z`) + index * 1000;
  const wanted = Date.parse(`${date}T08:00:00.000Z`) + index * 60_000;
  const latest = call.now.getTime() - (SEED_REQUESTS.length - index) * 60_000;
  return new Date(Math.max(startMs, Math.min(wanted, latest)));
}

/** Insert one demo request with its line, steps, PO, receipts and audit event. */
async function seedOne(call: Call, row: SeedRequest, index: number, ctx: SeedContext): Promise<NewPurchaseRequest> {
  const { centers, accounts, period, span } = ctx;
  const cc = centers[row.cc];
  // toMinor knows the currency: 100 cents to a dollar, but a yen has no smaller unit.
  const unitPriceMinor = call.toMinor(row.unit);
  const totalMinor = row.qty * unitPriceMinor;
  const submitted = row.status === 'DRAFT' ? null : seedTime(call, addDays(period.start, Math.floor((index * span) / SEED_REQUESTS.length)), index, period.start);
  const createdAt = submitted ?? new Date(call.now.getTime() - 3_600_000);
  const policy = evaluatePolicy({ totalMinor, overBudget: false, categories: row.category ? [row.category] : [], quoteCount: 3, today: call.today }, call.cfg.policy);
  // The normal chain logic (owner of the cost center, Finance when the policy
  // requires it, ...) resolved to the seed accounts. Seed data is a picture of
  // past approvals, not a live approval, so when one account plays every role
  // the requester is put on the step instead of leaving the chain empty
  // (allowRequesterApproval), whether or not demo mode is on.
  const { chain } = resolveApprovalChain(policy.steps, approversFor(call, cc), accounts.requester, { ...chainOptions(call), allowRequesterApproval: true });
  const request: NewPurchaseRequest = {
    id: call.repos.newId(),
    requestNo: formatRequestNo(index + 1),
    title: row.title,
    description: row.title,
    justification: 'Demo data',
    requesterAccountId: accounts.requester,
    costCenterId: cc.id,
    needBy: row.status === 'DRAFT' ? addDays(call.today, 14) : addDays(createdAt.toISOString().slice(0, 10), 30),
    status: row.status,
    totalMinor,
    receivedMinor: row.status === 'CLOSED' ? totalMinor : 0,
    approvedTotalMinor: ['APPROVED', 'ORDERED', 'CLOSED'].includes(row.status) ? totalMinor : null,
    policySnapshot: { evaluatedAt: createdAt.toISOString(), totalMinor, steps: policy.steps, chain, quotesRequired: policy.quotesRequired, quoteCount: policy.quotesRequired, violations: [], warnings: [], overrideNoteRequired: false, overBudget: false, amountOverMinor: 0, period: period.label },
    matchResult: row.status === 'CLOSED' ? { passed: true, checks: [], at: createdAt.toISOString() } : null,
    source: row.source ?? 'panel',
    clientLabel: row.clientLabel ?? null,
    submittedAt: submitted,
    createdAt,
    isDemo: true,
  };
  await call.repos.requests.insert(request);
  const line = { id: call.repos.newId(), requestId: request.id, lineNo: 1, description: row.title, quantity: row.qty, unitPriceMinor, vendor: row.vendor, category: row.category ?? null };
  await call.repos.lines.insert(line);
  await seedSteps(call, request, chain, row.status, createdAt);
  if (['ORDERED', 'CLOSED'].includes(row.status)) {
    ctx.poCount += 1;
    const po = { id: call.repos.newId(), requestId: request.id, poNo: formatPoNo(ctx.poCount), vendor: row.vendor, totalMinor, terms: 'Net 30', issuedAt: createdAt, issuedBy: accounts.procurement };
    await call.repos.purchaseOrders.insert(po);
    if (row.status === 'CLOSED') {
      await call.repos.receipts.insert({ id: call.repos.newId(), poId: po.id, lineId: line.id, quantity: row.qty, receivedAt: createdAt, receivedBy: accounts.finance });
    }
  }
  await call.audit({ request, eventType: 'DEMO_SEEDED', payload: { status: row.status, total: row.qty * row.unit, currency: call.cfg.currency } });
  return request;
}

/** Steps that match the seeded state. */
async function seedSteps(call: Call, request: NewPurchaseRequest, chain: ChainStep[], status: RequestStatus, at: Date): Promise<void> {
  if (status === 'DRAFT') return;
  for (const [i, c] of chain.entries()) {
    let stepStatus: StepStatus = 'approved';
    let comment = 'Approved (demo data).';
    if (status === 'REJECTED') [stepStatus, comment] = i === 0 ? ['rejected', 'Not in this quarter plan (demo data).'] : ['skipped', ''];
    if (status === 'PENDING_APPROVAL') [stepStatus, comment] = i === 0 ? ['open', ''] : ['waiting', ''];
    const decided = ['approved', 'rejected'].includes(stepStatus);
    await call.repos.approvalSteps.insert({
      id: call.repos.newId(), requestId: request.id, roundNo: 1, stepNo: c.stepNo, role: c.role, approverId: c.approverId, status: stepStatus,
      openedAt: stepStatus === 'waiting' ? null : at, decidedAt: decided ? at : null, decidedBy: decided ? c.approverId : null, comment, source: decided ? 'panel' : null,
    });
  }
}

/** seedDemoData {accounts?}: loads the demo data into an EMPTY install. */
export async function seedDemoData(call: Call, input: SeedDemoDataInput): Promise<SeedDemoDataView> {
  await requireAdmin(call, 'load demo data');
  if ((await call.repos.requests.count()) > 0) {
    throw fail('CONFLICT', 'Demo data loads only into an empty install, and requests already exist. Remove them (or the old demo data) first.');
  }
  for (const c of SEED_COST_CENTERS) {
    if (await call.repos.costCenters.getByCode(c.code)) throw fail('CONFLICT', `A cost center with code ${c.code} already exists; demo data was not loaded.`);
  }
  const accounts = demoAccounts(call, input);
  const period = periodFor(call.today, call.cfg.raw.currency?.periodType === 'month' ? 'month' : 'quarter');
  await seedSettings(call, accounts, period);

  const centers = {} as SeedContext['centers']; // filled for every code by the loop below
  for (const c of SEED_COST_CENTERS) {
    const row: SeededCostCenter = { id: call.repos.newId(), code: c.code, name: c.name, ownerAccountId: accounts[c.owner], financeAccountId: accounts.finance, isDemo: true };
    await call.repos.costCenters.insert(row);
    await call.repos.costCenters.setGroups(row.id, c.groups);
    await call.repos.budgets.upsert({ id: call.repos.newId(), costCenterId: row.id, periodStart: period.start, periodEnd: period.end, amountMinor: call.toMinor(c.budget), isDemo: true });
    centers[c.code] = row;
  }
  const ctx = { centers, accounts, period, span: Math.max(0, daysBetween(period.start, call.today)), poCount: 0 };
  const created: NewPurchaseRequest[] = [];
  for (const [i, row] of SEED_REQUESTS.entries()) created.push(await seedOne(call, row, i, ctx));
  await call.repos.counters.raiseTo('request', SEED_REQUESTS.length);
  await call.repos.counters.raiseTo('po', ctx.poCount);
  await call.audit({ eventType: 'DEMO_DATA_LOADED', writeCall: true, payload: { requests: created.length, costCenters: SEED_COST_CENTERS.length, accounts } });

  // Jira work items: queued for every request; created now when a project is configured.
  let issuesCreated = 0;
  for (const r of created) {
    if (call.cfg.project?.projectKey) {
      issuesCreated += (await syncJira(call, r.id, [{ kind: 'createIssue' }])).delivered;
    } else {
      // No project yet: queue without trying, so no retry attempts are used up.
      await call.repos.outbox.insert({ id: call.repos.newId(), requestId: r.id, kind: 'createIssue', payload: {}, createdAt: call.now });
    }
  }
  // One account playing every role cannot take a request through approval while
  // segregation of duties is enforced. Seeding never switches demo mode on by
  // itself; it tells the admin to do so (the admin page offers the toggle).
  const singleAccount = new Set(Object.values(accounts)).size === 1;
  const demoModeRecommended = singleAccount && !isDemoMode(call);
  return {
    requests: created.length,
    costCenters: SEED_COST_CENTERS.map((c) => c.code),
    period: period.label,
    issuesCreated,
    issuesQueued: created.length - issuesCreated,
    setupComplete: call.cfg.complete,
    singleAccount,
    demoMode: isDemoMode(call),
    demoModeRecommended,
    ...(demoModeRecommended ? {
      message: 'Every demo role is played by the same account. To take a request through approval, PO and receipt with this one account, turn on demo mode in the Roles step (it relaxes segregation-of-duties checks; for testing and demos only).',
    } : {}),
  };
}

/**
 * removeDemoData {}: deletes every demo request with its lines, quotes,
 * steps, PO, receipts and queued Jira writes, then the demo budgets and cost
 * centers that no real request uses. Audit events stay (append-only), and
 * Jira work items are not deleted.
 */
export async function removeDemoData(call: Call): Promise<RemoveDemoDataView> {
  await requireAdmin(call, 'remove demo data');
  const ids = await call.repos.requests.listDemoIds();
  const poIds = await call.repos.purchaseOrders.listIdsByRequestIds(ids);
  await call.repos.receipts.deleteByPoIds(poIds);
  await call.repos.purchaseOrders.deleteByRequestIds(ids);
  await call.repos.approvalSteps.deleteByRequestIds(ids);
  await call.repos.quotes.deleteByRequestIds(ids);
  await call.repos.lines.deleteByRequestIds(ids);
  await call.repos.outbox.deleteByRequestIds(ids);
  await call.repos.requests.deleteByIds(ids);

  // Keep a demo cost center when a real request still uses it.
  const keptCostCenters: string[] = [];
  for (const cc of (await call.repos.costCenters.listAll()).filter((c) => c.isDemo)) {
    if ((await call.repos.requests.list({ costCenterId: cc.id, limit: 1 })).length) keptCostCenters.push(cc.code);
  }
  let removedCostCenters = 0;
  if (keptCostCenters.length === 0) {
    await call.repos.budgets.deleteDemo();
    removedCostCenters = await call.repos.costCenters.deleteDemo();
  }
  await call.audit({ eventType: 'DEMO_DATA_REMOVED', writeCall: true, payload: { requests: ids.length, removedCostCenters, keptCostCenters } });
  return { requestsRemoved: ids.length, costCentersRemoved: removedCostCenters, keptCostCenters };
}
