/**
 * Pure validation and payload helpers for the admin page forms.
 * Every validator returns an array of human-readable messages (empty = valid).
 * The server validates again; this is for fast feedback only.
 */
import { parseAmount } from './format';
import type {
  CostCenterRow,
  CurrencyForm,
  DemoPeople,
  DemoRole,
  PeriodType,
  PolicyForm,
  PolicySettings,
  ProjectForm,
  RolesForm,
  SetupStep,
  SetupSteps,
} from './types';

/** Split "a, b ,c" into ["a","b","c"], dropping blanks. */
export function parseList(text: string | null | undefined): string[] {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Step 1. */
export function validateProjectStep(f: ProjectForm): string[] {
  const errors: string[] = [];
  if (!/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(String(f.projectKey || '').trim())) {
    errors.push('Project key must be 2 to 10 letters or digits, starting with a letter.');
  }
  if (!String(f.workType || '').trim()) errors.push('Work type is required.');
  return errors;
}

/** Step 2. */
export function validateCurrencyStep(f: CurrencyForm): string[] {
  const errors: string[] = [];
  if (!/^[A-Za-z]{3}$/.test(String(f.code || '').trim())) errors.push('Currency code must be 3 letters, for example USD.');
  if (!['quarter', 'month'].includes(f.periodType)) errors.push('Choose quarter or month.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.firstPeriod || '').trim())) errors.push('First period must be a date like 2026-01-01.');
  return errors;
}

/** Step 3. */
export function validateCostCenters(rows: CostCenterRow[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  if (!rows.length) errors.push('Add at least one cost center.');
  rows.forEach((r, i) => {
    const n = i + 1;
    const code = String(r.code || '').trim().toUpperCase();
    if (!code) errors.push(`Cost center ${n}: code is required.`);
    else if (seen.has(code)) errors.push(`Cost center ${n}: code ${code} is used twice.`);
    seen.add(code);
    if (!String(r.name || '').trim()) errors.push(`Cost center ${n}: name is required.`);
    if (!r.ownerAccountId) errors.push(`Cost center ${n}: choose an owner.`);
    if (!(parseAmount(r.budget) >= 0)) errors.push(`Cost center ${n}: budget must be a number of 0 or more.`);
    // The budget period is optional (blank = current period) but must look like 2027-Q1 or 2027-02.
    const period = String(r.period || '').trim();
    if (period && !/^\d{4}-(Q[1-4]|0[1-9]|1[0-2])$/i.test(period)) errors.push(`Cost center ${n}: budget period must look like 2027-Q1 or 2027-02.`);
  });
  return errors;
}

/** Step 4 numeric thresholds, all entered as decimals in the install currency. */
export function validatePolicyStep(f: PolicyForm): string[] {
  const errors: string[] = [];
  const num = (v: string) => parseAmount(v);
  (['financeAbove', 'executiveAbove', 'twoQuotesAbove', 'threeQuotesAbove'] as const).forEach((k) => {
    if (!(num(f[k]) >= 0)) errors.push(`${k} must be a number of 0 or more.`);
  });
  if (num(f.executiveAbove) < num(f.financeAbove)) errors.push('Executive threshold must not be lower than the Finance threshold.');
  if (num(f.threeQuotesAbove) < num(f.twoQuotesAbove)) errors.push('The three-quote threshold must not be lower than the two-quote threshold.');
  (['needByWarnDays', 'duplicateWindowDays'] as const).forEach((k) => {
    if (!Number.isInteger(Number(f[k])) || Number(f[k]) < 0) errors.push(`${k} must be a whole number of days.`);
  });
  return errors;
}

/**
 * Turn the policy form into the saveSettings payload (decimal amounts).
 * @param f raw form strings
 */
export function buildPolicyPayload(f: PolicyForm): PolicySettings {
  return {
    financeAbove: parseAmount(f.financeAbove),
    executiveAbove: parseAmount(f.executiveAbove),
    securityCategories: parseList(f.securityCategories),
    twoQuotesAbove: parseAmount(f.twoQuotesAbove),
    threeQuotesAbove: parseAmount(f.threeQuotesAbove),
    needByWarnDays: Number(f.needByWarnDays),
    duplicateWindowDays: Number(f.duplicateWindowDays),
  };
}

/** Step 5. */
export function validateRolesStep(f: RolesForm): string[] {
  const errors: string[] = [];
  if (!String(f.procurementGroup || '').trim()) errors.push('Procurement group is required.');
  if (!f.defaultFinanceAccountId) errors.push('Choose a default Finance approver.');
  const hours = Number(f.reminderHours);
  if (!Number.isInteger(hours) || hours < 1) errors.push('Reminder hours must be a whole number of 1 or more.');
  const tol = Number(f.matchTolerancePct);
  if (!(tol >= 0 && tol <= 100)) errors.push('Match tolerance must be between 0 and 100 percent.');
  return errors;
}

const STEP_TITLES: Record<SetupStep, string> = {
  project: 'Project',
  currency: 'Currency and periods',
  costCenters: 'Cost centers',
  policy: 'Policy',
  roles: 'Roles',
};

/**
 * Summarise getSetupStatus steps.
 */
export function setupProgress(steps: SetupSteps | null | undefined): { done: number; total: number; complete: boolean; missing: string[] } {
  // Cast: Object.keys is typed string[], but these are exactly STEP_TITLES' keys.
  const keys = Object.keys(STEP_TITLES) as SetupStep[];
  const missing = keys.filter((k) => !(steps && steps[k])).map((k) => STEP_TITLES[k]);
  return { done: keys.length - missing.length, total: keys.length, complete: missing.length === 0, missing };
}

/**
 * Optional text/account values: a cleared field is sent as '' (never undefined),
 * because JSON drops undefined keys and the server would then keep the OLD
 * value. The server reads '' as "clear this setting".
 */
const optional = (v: string | null | undefined) => (v === undefined || v === null ? '' : String(v).trim());

/**
 * Turn the cost-center form rows into the saveSettings payload.
 * The budget is sent with the period it belongs to, {period, amount}, where
 * period is a label such as 2027-Q1 or 2027-02 ('' = the current period).
 * Codes that are no longer in the list are deactivated by the server.
 */
export function buildCostCentersPayload(rows: CostCenterRow[]) {
  return {
    costCenters: rows.map((r) => ({
      code: String(r.code || '').trim().toUpperCase(),
      name: String(r.name || '').trim(),
      ownerAccountId: r.ownerAccountId,
      financeAccountId: optional(r.financeAccountId),
      groups: parseList(r.groups),
      budget: { period: optional(r.period), amount: parseAmount(r.budget) },
    })),
  };
}

/** Turn the roles form into the saveSettings payload (cleared optionals = ''). */
export function buildRolesPayload(f: RolesForm) {
  return {
    procurementGroup: String(f.procurementGroup || '').trim(),
    financeGroup: optional(f.financeGroup),
    defaultFinanceAccountId: f.defaultFinanceAccountId,
    securityAccountId: optional(f.securityAccountId),
    executiveAccountId: optional(f.executiveAccountId),
    reminderHours: Number(f.reminderHours),
    matchTolerancePct: Number(f.matchTolerancePct),
  };
}

/**
 * The policy preview needs a real request amount: above zero (a zero total is
 * blocked by policy anyway, so previewing it says nothing useful).
 * @returns error message or null when valid
 */
export function validatePreviewAmount(text: string): string | null {
  const amount = parseAmount(text);
  return amount > 0 ? null : 'Enter an amount above 0.';
}

/** The people the demo data is built around (seedDemoData accounts keys). */
export const DEMO_ACCOUNT_ROLES: { key: DemoRole; label: string }[] = [
  { key: 'requester', label: 'Requester' },
  { key: 'designOwner', label: 'Design cost center owner' },
  { key: 'engineeringOwner', label: 'Engineering cost center owner' },
  { key: 'marketingOwner', label: 'Marketing cost center owner' },
  { key: 'finance', label: 'Finance approver' },
  { key: 'procurement', label: 'Procurement officer' },
];

/**
 * seedDemoData payload. Only chosen people are sent: the server fills every
 * empty role with the admin who clicked the button.
 * @param picked role key -> accountId ('' = not chosen)
 */
export function buildSeedPayload(picked: DemoPeople | null | undefined): { accounts: DemoPeople } {
  const accounts: DemoPeople = {};
  DEMO_ACCOUNT_ROLES.forEach(({ key }) => {
    const id = picked && typeof picked[key] === 'string' ? picked[key].trim() : '';
    if (id) accounts[key] = id;
  });
  return { accounts };
}

/**
 * Label of the budget period that contains `date`, in the install's period
 * type: '2026-Q4' (quarter) or '2026-12' (month). Mirrors periodFor in the
 * domain layer; the admin page prefers the `period` getSettings returns and
 * only falls back to this (for example before settings have loaded).
 *
 * @param [date] defaults to now (UTC calendar)
 */
export function currentPeriodLabel(periodType: PeriodType, date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (periodType === 'month') return `${year}-${String(month).padStart(2, '0')}`;
  return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/**
 * The text a demo-mode toggle shows, and the warning banners use. One place,
 * so the wording stays the same on the admin page and the issue panel.
 */
export const DEMO_MODE_LABEL =
  'Demo mode: lets one person play every role (requester, approver, finance, procurement). For testing and demos only; turns off segregation-of-duties checks';

/** Payload for saveSettings that switches demo mode. */
export function buildDemoModePayload(enabled: boolean) {
  return { step: 'demoMode', payload: { enabled: enabled === true } };
}
