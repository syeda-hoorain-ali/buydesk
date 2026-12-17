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

/** Sources a PERSON's call can come from. 'system' is reserved for the internal job path. */
export const SOURCES = Object.freeze(['rovo', 'mcp', 'panel']);

/** The reserved actor id written to the audit trail for scheduled jobs. */
export const SYSTEM_ACCOUNT_ID = 'system';

/**
 * The identity used by scheduled jobs (no human caller). It is only ever
 * built by the service wrapper itself (src/service/index.js) for the job
 * methods called WITHOUT a ctx; a ctx coming from outside can never become it.
 */
export const SYSTEM_CTX = Object.freeze({ accountId: SYSTEM_ACCOUNT_ID, source: 'system' });

/**
 * What a real Atlassian account id looks like:
 *  - legacy: 24 hex characters, e.g. 5b10a2844c20165700ede21g style ids
 *  - current: "<numeric prefix>:<uuid>", e.g. 712020:3f1c...-....
 *  - JSM portal customers: "qm:<uuid>:<uuid>"
 * Anything else (empty, 'system', 'admin', free text) is refused, so a bug or
 * a crafted context can never smuggle in the reserved system identity.
 */
const ACCOUNT_ID = /^(?:[0-9a-f]{24}|\d{1,10}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|qm:[0-9a-f-]{36}:[0-9a-f-]{36})$/i;

/** True when `value` is shaped like an Atlassian account id (see ACCOUNT_ID). */
export function isAccountId(value) {
  return typeof value === 'string' && value !== SYSTEM_ACCOUNT_ID && ACCOUNT_ID.test(value);
}

/**
 * Check the caller context. accountId is the ONLY identity ever used; it comes
 * from the Forge platform context, never from tool inputs.
 * @param {object} ctx caller context
 * @param {{internal?:boolean}} [opts] internal = the wrapper's own job path (SYSTEM_CTX)
 */
export function validateCtx(ctx, { internal = false } = {}) {
  if (internal) return { accountId: SYSTEM_ACCOUNT_ID, source: 'system', clientLabel: null, isSystem: true };
  if (!ctx || !isAccountId(ctx.accountId)) {
    throw fail('FORBIDDEN', 'Could not tell who is calling. Please sign in and try again.');
  }
  if (!SOURCES.includes(ctx.source)) throw fail('VALIDATION', `source: must be one of ${SOURCES.join(', ')}.`);
  const clientLabel = typeof ctx.clientLabel === 'string' && ctx.clientLabel.trim() ? ctx.clientLabel.trim().slice(0, 120) : null;
  return { accountId: ctx.accountId, source: ctx.source, clientLabel, isSystem: false };
}

/** Ask Jira, but treat any failure as the safe answer (fail closed). */
async function safely(promiseFactory, fallback) {
  try {
    return await promiseFactory();
  } catch {
    return fallback;
  }
}

/** Audit payloads are capped so one event can never grow without bound. */
const MAX_AUDIT_PAYLOAD_CHARS = 8000;

/**
 * Build the call object.
 * @param {object} deps { repos, jira, llm, clock, appId? }
 * @param {object} rawCtx caller context
 * @param {{internal?:boolean}} [opts] internal = scheduled job path (system identity)
 */
export async function createCall(deps, rawCtx, opts = {}) {
  const ctx = validateCtx(rawCtx, opts);
  const now = deps.clock.now();
  const cfg = buildConfig(await deps.repos.settings.getAll());
  let rolesPromise = null;
  // Per-call memo of Jira look-ups, so one call never asks Jira the same question twice.
  const groupsMemo = new Map();
  const namesMemo = new Map();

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

    /** Jira groups of an account, asked at most once per call (fail closed: []). */
    groupsOf(accountId) {
      if (!groupsMemo.has(accountId)) {
        groupsMemo.set(accountId, safely(async () => {
          const groups = await deps.jira.getGroups(accountId);
          return Array.isArray(groups) ? groups : [];
        }, []));
      }
      return groupsMemo.get(accountId);
    },

    /**
     * Display names for account ids, resolved in ONE batched Jira call per
     * call and cached: { accountId: displayName }. Unknown ids are missing
     * from the result; on any failure the result is simply empty, so callers
     * always fall back to showing the account id (spec 11.4: names are never
     * stored, only resolved when rendering).
     */
    async userNames(accountIds) {
      const wanted = [...new Set((accountIds ?? []).filter((id) => typeof id === 'string' && id && id !== SYSTEM_ACCOUNT_ID))];
      const missing = wanted.filter((id) => !namesMemo.has(id));
      if (missing.length) {
        const found = await safely(() => deps.jira.getUserNames(missing), {});
        for (const id of missing) namesMemo.set(id, (found && typeof found[id] === 'string' && found[id]) || null);
      }
      return Object.fromEntries(wanted.filter((id) => namesMemo.get(id)).map((id) => [id, namesMemo.get(id)]));
    },

    /** True once this call has written its one rate-limit-counted audit row. */
    writeCounted: false,

    /**
     * Append an audit event for this caller.
     *
     * Audit writes happen AFTER the business write committed, so a failing
     * audit insert must not turn a successful change into an error the person
     * would retry: the failure is logged and swallowed (returns null).
     * `writeCall: true` marks the one row per write call that the rate limiter
     * counts; a second one in the same call is stored as a plain event.
     * `asSystem: true` records the system as the actor (for example when an
     * inline Jira sync discovers that the work item was deleted).
     */
    async audit(event) {
      const { request, asSystem, writeCall, ...rest } = event;
      const counted = Boolean(writeCall) && !call.writeCounted && !asSystem;
      let payload = rest.payload ?? {};
      const text = JSON.stringify(payload);
      if (text.length > MAX_AUDIT_PAYLOAD_CHARS) payload = { truncated: true, preview: text.slice(0, MAX_AUDIT_PAYLOAD_CHARS) };
      try {
        const row = await deps.repos.audit.append({
          at: now,
          actorAccountId: asSystem ? SYSTEM_ACCOUNT_ID : ctx.accountId,
          source: asSystem ? 'system' : ctx.source,
          clientLabel: asSystem ? null : ctx.clientLabel,
          ...rest,
          payload,
          writeCall: counted,
          requestId: request?.id ?? rest.requestId ?? null,
          requestNo: request?.requestNo ?? rest.requestNo ?? null,
        });
        if (counted) call.writeCounted = true;
        return row;
      } catch (err) {
        console.error('BuyDesk: could not write an audit event', rest.eventType, err?.message);
        return null;
      }
    },
  };
  return call;
}

/**
 * Work out what an account is allowed to do.
 *
 * Finance comes in two flavours (spec 11.1 "the cost center's finance account
 * or a member of the Finance group"):
 *  - GLOBAL Finance (`isFinance`): member of the Finance group, the default
 *    Finance approver, or listed in roles.financeAccountIds. Sees and acts on
 *    every request.
 *  - COST-CENTER Finance (`financeCostCenterIds`): the finance account of some
 *    cost centers. Privileged ONLY for requests of those cost centers; use
 *    `isFinanceFor(roles, request)` for that check.
 * Procurement = member of the Procurement group or listed in
 * roles.procurementAccountIds.
 * `ownedCostCenterIds` / `memberCostCenterIds` (owner, or mapped by Jira group)
 * decide whose budget figures the caller may see.
 *
 * Only the internal job path (ctx.isSystem) gets the system roles; an
 * accountId of 'system' from outside never reaches this function
 * (validateCtx refuses it).
 */
export async function loadRoles(call, accountId) {
  if (call.ctx.isSystem) {
    return {
      isAdmin: false, isFinance: false, isProcurement: false, groups: [], privileged: true, isSystem: true,
      financeCostCenterIds: [], ownedCostCenterIds: [], memberCostCenterIds: [],
    };
  }
  const { roles } = call.cfg;
  const [groupList, isAdmin, costCenters, mapping] = await Promise.all([
    call.groupsOf(accountId),
    safely(() => call.jira.isAdmin(accountId), false),
    // listAll: a removed (deactivated) cost center's finance account still oversees its old requests.
    call.repos.costCenters.listAll(),
    call.repos.costCenters.listGroups(),
  ]);
  const isFinance = Boolean(roles.financeGroup && groupList.includes(roles.financeGroup))
    || roles.defaultFinanceAccountId === accountId
    || (roles.financeAccountIds ?? []).includes(accountId);
  const isProcurement = Boolean(roles.procurementGroup && groupList.includes(roles.procurementGroup))
    || (roles.procurementAccountIds ?? []).includes(accountId);
  const financeCostCenterIds = costCenters.filter((cc) => cc.financeAccountId === accountId).map((cc) => cc.id);
  const ownedCostCenterIds = costCenters.filter((cc) => cc.ownerAccountId === accountId).map((cc) => cc.id);
  const memberCostCenterIds = [...new Set(mapping.filter((m) => groupList.includes(m.groupName)).map((m) => m.costCenterId))];
  return {
    isAdmin: isAdmin === true,
    isFinance,
    isProcurement,
    groups: groupList,
    privileged: isAdmin === true || isFinance || isProcurement,
    isSystem: false,
    financeCostCenterIds,
    ownedCostCenterIds,
    memberCostCenterIds,
  };
}

/** Global Finance, or the finance account of this request's cost center. */
export function isFinanceFor(roles, request) {
  return Boolean(roles.isFinance || (request && roles.financeCostCenterIds?.includes(request.costCenterId)));
}

/**
 * May the caller see budget figures of this cost center? Privileged roles see
 * all; others only the cost centers they own, are finance for, or belong to
 * through a mapped Jira group (FR-06; company-wide figures stay private).
 */
export function canSeeBudget(roles, costCenterId) {
  if (roles.privileged) return true;
  return [roles.financeCostCenterIds, roles.ownedCostCenterIds, roles.memberCostCenterIds].some((ids) => ids?.includes(costCenterId));
}
