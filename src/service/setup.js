/**
 * Setup use cases (admin page, spec 9.3): status, read and save settings.
 */
import { periodFor, validateDate, validateString } from '../domain/index.js';
import { ADMIN_PAGE_HINT, SETUP_STEPS, defaultDecimalPolicy } from './config.js';
import { fail } from './errors.js';

/** Fallback app id (from manifest.yml) for the MCP endpoint URL; createServices({appId}) overrides it. */
export const DEFAULT_APP_ID = '302b3ff4-ed28-496d-949f-a8477593d6ea';

/** Admin-only guard; refused attempts are audited by the wrapper. */
export async function requireAdmin(call, action) {
  const roles = await call.roles();
  if (!roles.isAdmin) throw fail('FORBIDDEN', `Only a Jira admin can ${action}.`);
}

/** getSetupStatus: which of the five steps are done (anyone may ask). */
export async function getSetupStatus(call) {
  const steps = Object.fromEntries(SETUP_STEPS.map((s) => [s, call.cfg.setupSteps[s] === true]));
  return {
    steps,
    complete: call.cfg.complete,
    missing: SETUP_STEPS.filter((s) => !steps[s]),
    message: call.cfg.complete ? 'Setup is complete.' : `Setup is incomplete. ${ADMIN_PAGE_HINT}`,
  };
}

/** Cost centers with groups and the current-period budget, in the admin's decimal shape. */
async function costCentersForAdmin(call) {
  const [all, groups] = await Promise.all([call.repos.costCenters.list(), call.repos.costCenters.listGroups()]);
  const period = periodFor(call.today, call.cfg.periodType);
  const result = [];
  for (const cc of all) {
    const budget = await call.repos.budgets.get(cc.id, period.start);
    result.push({
      code: cc.code,
      name: cc.name,
      ownerAccountId: cc.ownerAccountId,
      financeAccountId: cc.financeAccountId,
      groups: groups.filter((g) => g.costCenterId === cc.id).map((g) => g.groupName),
      budget: budget ? call.dec(budget.amountMinor) : null,
      period: period.label,
      isDemo: cc.isDemo,
    });
  }
  return result;
}

/**
 * getSettings: admins get everything; other users only what the UI needs to
 * format amounts.
 */
export async function getSettings(call) {
  const roles = await call.roles();
  const raw = call.cfg.raw;
  const base = {
    currency: call.cfg.currency,
    periodType: call.cfg.periodType,
    configured: call.cfg.complete,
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

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function nonNegative(field, v) {
  if (!isNum(v) || v < 0) throw fail('VALIDATION', `${field}: must be a number of 0 or more.`);
  return v;
}

function optionalAccount(field, v) {
  if (v === undefined || v === null || v === '') return null;
  return validateString(field, v, { max: 128 });
}

function stringList(field, v, max = 50) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max) throw fail('VALIDATION', `${field}: must be a list of at most ${max} names.`);
  return v.map((s, i) => validateString(`${field}[${i}]`, s, { max: 255 }));
}

function cleanProject(p) {
  const projectKey = validateString('projectKey', p.projectKey, { max: 10 }).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey)) throw fail('VALIDATION', 'projectKey: must be a Jira project key such as BUY.');
  return { projectKey, workType: validateString('workType', p.workType, { max: 64 }) };
}

function cleanCurrency(p) {
  const code = validateString('code', p.code, { max: 3 }).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw fail('VALIDATION', 'code: must be a three-letter currency code such as USD.');
  const periodType = p.periodType ?? 'quarter';
  if (!['quarter', 'month'].includes(periodType)) throw fail('VALIDATION', 'periodType: must be quarter or month.');
  const firstPeriod = p.firstPeriod ? validateDate('firstPeriod', p.firstPeriod) : null;
  return { code, periodType, firstPeriod };
}

function cleanPolicy(p) {
  const days = (field, v, fallback) => {
    if (v === undefined || v === null) return fallback;
    if (!Number.isInteger(v) || v < 0 || v > 365) throw fail('VALIDATION', `${field}: must be a whole number of days from 0 to 365.`);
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

function cleanRoles(p, current) {
  const hours = p.reminderHours ?? current.reminderHours;
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) throw fail('VALIDATION', 'reminderHours: must be a whole number of hours from 1 to 720.');
  const tolerance = p.matchTolerancePct ?? current.matchTolerancePct;
  if (!isNum(tolerance) || tolerance < 0 || tolerance > 100) throw fail('VALIDATION', 'matchTolerancePct: must be a percentage from 0 to 100.');
  const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
  return {
    ...current,
    procurementGroup: p.procurementGroup !== undefined ? validateString('procurementGroup', p.procurementGroup, { max: 255, required: false }) ?? null : current.procurementGroup,
    financeGroup: p.financeGroup !== undefined ? validateString('financeGroup', p.financeGroup, { max: 255, required: false }) ?? null : current.financeGroup,
    defaultFinanceAccountId: p.defaultFinanceAccountId !== undefined ? optionalAccount('defaultFinanceAccountId', p.defaultFinanceAccountId) : current.defaultFinanceAccountId,
    securityAccountId: p.securityAccountId !== undefined ? optionalAccount('securityAccountId', p.securityAccountId) : current.securityAccountId,
    executiveAccountId: p.executiveAccountId !== undefined ? optionalAccount('executiveAccountId', p.executiveAccountId) : current.executiveAccountId,
    procurementAccountIds: p.procurementAccountIds !== undefined ? stringList('procurementAccountIds', p.procurementAccountIds) : current.procurementAccountIds,
    financeAccountIds: p.financeAccountIds !== undefined ? stringList('financeAccountIds', p.financeAccountIds) : current.financeAccountIds,
    reminderHours: hours,
    matchTolerancePct: tolerance,
    allowSamePersonTwice: bool(p.allowSamePersonTwice, current.allowSamePersonTwice),
    allowPoCreatorReceipt: bool(p.allowPoCreatorReceipt, current.allowPoCreatorReceipt),
  };
}

/** Upsert the cost centers, their group mapping and the current-period budget. */
async function saveCostCenters(call, payload) {
  const list = payload.costCenters;
  if (!Array.isArray(list) || list.length < 1 || list.length > 100) throw fail('VALIDATION', 'costCenters: provide 1 to 100 cost centers.');
  const period = periodFor(call.today, call.cfg.periodType);
  const cleaned = list.map((cc, i) => {
    const code = validateString(`costCenters[${i}].code`, cc.code, { max: 32 }).toUpperCase();
    if (!/^[A-Z0-9_-]+$/.test(code)) throw fail('VALIDATION', `costCenters[${i}].code: use letters, digits, - or _.`);
    return {
      code,
      name: validateString(`costCenters[${i}].name`, cc.name, { max: 120 }),
      ownerAccountId: validateString(`costCenters[${i}].ownerAccountId`, cc.ownerAccountId, { max: 128 }),
      financeAccountId: optionalAccount(`costCenters[${i}].financeAccountId`, cc.financeAccountId),
      groups: stringList(`costCenters[${i}].groups`, cc.groups),
      budgetMinor: cc.budget === undefined || cc.budget === null ? null : call.toMinor(nonNegative(`costCenters[${i}].budget`, cc.budget)),
    };
  });
  for (const cc of cleaned) {
    let row = await call.repos.costCenters.getByCode(cc.code);
    if (row) {
      await call.repos.costCenters.update({ ...row, name: cc.name, ownerAccountId: cc.ownerAccountId, financeAccountId: cc.financeAccountId });
    } else {
      row = { id: call.repos.newId(), ...cc };
      await call.repos.costCenters.insert(row);
    }
    await call.repos.costCenters.setGroups(row.id, cc.groups);
    if (cc.budgetMinor !== null) {
      await call.repos.budgets.upsert({ id: call.repos.newId(), costCenterId: row.id, periodStart: period.start, periodEnd: period.end, amountMinor: cc.budgetMinor });
    }
  }
  return cleaned.map((c) => c.code);
}

/**
 * saveSettings {step, payload}: admin only. Marks the step done and audits
 * the change with old and new values.
 */
export async function saveSettings(call, input) {
  await requireAdmin(call, 'change BuyDesk settings');
  const { step } = input;
  const payload = input.payload ?? {};
  if (!SETUP_STEPS.includes(step)) throw fail('VALIDATION', `step: must be one of ${SETUP_STEPS.join(', ')}.`);
  if (typeof payload !== 'object' || Array.isArray(payload)) throw fail('VALIDATION', 'payload: must be an object.');
  const before = call.cfg.raw[step] ?? null;
  let after;
  if (step === 'costCenters') after = { codes: await saveCostCenters(call, payload) };
  else {
    if (step === 'project') after = cleanProject(payload);
    if (step === 'currency') after = cleanCurrency(payload);
    if (step === 'policy') after = cleanPolicy(payload);
    if (step === 'roles') after = cleanRoles(payload, call.cfg.roles);
    await call.repos.settings.set(step, after, call.now);
  }
  const setupSteps = { ...call.cfg.setupSteps, [step]: true };
  await call.repos.settings.set('setupSteps', setupSteps, call.now);
  await call.audit({ eventType: 'SETTINGS_CHANGED', writeCall: true, payload: { step, before, after } });
  return { step, saved: after, setupSteps, complete: SETUP_STEPS.every((s) => setupSteps[s]) };
}
