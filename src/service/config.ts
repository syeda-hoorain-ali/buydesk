/**
 * Install configuration: turns the raw rows of the `settings` table into one
 * convenient object the rest of the service reads.
 *
 * Settings keys (each value is JSON) and the shapes the admin page sends:
 *   project    { projectKey, workType }
 *   currency   { code, periodType: 'quarter'|'month', firstPeriod?: 'YYYY-MM-DD' }
 *   policy     { financeAbove, executiveAbove, securityCategories[], twoQuotesAbove,
 *                threeQuotesAbove, needByWarnDays, duplicateWindowDays }   (DECIMAL amounts)
 *   roles      { procurementGroup, financeGroup, defaultFinanceAccountId, securityAccountId,
 *                executiveAccountId, reminderHours, matchTolerancePct, allowSamePersonTwice?,
 *                allowPoCreatorReceipt?, procurementAccountIds?[], financeAccountIds?[],
 *                rawTextRetentionMonths? (default 12, spec 11.4) }
 *   setupSteps { project, currency, costCenters, policy, roles }   booleans
 *   demoMode   true | false (default false). DEMO MODE lets ONE person play every
 *              role (requester, approver, Finance, Procurement) for testing and
 *              demos: the segregation-of-duties checks of spec 11.2 are relaxed and
 *              every decision that relies on that is audited with demo_mode: true.
 *              Admin only; changed with saveSettings {step: 'demoMode', payload: {enabled}}.
 * Cost centers and budgets live in their own tables.
 */
import { DEFAULT_POLICY, fromMinor, toMinor } from '../domain/index';
import type { PeriodType, Policy } from '../domain/index';

/** The `project` setting. */
export interface ProjectSetting {
  projectKey: string;
  workType?: string;
}

/** The `currency` setting. */
export interface CurrencySetting {
  code: string;
  periodType: PeriodType;
  firstPeriod?: string | null;
}

/** The `policy` setting: DECIMAL amounts, as the admin types them. */
export interface DecimalPolicy {
  financeAbove: number;
  executiveAbove: number;
  securityCategories: string[];
  twoQuotesAbove: number;
  threeQuotesAbove: number;
  needByWarnDays: number;
  duplicateWindowDays: number;
}

/** The `roles` setting, with defaults filled in. */
export interface RolesSetting {
  procurementGroup: string | null;
  financeGroup: string | null;
  defaultFinanceAccountId: string | null;
  securityAccountId: string | null;
  executiveAccountId: string | null;
  reminderHours: number;
  matchTolerancePct: number;
  allowSamePersonTwice: boolean;
  allowPoCreatorReceipt: boolean;
  procurementAccountIds: string[];
  financeAccountIds: string[];
  rawTextRetentionMonths: number;
}

export type SetupStep = 'project' | 'currency' | 'costCenters' | 'policy' | 'roles';
export type SetupSteps = Partial<Record<SetupStep, boolean>>;

/** The settings table as one object. Every key may be missing before setup. */
export interface RawSettings {
  project?: ProjectSetting | null;
  currency?: Partial<CurrencySetting> | null;
  policy?: Partial<DecimalPolicy> | null;
  roles?: Partial<RolesSetting> | null;
  setupSteps?: SetupSteps | null;
  demoMode?: unknown;
}

/** What the rest of the service reads. Built by buildConfig. */
export interface Config {
  raw: RawSettings;
  project: ProjectSetting | null;
  currency: string;
  decimals: number;
  periodType: PeriodType;
  policy: Policy;
  roles: RolesSetting;
  setupSteps: SetupSteps;
  complete: boolean;
  demoMode: boolean;
}

/** The five admin setup steps (spec 9.3). */
export const SETUP_STEPS: readonly SetupStep[] = Object.freeze<SetupStep[]>(['project', 'currency', 'costCenters', 'policy', 'roles']);

/** Where admins finish setup; named in every NOT_CONFIGURED message (FR-29). */
export const ADMIN_PAGE_HINT = 'Ask a Jira admin to finish setup on the "BuyDesk settings" admin page (Jira settings > Apps).';

/** Currencies without minor units; everything else uses 2 decimals. */
const ZERO_DECIMAL = ['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF'];

export function currencyDecimals(code: string): number {
  return ZERO_DECIMAL.includes(String(code).toUpperCase()) ? 0 : 2;
}

/** Role defaults used until the admin saves the roles step. */
export const DEFAULT_ROLES: Readonly<RolesSetting> = Object.freeze({
  procurementGroup: 'buydesk-procurement',
  financeGroup: 'buydesk-finance',
  defaultFinanceAccountId: null,
  securityAccountId: null,
  executiveAccountId: null,
  reminderHours: 48,
  matchTolerancePct: 2,
  allowSamePersonTwice: false,
  allowPoCreatorReceipt: false,
  procurementAccountIds: [],
  financeAccountIds: [],
  rawTextRetentionMonths: 12,
});

/** DEFAULT_POLICY lists exactly two tiers, the 3-quote one first; say so to the type checker. */
const DEFAULT_QUOTE_TIERS = DEFAULT_POLICY.quotes as readonly [{ aboveMinor: number; count: number }, { aboveMinor: number; count: number }];

const wholeNumberOr = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isInteger(value) ? value : fallback);

/**
 * Admin (decimal) policy -> domain policy (minor units).
 * Missing values fall back to the defaults of spec 8.1.
 */
export function toDomainPolicy(policy: Partial<DecimalPolicy> | null | undefined, decimals: number): Policy {
  const p = policy ?? {};
  const minor = (value: unknown, fallbackMinor: number) => (typeof value === 'number' && value >= 0 ? toMinor(value, decimals) : fallbackMinor);
  const [three, two] = DEFAULT_QUOTE_TIERS;
  return {
    financeAboveMinor: minor(p.financeAbove, DEFAULT_POLICY.financeAboveMinor),
    executiveAboveMinor: minor(p.executiveAbove, DEFAULT_POLICY.executiveAboveMinor),
    securityCategories: Array.isArray(p.securityCategories) ? p.securityCategories : DEFAULT_POLICY.securityCategories,
    quotes: [
      { aboveMinor: minor(p.threeQuotesAbove, three.aboveMinor), count: 3 },
      { aboveMinor: minor(p.twoQuotesAbove, two.aboveMinor), count: 2 },
    ],
    needByWarnDays: wholeNumberOr(p.needByWarnDays, DEFAULT_POLICY.needByWarnDays),
    duplicateWindowDays: wholeNumberOr(p.duplicateWindowDays, DEFAULT_POLICY.duplicateWindowDays),
  };
}

/** Domain policy defaults expressed as the admin's decimal shape (used by seed and getSettings). */
export function defaultDecimalPolicy(decimals = 2): DecimalPolicy {
  const [three, two] = DEFAULT_QUOTE_TIERS;
  return {
    financeAbove: fromMinor(DEFAULT_POLICY.financeAboveMinor, decimals),
    executiveAbove: fromMinor(DEFAULT_POLICY.executiveAboveMinor, decimals),
    securityCategories: [...DEFAULT_POLICY.securityCategories],
    twoQuotesAbove: fromMinor(two.aboveMinor, decimals),
    threeQuotesAbove: fromMinor(three.aboveMinor, decimals),
    needByWarnDays: DEFAULT_POLICY.needByWarnDays,
    duplicateWindowDays: DEFAULT_POLICY.duplicateWindowDays,
  };
}

/**
 * Build the config object from `settings.getAll()`.
 * @param {Object<string,*>} all
 */
export function buildConfig(all: RawSettings): Config {
  const currencyCode = all.currency?.code ?? 'USD';
  const decimals = currencyDecimals(currencyCode);
  const setupSteps: SetupSteps = { ...(all.setupSteps ?? {}) };
  return {
    raw: all,
    project: all.project ?? null,
    currency: currencyCode,
    decimals,
    periodType: all.currency?.periodType === 'month' ? 'month' : 'quarter',
    policy: toDomainPolicy(all.policy, decimals),
    roles: { ...DEFAULT_ROLES, ...(all.roles ?? {}) },
    setupSteps,
    complete: SETUP_STEPS.every((s) => setupSteps[s] === true),
    // Only the literal boolean true switches demo mode on (anything else = strict).
    demoMode: all.demoMode === true,
  };
}

/**
 * Is demo mode on for this install? When true, segregation-of-duties checks
 * (spec 11.2) let the same person act in several roles; callers must audit
 * every decision that relied on it with `demo_mode: true`.
 * @param {{cfg:{demoMode?:boolean}}} call
 */
export function isDemoMode(call: { cfg: { demoMode?: boolean } }): boolean {
  return call.cfg.demoMode === true;
}
