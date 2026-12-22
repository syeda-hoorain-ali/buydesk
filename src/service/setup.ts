/**
 * Setup use cases (admin page, spec 9.3): status, read and save settings.
 */
import { periodFor, validateDate, validateString } from '../domain/index';
import type { Period, PeriodType } from '../domain/index';
import type { NewCostCenter } from '../db/types';
import { isAccountId } from './call';
import type { Call } from './call';
import { ADMIN_PAGE_HINT, SETUP_STEPS, defaultDecimalPolicy, isDemoMode } from './config';
import type { CurrencySetting, DecimalPolicy, ProjectSetting, RolesSetting, SetupStep, SetupSteps } from './config';
import { fail } from './errors';
import { dateForPeriod } from './read';

/** Fallback app id (from manifest.yml) for the MCP endpoint URL; createServices({appId}) overrides it. */
export const DEFAULT_APP_ID = '302b3ff4-ed28-496d-949f-a8477593d6ea';

/** The fields of T as the browser sent them: any of them may be missing or have any type. */
type Unchecked<T> = { [K in keyof T]?: unknown };

/** getSetupStatus */
export interface SetupStatusView {
  steps: Record<SetupStep, boolean>;
  complete: boolean;
  missing: SetupStep[];
  message: string;
}

/** One cost center as the admin page edits it (decimal amounts). */
export interface AdminCostCenterView {
  code: string;
  name: string;
  ownerAccountId: string;
  financeAccountId: string | null;
  groups: string[];
  budget: number | null;
  period: string;
  budgetCarriedForwardFrom: string | null;
  budgets: { period: string; amount: number }[];
  isDemo: boolean;
}

/** getSettings; `settings` and `setupSteps` are only there for admins. */
export interface SettingsView {
  currency: string;
  periodType: PeriodType;
  period: string;
  configured: boolean;
  demoMode: boolean;
  mcpEndpoint: string;
  rovoEnabled?: boolean;
  settings?: {
    project: ProjectSetting | null;
    currency: Partial<CurrencySetting> | null;
    costCenters: AdminCostCenterView[];
    policy: Partial<DecimalPolicy>;
    roles: RolesSetting;
  };
  setupSteps?: SetupSteps;
}

export interface SaveSettingsInput {
  step?: unknown;
  payload?: unknown;
}

/** What the costCenters step reports as saved. */
export interface SavedCostCenters {
  codes: string[];
  removed: string[];
}

/** saveSettings: `saved` is the cleaned value of the step that was sent. */
export interface SaveSettingsView {
  step: SetupStep | 'demoMode';
  saved: ProjectSetting | CurrencySetting | DecimalPolicy | RolesSetting | SavedCostCenters | { enabled: boolean } | undefined;
  setupSteps: SetupSteps;
  complete: boolean;
}

/** One {period, amount} of a budget payload. */
interface BudgetPayload {
  period?: unknown;
  amount?: unknown;
}

/** One cost center of the costCenters payload. */
interface CostCenterPayload {
  code?: unknown;
  name?: unknown;
  ownerAccountId?: unknown;
  financeAccountId?: unknown;
  groups?: unknown;
  budget?: unknown;
  budgets?: unknown;
}

/** Admin-only guard; refused attempts are audited by the wrapper. */
export async function requireAdmin(call: Call, action: string): Promise<void> {
  const roles = await call.roles();
  if (!roles.isAdmin) throw fail('FORBIDDEN', `Only a Jira admin can ${action}.`);
}

/** getSetupStatus: which of the five steps are done (anyone may ask). */
export async function getSetupStatus(call: Call): Promise<SetupStatusView> {
  // fromEntries forgets the key names; SETUP_STEPS lists every step.
  const steps = Object.fromEntries(SETUP_STEPS.map((s) => [s, call.cfg.setupSteps[s] === true])) as Record<SetupStep, boolean>;
  return {
    steps,
    complete: call.cfg.complete,
    missing: SETUP_STEPS.filter((s) => !steps[s]),
    message: call.cfg.complete ? 'Setup is complete.' : `Setup is incomplete. ${ADMIN_PAGE_HINT}`,
  };
}

/** Cost centers with groups and the current-period budget, in the admin's decimal shape. */
async function costCentersForAdmin(call: Call): Promise<AdminCostCenterView[]> {
  const [all, groups] = await Promise.all([call.repos.costCenters.list(), call.repos.costCenters.listGroups()]);
  const period = periodFor(call.today, call.cfg.periodType);
  const result: AdminCostCenterView[] = [];
  for (const cc of all) {
    const exact = await call.repos.budgets.get(cc.id, period.start);
    const latest = exact ?? await call.repos.budgets.getLatestOnOrBefore(cc.id, period.start);
    const history = await call.repos.budgets.listByCostCenter(cc.id);
    result.push({
      code: cc.code,
      name: cc.name,
      ownerAccountId: cc.ownerAccountId,
      financeAccountId: cc.financeAccountId,
      groups: groups.filter((g) => g.costCenterId === cc.id).map((g) => g.groupName),
      // budget = the amount for the CURRENT period (carried forward from an earlier period when none is set).
      budget: latest ? call.dec(latest.amountMinor) : null,
      period: period.label,
      budgetCarriedForwardFrom: !exact && latest ? periodFor(latest.periodStart, call.cfg.periodType).label : null,
      // Every stored period budget, oldest first (the last 12 are enough for the admin page).
      budgets: history.slice(-12).map((b) => ({ period: periodFor(b.periodStart, call.cfg.periodType).label, amount: call.dec(b.amountMinor) })),
      isDemo: cc.isDemo,
    });
  }
  return result;
}

/**
 * getSettings: admins get everything; other users only what the UI needs to
 * format amounts.
 */
export async function getSettings(call: Call): Promise<SettingsView> {
  const roles = await call.roles();
  const raw = call.cfg.raw;
  const base: SettingsView = {
    currency: call.cfg.currency,
    periodType: call.cfg.periodType,
    // The CURRENT budget period label (e.g. 2026-Q4 or 2026-12), from today and
    // the install's period type; the admin page uses it as placeholder and prefill.
    period: periodFor(call.today, call.cfg.periodType).label,
    configured: call.cfg.complete,
    // Everyone sees whether demo mode is on (the UIs show a warning banner).
    demoMode: isDemoMode(call),
    mcpEndpoint: `https://mcp.atlassian.com/forge/${call.appId ?? DEFAULT_APP_ID}`,
  };
  if (call.rovoEnabled !== undefined) base.rovoEnabled = call.rovoEnabled;
  if (!roles.isAdmin) return base;
  return {
    ...base,
    settings: {
      project: raw.project ?? null,
      currency: raw.currency ?? null,
      costCenters: await costCentersForAdmin(call),
      policy: raw.policy ?? defaultDecimalPolicy(call.cfg.decimals),
      roles: call.cfg.roles,
    },
    setupSteps: call.cfg.setupSteps,
  };
}

// ---------------------------------------------------------------------------
// saveSettings validators: each returns the cleaned value to store.
// ---------------------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function nonNegative(field: string, v: unknown): number {
  if (!isNum(v) || v < 0) throw fail('VALIDATION', `${field}: must be a number of 0 or more.`);
  return v;
}

function optionalAccount(field: string, v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  return requiredAccount(field, v);
}

/** An Atlassian account id (never free text such as 'system'). */
function requiredAccount(field: string, v: unknown): string {
  const text = validateString(field, v, { max: 128 });
  if (!isAccountId(text)) throw fail('VALIDATION', `${field}: must be an Atlassian account id (pick the person in the user picker).`);
  return text;
}

function accountList(field: string, v: unknown, max = 50): string[] {
  return stringList(field, v, max).map((id, i) => requiredAccount(`${field}[${i}]`, id));
}

function stringList(field: string, v: unknown, max = 50): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max) throw fail('VALIDATION', `${field}: must be a list of at most ${max} names.`);
  return v.map((s, i) => validateString(`${field}[${i}]`, s, { max: 255 }));
}

function cleanProject(p: Unchecked<ProjectSetting>): ProjectSetting {
  const projectKey = validateString('projectKey', p.projectKey, { max: 10 }).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey)) throw fail('VALIDATION', 'projectKey: must be a Jira project key such as BUY.');
  return { projectKey, workType: validateString('workType', p.workType, { max: 64 }) };
}

function cleanCurrency(p: Unchecked<CurrencySetting>): CurrencySetting {
  const code = validateString('code', p.code, { max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw fail('VALIDATION', 'code: must be a three-letter currency code such as USD.');
  const periodType = (p.periodType ?? 'quarter') as PeriodType; // checked on the next line
  if (!['quarter', 'month'].includes(periodType)) throw fail('VALIDATION', 'periodType: must be quarter or month.');
  const firstPeriod = p.firstPeriod ? validateDate('firstPeriod', p.firstPeriod) : null;
  return { code, periodType, firstPeriod };
}

function cleanPolicy(p: Unchecked<DecimalPolicy>): DecimalPolicy {
  const days = (field: string, v: unknown, fallback: number): number => {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 365) throw fail('VALIDATION', `${field}: must be a whole number of days from 0 to 365.`);
    return v;
  };
  const d = defaultDecimalPolicy();
  const cleaned = {
    financeAbove: nonNegative('financeAbove', p.financeAbove ?? d.financeAbove),
    executiveAbove: nonNegative('executiveAbove', p.executiveAbove ?? d.executiveAbove),
    securityCategories: stringList('securityCategories', p.securityCategories ?? d.securityCategories),
    twoQuotesAbove: nonNegative('twoQuotesAbove', p.twoQuotesAbove ?? d.twoQuotesAbove),
    threeQuotesAbove: nonNegative('threeQuotesAbove', p.threeQuotesAbove ?? d.threeQuotesAbove),
    needByWarnDays: days('needByWarnDays', p.needByWarnDays, d.needByWarnDays),
    duplicateWindowDays: days('duplicateWindowDays', p.duplicateWindowDays, d.duplicateWindowDays),
  };
  if (cleaned.threeQuotesAbove < cleaned.twoQuotesAbove) throw fail('VALIDATION', 'threeQuotesAbove: must be at least twoQuotesAbove.');
  return cleaned;
}

function retentionMonths(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 120) throw fail('VALIDATION', 'rawTextRetentionMonths: must be a whole number of months from 1 to 120.');
  return v;
}

function cleanRoles(p: Unchecked<RolesSetting>, current: RolesSetting): RolesSetting {
  const hours = p.reminderHours ?? current.reminderHours;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 24 * 30) throw fail('VALIDATION', 'reminderHours: must be a whole number of hours from 1 to 720.');
  const tolerance = p.matchTolerancePct ?? current.matchTolerancePct;
  if (!isNum(tolerance) || tolerance < 0 || tolerance > 100) throw fail('VALIDATION', 'matchTolerancePct: must be a percentage from 0 to 100.');
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  return {
    ...current,
    procurementGroup: p.procurementGroup !== undefined ? validateString('procurementGroup', p.procurementGroup, { max: 255, required: false }) ?? null : current.procurementGroup,
    financeGroup: p.financeGroup !== undefined ? validateString('financeGroup', p.financeGroup, { max: 255, required: false }) ?? null : current.financeGroup,
    defaultFinanceAccountId: p.defaultFinanceAccountId !== undefined ? optionalAccount('defaultFinanceAccountId', p.defaultFinanceAccountId) : current.defaultFinanceAccountId,
    securityAccountId: p.securityAccountId !== undefined ? optionalAccount('securityAccountId', p.securityAccountId) : current.securityAccountId,
    executiveAccountId: p.executiveAccountId !== undefined ? optionalAccount('executiveAccountId', p.executiveAccountId) : current.executiveAccountId,
    procurementAccountIds: p.procurementAccountIds !== undefined ? accountList('procurementAccountIds', p.procurementAccountIds) : current.procurementAccountIds,
    financeAccountIds: p.financeAccountIds !== undefined ? accountList('financeAccountIds', p.financeAccountIds) : current.financeAccountIds,
    reminderHours: hours,
    rawTextRetentionMonths: retentionMonths(p.rawTextRetentionMonths ?? current.rawTextRetentionMonths),
    matchTolerancePct: tolerance,
    allowSamePersonTwice: bool(p.allowSamePersonTwice, current.allowSamePersonTwice),
    allowPoCreatorReceipt: bool(p.allowPoCreatorReceipt, current.allowPoCreatorReceipt),
  };
}

/**
 * Per-period budgets of one cost center from the payload:
 *   budget: 1000                                  -> the CURRENT period
 *   budget: {period: '2027-Q1', amount: 1000}     -> that period ('' = current)
 *   budgets: [{period: '2027-Q1', amount: 1000}]  -> several named periods
 * A period must match the install's period type (quarter '2027-Q1' or month
 * '2027-01'). Periods that are not named keep their stored amount; a period
 * without any budget carries the newest earlier one forward (budgetFor).
 */
function cleanBudgets(call: Call, cc: CostCenterPayload, i: number): { period: Period; amountMinor: number }[] {
  const field = `costCenters[${i}]`;
  const result = new Map<string, { period: Period; amountMinor: number }>();
  const wantMonth = call.cfg.periodType === 'month';
  /** One {period, amount}; an empty period means the current one. */
  const add = (label: unknown, amount: unknown, where: string): void => {
    let period = periodFor(call.today, call.cfg.periodType);
    const text = label === undefined || label === null ? '' : validateString(`${where}.period`, label, { max: 7, required: false }) ?? '';
    if (text) {
      const upper = text.toUpperCase();
      if (wantMonth ? !/^\d{4}-(0[1-9]|1[0-2])$/.test(upper) : !/^\d{4}-Q[1-4]$/.test(upper)) {
        throw fail('VALIDATION', `${where}.period: use ${wantMonth ? 'a month such as 2027-01' : 'a quarter such as 2027-Q1'} (budgets are per ${call.cfg.periodType}).`);
      }
      period = periodFor(dateForPeriod(call, upper), call.cfg.periodType);
    }
    result.set(period.start, { period, amountMinor: call.toMinor(nonNegative(`${where}.amount`, amount)) });
  };
  // `budget` is either a plain amount for the current period or {period, amount} (the admin page sends the latter).
  // The cast only names the possible JSON shapes; every branch below checks which one it is.
  const b = cc.budget as BudgetPayload | number | string | boolean | null | undefined;
  if (typeof b === 'number') add('', b, `${field}.budget`);
  else if (b && typeof b === 'object' && b.amount !== undefined && b.amount !== null && b.amount !== '') add(b.period, b.amount, `${field}.budget`);
  else if (b !== undefined && b !== null && b !== '' && typeof b !== 'object') throw fail('VALIDATION', `${field}.budget: must be a number or {period, amount}.`);
  if (cc.budgets !== undefined && cc.budgets !== null) {
    if (!Array.isArray(cc.budgets) || cc.budgets.length > 40) throw fail('VALIDATION', `${field}.budgets: must be a list of at most 40 {period, amount}.`);
    cc.budgets.forEach((x: BudgetPayload | null | undefined, j) => add(x?.period, x?.amount, `${field}.budgets[${j}]`));
  }
  return [...result.values()];
}

/**
 * Save the cost centers, their group mapping and their budgets. The payload is
 * the COMPLETE list: a cost center that is missing from it is removed, but
 * only when no request uses it (otherwise VALIDATION names it, so history and
 * budgets of real requests are never orphaned).
 *
 * Every cost center must end up with at least one budget (sent now, or
 * already stored): with no budget at all there is nothing to check spending
 * against. (A request filed while its period has no budget and no earlier one
 * to carry forward still needs a Finance override, see budget.ts impactFor.)
 *
 * Removal is a SOFT deactivation (group mapping dropped, row kept with
 * is_active = 0). The "no request uses it" check and the removal are two
 * statements, so a request could be drafted in between; because the row is
 * kept, that request still has a valid cost center and nothing is orphaned.
 * Adding the same code again later reactivates the row.
 */
async function saveCostCenters(call: Call, payload: { costCenters?: unknown }): Promise<SavedCostCenters> {
  const list = payload.costCenters;
  if (!Array.isArray(list) || list.length < 1 || list.length > 100) throw fail('VALIDATION', 'costCenters: provide 1 to 100 cost centers.');
  const cleaned = list.map((entry: CostCenterPayload | null | undefined, i) => {
    const cc = entry ?? {}; // an empty entry then fails validation by name instead of crashing
    const code = validateString(`costCenters[${i}].code`, cc.code, { max: 32 }).toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(code)) throw fail('VALIDATION', `costCenters[${i}].code: use letters, digits, - or _.`);
    return {
      code,
      name: validateString(`costCenters[${i}].name`, cc.name, { max: 120 }),
      ownerAccountId: requiredAccount(`costCenters[${i}].ownerAccountId`, cc.ownerAccountId),
      financeAccountId: optionalAccount(`costCenters[${i}].financeAccountId`, cc.financeAccountId),
      groups: stringList(`costCenters[${i}].groups`, cc.groups),
      budgets: cleanBudgets(call, cc, i),
    };
  });
  const codes = cleaned.map((c) => c.code);
  if (new Set(codes).size !== codes.length) throw fail('VALIDATION', 'costCenters: each code may appear only once.');

  // At least one budget per cost center: sent in this payload, or stored already.
  const noBudget: string[] = [];
  for (const cc of cleaned) {
    if (cc.budgets.length > 0) continue;
    const row = await call.repos.costCenters.getByCode(cc.code);
    if (!row || (await call.repos.budgets.listByCostCenter(row.id)).length === 0) noBudget.push(cc.code);
  }
  if (noBudget.length) {
    throw fail('VALIDATION', `costCenters: ${noBudget.join(', ')} ${noBudget.length === 1 ? 'has' : 'have'} no budget. Set a budget amount for every cost center.`);
  }

  // Removals first, so a refused removal changes nothing.
  const existing = await call.repos.costCenters.list();
  const removed = existing.filter((cc) => !codes.includes(cc.code));
  const inUse: string[] = [];
  for (const cc of removed) if ((await call.repos.requests.countByCostCenter(cc.id)) > 0) inUse.push(cc.code);
  if (inUse.length) {
    throw fail('VALIDATION', `costCenters: ${inUse.join(', ')} cannot be removed because requests use ${inUse.length === 1 ? 'it' : 'them'}. Keep ${inUse.length === 1 ? 'it' : 'them'} in the list.`);
  }
  // Deactivate (never hard-delete): its cost_center_groups rows are deleted so
  // nobody defaults to it, and it disappears from every picker, but a request
  // created during this save still points at a real row. Budgets are kept so
  // re-adding the code restores them.
  for (const cc of removed) await call.repos.costCenters.deactivate(cc.id);

  for (const cc of cleaned) {
    let row: NewCostCenter | null = await call.repos.costCenters.getByCode(cc.code);
    if (row) {
      await call.repos.costCenters.update({ ...row, name: cc.name, ownerAccountId: cc.ownerAccountId, financeAccountId: cc.financeAccountId });
    } else {
      row = { id: call.repos.newId(), ...cc };
      await call.repos.costCenters.insert(row);
    }
    await call.repos.costCenters.setGroups(row.id, cc.groups);
    for (const b of cc.budgets) {
      await call.repos.budgets.upsert({ id: call.repos.newId(), costCenterId: row.id, periodStart: b.period.start, periodEnd: b.period.end, amountMinor: b.amountMinor });
    }
  }
  return { codes, removed: removed.map((cc) => cc.code) };
}

/**
 * Switch demo mode on or off ({enabled: boolean}). Not one of the five setup
 * steps, so it never marks setup as done. Audited as SETTINGS_CHANGED (the
 * write-call row) plus a DEMO_MODE_CHANGED event that is easy to find.
 */
async function saveDemoMode(call: Call, payload: { enabled?: unknown }): Promise<SaveSettingsView> {
  if (typeof payload.enabled !== 'boolean') throw fail('VALIDATION', 'enabled: must be true or false.');
  const before = isDemoMode(call);
  await call.repos.settings.set('demoMode', payload.enabled, call.now);
  await call.audit({ eventType: 'SETTINGS_CHANGED', writeCall: true, payload: { step: 'demoMode', before, after: payload.enabled } });
  await call.audit({ eventType: 'DEMO_MODE_CHANGED', payload: { demo_mode: payload.enabled, before } });
  return { step: 'demoMode', saved: { enabled: payload.enabled }, setupSteps: call.cfg.setupSteps, complete: call.cfg.complete };
}

function isSetupStep(step: unknown): step is SetupStep {
  return (SETUP_STEPS as readonly unknown[]).includes(step);
}

/**
 * saveSettings {step, payload}: admin only. Marks the step done and audits
 * the change with old and new values. step 'demoMode' ({enabled}) switches
 * demo mode (see config.ts) and is not a setup step.
 */
export async function saveSettings(call: Call, input: SaveSettingsInput): Promise<SaveSettingsView> {
  await requireAdmin(call, 'change BuyDesk settings');
  const { step } = input;
  const payload = input.payload ?? {};
  if (step === 'demoMode') {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw fail('VALIDATION', 'payload: must be an object.');
    return saveDemoMode(call, payload);
  }
  if (!isSetupStep(step)) throw fail('VALIDATION', `step: must be one of ${SETUP_STEPS.join(', ')}, or demoMode.`);
  if (typeof payload !== 'object' || Array.isArray(payload)) throw fail('VALIDATION', 'payload: must be an object.');
  // 'costCenters' has no settings row (it lives in its own tables), so `before` is null for it.
  const before = (call.cfg.raw as Partial<Record<SetupStep, unknown>>)[step] ?? null;
  let after: SaveSettingsView['saved'];
  if (step === 'costCenters') after = await saveCostCenters(call, payload);
  else {
    if (step === 'project') after = cleanProject(payload);
    if (step === 'currency') after = cleanCurrency(payload);
    if (step === 'policy') after = cleanPolicy(payload);
    if (step === 'roles') after = cleanRoles(payload, call.cfg.roles);
    await call.repos.settings.set(step, after, call.now);
  }
  const setupSteps: SetupSteps = { ...call.cfg.setupSteps, [step]: true };
  await call.repos.settings.set('setupSteps', setupSteps, call.now);
  await call.audit({ eventType: 'SETTINGS_CHANGED', writeCall: true, payload: { step, before, after } });
  return { step, saved: after, setupSteps, complete: SETUP_STEPS.every((s) => setupSteps[s]) };
}
