/**
 * Resolve which cost center a request belongs to (FR-03): an explicit code or
 * name, or else the single cost center mapped to one of the requester's Jira
 * groups. None or several -> VALIDATION listing up to 5 valid codes (11.6).
 */
import type { CostCenter } from '../db/types';
import type { Call } from './call';
import { fail } from './errors';

/** Cost center as responses show it. */
export type CostCenterView = Pick<CostCenter, 'code' | 'name' | 'ownerAccountId' | 'financeAccountId'>;

function validCodes(all: readonly CostCenter[]): string {
  return all.slice(0, 5).map((c) => c.code).join(', ');
}

/** Find a cost center by code or name (case-insensitive); throws VALIDATION when unknown. */
export async function findCostCenter(call: Call, text: unknown): Promise<CostCenter> {
  const all = await call.repos.costCenters.list();
  const wanted = String(text).trim().toLowerCase();
  const match = all.find((c) => c.code.toLowerCase() === wanted) ?? all.find((c) => c.name.toLowerCase() === wanted);
  if (!match) throw fail('VALIDATION', `costCenter: "${String(text).slice(0, 40)}" is not a cost center. Valid codes: ${validCodes(all) || 'none configured'}.`);
  return match;
}

/**
 * Explicit cost center, else the requester's default from group mapping.
 * @param call
 * @param text costCenter input (untrusted)
 */
export async function resolveCostCenter(call: Call, text: unknown): Promise<CostCenter> {
  if (text !== undefined && text !== null && String(text).trim() !== '') return findCostCenter(call, text);
  const [all, mapping, roles] = await Promise.all([call.repos.costCenters.list(), call.repos.costCenters.listGroups(), call.roles()]);
  const ids = new Set(mapping.filter((m) => roles.groups.includes(m.groupName)).map((m) => m.costCenterId));
  // Removing a cost center also drops its group mappings, so a mapped id is always in the active list.
  if (ids.size === 1) return all.find((c) => ids.has(c.id))!;
  const why = ids.size === 0 ? 'none of your Jira groups maps to a cost center' : 'your Jira groups map to more than one cost center';
  throw fail('VALIDATION', `costCenter: please name the cost center (${why}). Valid codes: ${validCodes(all) || 'none configured'}.`);
}

/** Decimal-free summary used in responses. */
export function costCenterView(cc: CostCenter): CostCenterView;
export function costCenterView(cc: CostCenter | null | undefined): CostCenterView | null;
export function costCenterView(cc: CostCenter | null | undefined): CostCenterView | null {
  return cc ? { code: cc.code, name: cc.name, ownerAccountId: cc.ownerAccountId, financeAccountId: cc.financeAccountId } : null;
}
