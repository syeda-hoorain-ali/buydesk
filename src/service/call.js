/**
 * The per-call context ("call") every use case receives.
 *
 * It bundles: the repositories and ports, the caller (ctx), the current time,
 * the install configuration, money converters for the install currency, a
 * lazily-loaded and cached description of the caller's roles, and an audit
 * helper. Building it once per service call keeps each use case short.
 */
import { formatMoney, fromMinor, todayUtc, toMinor } from '../domain/index.js';
import { buildConfig } from './config.js';
import { fail } from './errors.js';

export const SOURCES = Object.freeze(['rovo', 'mcp', 'panel', 'system']);

/** The identity used by scheduled jobs (no human caller). */
export const SYSTEM_CTX = Object.freeze({ accountId: 'system', source: 'system' });

/**
 * Check the caller context. accountId is the ONLY identity ever used; it comes
 * from the Forge platform context, never from tool inputs.
 */
export function validateCtx(ctx) {
  if (!ctx || typeof ctx.accountId !== 'string' || !ctx.accountId.trim()) {
    throw fail('FORBIDDEN', 'Could not tell who is calling. Please sign in and try again.');
  }
  if (!SOURCES.includes(ctx.source)) throw fail('VALIDATION', `source: must be one of ${SOURCES.join(', ')}.`);
  const clientLabel = typeof ctx.clientLabel === 'string' && ctx.clientLabel.trim() ? ctx.clientLabel.trim().slice(0, 120) : null;
  return { accountId: ctx.accountId, source: ctx.source, clientLabel };
}

/** Ask Jira, but treat any failure as the safe answer (fail closed). */
async function safely(promiseFactory, fallback) {
  try {
    return await promiseFactory();
  } catch {
    return fallback;
  }
}

/**
 * Build the call object.
 * @param {object} deps { repos, jira, llm, clock, appId? }
 * @param {object} rawCtx caller context
 */
export async function createCall(deps, rawCtx) {
  const ctx = validateCtx(rawCtx);
  const now = deps.clock.now();
  const cfg = buildConfig(await deps.repos.settings.getAll());
  let rolesPromise = null;

  const call = {
    ...deps,
    ctx,
    now,
    today: todayUtc(now),
    cfg,

    /** Decimal amount (install currency) -> integer minor units. */
    toMinor: (amount) => toMinor(amount, call.cfg.decimals),
    /** Integer minor units -> decimal amount. */
    dec: (minor) => (minor === null || minor === undefined ? null : fromMinor(minor, call.cfg.decimals)),
    /** "$6,250.00" style text for messages. */
    fmt: (minor) => formatMoney(minor, call.cfg.currency, 'en-US', call.cfg.decimals),

    /**
     * The caller's roles, loaded once per call:
     * { isAdmin, isFinance, isProcurement, groups, privileged }
     * privileged = may read every request (procurement, finance, admin; spec 11.1).
     */
    roles() {
      if (!rolesPromise) rolesPromise = loadRoles(call, ctx.accountId);
      return rolesPromise;
    },

    /** Re-read settings after this call changed them (seed). Roles are re-derived too. */
    async reloadConfig() {
      call.cfg = buildConfig(await deps.repos.settings.getAll());
      rolesPromise = null;
    },

    /** Append an audit event for this caller. */
    audit(event) {
      return deps.repos.audit.append({
        at: now,
        actorAccountId: ctx.accountId,
        source: ctx.source,
        clientLabel: ctx.clientLabel,
        ...event,
        requestId: event.request?.id ?? event.requestId ?? null,
        requestNo: event.request?.requestNo ?? event.requestNo ?? null,
      });
    },
  };
  return call;
}

/**
 * Work out what an account is allowed to do.
 * Finance = member of the Finance group, the default Finance approver, an
 * account listed in roles.financeAccountIds, or the finance approver of any
 * cost center (spec 11.1). Procurement = member of the Procurement group or
 * listed in roles.procurementAccountIds.
 */
export async function loadRoles(call, accountId) {
  if (accountId === 'system') {
    return { isAdmin: false, isFinance: false, isProcurement: false, groups: [], privileged: true, isSystem: true };
  }
  const { roles } = call.cfg;
  const [groups, isAdmin, costCenters] = await Promise.all([
    safely(() => call.jira.getGroups(accountId), []),
    safely(() => call.jira.isAdmin(accountId), false),
    call.repos.costCenters.list(),
  ]);
  const groupList = Array.isArray(groups) ? groups : [];
  const isFinance = groupList.includes(roles.financeGroup)
    || roles.defaultFinanceAccountId === accountId
    || (roles.financeAccountIds ?? []).includes(accountId)
    || costCenters.some((cc) => cc.financeAccountId === accountId);
  const isProcurement = groupList.includes(roles.procurementGroup) || (roles.procurementAccountIds ?? []).includes(accountId);
  return { isAdmin: isAdmin === true, isFinance, isProcurement, groups: groupList, privileged: isAdmin === true || isFinance || isProcurement, isSystem: false };
}
