/**
 * Pure validation and payload helpers for the admin page forms.
 * Every validator returns an array of human-readable messages (empty = valid).
 * The server validates again; this is for fast feedback only.
 */
import { parseAmount } from './format.js';

/** Split "a, b ,c" into ["a","b","c"], dropping blanks. */
export function parseList(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Step 1. @param {{projectKey:string,workType:string}} f */
export function validateProjectStep(f) {
  const errors = [];
  if (!/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(String(f.projectKey || '').trim())) {
    errors.push('Project key must be 2 to 10 letters or digits, starting with a letter.');
  }
  if (!String(f.workType || '').trim()) errors.push('Work type is required.');
  return errors;
}

/** Step 2. @param {{code:string,periodType:string,firstPeriod:string}} f */
export function validateCurrencyStep(f) {
  const errors = [];
  if (!/^[A-Za-z]{3}$/.test(String(f.code || '').trim())) errors.push('Currency code must be 3 letters, for example USD.');
  if (!['quarter', 'month'].includes(f.periodType)) errors.push('Choose quarter or month.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(f.firstPeriod || '').trim())) errors.push('First period must be a date like 2026-01-01.');
  return errors;
}

/** Step 3. @param {{code:string,name:string,ownerAccountId:string,budget:string}[]} rows */
export function validateCostCenters(rows) {
  const errors = [];
  const seen = new Set();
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
  });
  return errors;
}

/** Step 4 numeric thresholds, all entered as decimals in the install currency. */
export function validatePolicyStep(f) {
  const errors = [];
  const num = (v) => parseAmount(v);
  ['financeAbove', 'executiveAbove', 'twoQuotesAbove', 'threeQuotesAbove'].forEach((k) => {
    if (!(num(f[k]) >= 0)) errors.push(`${k} must be a number of 0 or more.`);
  });
  if (num(f.executiveAbove) < num(f.financeAbove)) errors.push('Executive threshold must not be lower than the Finance threshold.');
  if (num(f.threeQuotesAbove) < num(f.twoQuotesAbove)) errors.push('The three-quote threshold must not be lower than the two-quote threshold.');
  ['needByWarnDays', 'duplicateWindowDays'].forEach((k) => {
    if (!Number.isInteger(Number(f[k])) || Number(f[k]) < 0) errors.push(`${k} must be a whole number of days.`);
  });
  return errors;
}

/**
 * Turn the policy form into the saveSettings payload (decimal amounts).
 * @param {object} f raw form strings
 */
export function buildPolicyPayload(f) {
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
export function validateRolesStep(f) {
  const errors = [];
  if (!String(f.procurementGroup || '').trim()) errors.push('Procurement group is required.');
  if (!f.defaultFinanceAccountId) errors.push('Choose a default Finance approver.');
  const hours = Number(f.reminderHours);
  if (!Number.isInteger(hours) || hours < 1) errors.push('Reminder hours must be a whole number of 1 or more.');
  const tol = Number(f.matchTolerancePct);
  if (!(tol >= 0 && tol <= 100)) errors.push('Match tolerance must be between 0 and 100 percent.');
  return errors;
}

const STEP_TITLES = {
  project: 'Project',
  currency: 'Currency and periods',
  costCenters: 'Cost centers',
  policy: 'Policy',
  roles: 'Roles',
};

/**
 * Summarise getSetupStatus steps.
 * @param {Object<string,boolean>} steps
 * @returns {{done:number,total:number,complete:boolean,missing:string[]}}
 */
export function setupProgress(steps) {
  const keys = Object.keys(STEP_TITLES);
  const missing = keys.filter((k) => !(steps && steps[k])).map((k) => STEP_TITLES[k]);
  return { done: keys.length - missing.length, total: keys.length, complete: missing.length === 0, missing };
}
