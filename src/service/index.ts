/**
 * BuyDesk service layer: `createServices({ db, jira, llm, clock })`.
 *
 * Every method has the signature `(ctx, input) -> Promise<envelope>` where
 *   ctx   = { accountId, source: 'rovo'|'mcp'|'panel', clientLabel? }  ('system' is reserved for jobs called without a ctx)
 *   input = the method's plain-object input (decimal money, YYYY-MM-DD dates)
 * and the envelope is { ok:true, data } or { ok:false, error:{code, message} }.
 * Expected failures never throw (docs/ARCHITECTURE.md); a thrown error means
 * a real bug or outage, which the Forge glue logs and reports as INTERNAL.
 *
 * The wrapper below adds the cross-cutting rules once, for every method:
 *   - ctx validation (accountId is the only identity ever used),
 *   - the NOT_CONFIGURED gate (FR-29: nothing is written until setup is done),
 *   - rate limiting of write calls (30 per account per 10 minutes),
 *   - exactly ONE rate-limit-counted audit row per write call, whatever the
 *     outcome (success, refusal, or unexpected failure), so retries of a call
 *     that keeps crashing are limited too,
 *   - an audit event for every refused write attempt (spec 11.5, AC-05).
 *
 * Methods marked `limited` are not writes but spend a scarce resource (LLM
 * quota for compareQuotes), so they are rate-limited and counted the same way.
 */
import { createRepos } from '../db/index';
import type { Db } from '../db/port';
import * as approval from './approval';
import { SYSTEM_CTX, createCall } from './call';
import type { Call, CallerContext, Deps } from './call';
import { ADMIN_PAGE_HINT } from './config';
import * as draft from './draft';
import { fail, ok, toFailure } from './errors';
import type { Envelope, ErrorCode, ServiceError } from './errors';
import * as jobs from './jobs';
import * as order from './order';
import { assertPorts } from './ports';
import type { Clock, JiraPort, LlmPort } from './ports';
import * as quotes from './quotes';
import * as read from './read';
import * as seed from './seed';
import * as setup from './setup';

/** Rate limit (spec 7 and 11.6). */
export const RATE_LIMIT = Object.freeze({ maxWrites: 30, windowMs: 10 * 60_000 });

/**
 * One row of the method table. The wrapper hands every use case the raw input
 * object, so each XInput must accept any object (all fields optional and unknown).
 */
interface MethodSpec {
  fn: (call: Call, input: Record<string, unknown>) => Promise<unknown>;
  write: boolean;
  gated: boolean;
  limited?: boolean;
  job?: boolean;
}

/**
 * Method table. `write` = changes data (rate-limited, refusals audited);
 * `gated` = refused with NOT_CONFIGURED until setup is complete.
 */
const METHODS = {
  // setup (works before setup is complete)
  getSetupStatus: { fn: setup.getSetupStatus, write: false, gated: false },
  getSettings: { fn: setup.getSettings, write: false, gated: false },
  saveSettings: { fn: setup.saveSettings, write: true, gated: false },
  seedDemoData: { fn: seed.seedDemoData, write: true, gated: false },
  removeDemoData: { fn: seed.removeDemoData, write: true, gated: false },
  // read
  getBudgetStatus: { fn: read.getBudgetStatus, write: false, gated: true },
  checkPolicy: { fn: read.checkPolicy, write: false, gated: true },
  getRequestStatus: { fn: read.getRequestStatus, write: false, gated: true },
  listMyApprovals: { fn: read.listMyApprovals, write: false, gated: true },
  listRequests: { fn: read.listRequests, write: false, gated: true },
  getDashboard: { fn: read.getDashboard, write: false, gated: true },
  listAudit: { fn: read.listAudit, write: false, gated: true },
  exportAuditCsv: { fn: read.exportAuditCsv, write: false, gated: true },
  // draft
  draftRequest: { fn: draft.draftRequest, write: true, gated: true },
  addRequestLine: { fn: draft.addRequestLine, write: true, gated: true },
  updateRequest: { fn: draft.updateRequest, write: true, gated: true },
  removeLine: { fn: draft.removeLine, write: true, gated: true },
  cancelRequest: { fn: draft.cancelRequest, write: true, gated: true },
  // quotes
  addQuote: { fn: quotes.addQuote, write: true, gated: true },
  compareQuotes: { fn: quotes.compareQuotes, write: false, limited: true, gated: true },
  selectQuote: { fn: quotes.selectQuote, write: true, gated: true },
  // decide (people only; refused for source 'mcp')
  submitRequest: { fn: approval.submitRequest, write: true, gated: true },
  decideRequest: { fn: approval.decideRequest, write: true, gated: true },
  createPurchaseOrder: { fn: order.createPurchaseOrder, write: true, gated: true },
  recordReceipt: { fn: order.recordReceipt, write: true, gated: true },
  acceptVariance: { fn: order.acceptVariance, write: true, gated: true },
  reassignStep: { fn: approval.reassignStep, write: true, gated: true },
  // jobs (ctx optional: they run as the system identity)
  sendApprovalReminders: { fn: jobs.sendApprovalReminders, write: false, gated: false, job: true },
  repairJiraSync: { fn: jobs.repairJiraSync, write: false, gated: false, job: true },
} satisfies Record<string, MethodSpec>;

export type MethodName = keyof typeof METHODS;

/** What a service method puts in `data` when it succeeds, e.g. MethodData<'getSettings'>. */
export type MethodData<K extends MethodName> = Awaited<ReturnType<(typeof METHODS)[K]['fn']>>;

/** The finished services: every method takes (ctx, input) and resolves to an envelope with its own data type. */
export type Services = {
  [K in MethodName]: (ctx?: CallerContext | null, input?: unknown) => Promise<Envelope<MethodData<K>>>;
};

/** What createServices needs; see its comment. */
export interface ServiceOptions {
  db: Db;
  jira: JiraPort;
  llm: LlmPort;
  clock?: Clock;
  appId?: string;
  rovoEnabled?: boolean;
  newId?: () => string;
}

// Object.keys returns string[]; the table has no other keys.
export const METHOD_NAMES: readonly MethodName[] = Object.freeze(Object.keys(METHODS) as MethodName[]);

/** Codes for which a refused write is NOT audited: nothing happened worth recording. */
const NOT_AUDITED: readonly ErrorCode[] = ['NOT_CONFIGURED', 'CONFIRMATION_REQUIRED'];

/** Refuse writes beyond RATE_LIMIT, counted from audit rows (no extra state). */
async function enforceRateLimit(call: Call): Promise<void> {
  if (call.ctx.isSystem) return;
  const since = new Date(call.now.getTime() - RATE_LIMIT.windowMs);
  const count = await call.repos.audit.countWritesSince(call.ctx.accountId, since);
  if (count >= RATE_LIMIT.maxWrites) {
    throw fail('RATE_LIMITED', 'Too many changes in a short time (30 in 10 minutes). Please wait a few minutes and try again.');
  }
}

/** Record a refused write attempt (best effort: call.audit never throws). */
async function auditRefusal(call: Call, method: string, err: Pick<ServiceError, 'code' | 'message' | 'request'>): Promise<void> {
  await call.audit({
    request: err.request,
    eventType: 'REFUSED',
    // Refused calls count toward the rate limit too, except the rate-limit refusals themselves.
    writeCall: err.code !== 'RATE_LIMITED',
    payload: { method, code: err.code, message: String(err.message).slice(0, 500) },
  });
}

/**
 * Make sure a finished write call left exactly one counted row. Most use
 * cases write their own primary event with writeCall: true; calls that
 * changed nothing (an idempotent replay, compareQuotes) get a small
 * CALL_COMPLETED row so they still count toward the limit (spec 11.5: every
 * tool invocation is recorded).
 */
async function countCall(call: Call, method: string, eventType: string, extra: Record<string, unknown> = {}): Promise<void> {
  if (call.writeCounted) return;
  await call.audit({ eventType, writeCall: true, payload: { method, ...extra } });
}

/**
 * Build the services.
 * @param deps.db db port (src/db/port.ts)
 * @param deps.jira Jira port   @param deps.llm LLM port
 * @param [deps.clock]  @param [deps.appId] for the MCP endpoint URL
 * @param [deps.rovoEnabled]   @param [deps.newId] id generator (tests)
 */
export function createServices(
  // The `{}` default is for untyped callers: assertPorts then names the missing port instead of a destructuring error.
  { db, jira, llm, clock = { now: () => new Date() }, appId, rovoEnabled, newId }: ServiceOptions = {} as ServiceOptions,
): Services {
  assertPorts({ jira, llm, clock });
  const repos = createRepos(db, { newId });
  const deps: Deps = { repos, jira, llm, clock, appId, rovoEnabled };

  const wrap = (name: string, { fn, write, limited, gated, job }: MethodSpec) => async (
    ctx?: CallerContext | null, input?: unknown,
  ): Promise<Envelope<unknown>> => {
    let call: Call | undefined;
    const counted = write || limited;
    try {
      // Only the job methods, called WITHOUT a ctx by the scheduled trigger,
      // run as the system identity. Any ctx that is passed in is validated as
      // a person (an accountId of 'system' is refused there).
      call = job && !ctx ? await createCall(deps, SYSTEM_CTX, { internal: true }) : await createCall(deps, ctx);
      if (gated && !call.cfg.complete) throw fail('NOT_CONFIGURED', `BuyDesk is not set up yet. ${ADMIN_PAGE_HINT}`);
      if (counted) await enforceRateLimit(call);
      const args = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
      const result = await fn(call, args);
      if (counted && !call.ctx.isSystem) await countCall(call, name, 'CALL_COMPLETED');
      return ok(result);
    } catch (err) {
      const failure = toFailure(err);
      if (!failure) {
        // A bug or an outage: still count the attempt, so a call that keeps
        // crashing cannot be retried without limit, then let the glue log it.
        if (counted && call && !call.ctx.isSystem) await countCall(call, name, 'CALL_FAILED', { error: String((err as Error | undefined)?.message ?? err).slice(0, 300) });
        throw err;
      }
      // toFailure recognised it, so it has a known `code` (a domain error simply has no `request`).
      const refusal = err as Pick<ServiceError, 'code' | 'message' | 'request'>;
      if (counted && call && !NOT_AUDITED.includes(refusal.code)) await auditRefusal(call, name, refusal);
      return failure;
    }
  };

  // fromEntries forgets which name has which data type; METHODS is the source of both, so the cast restores it.
  return Object.fromEntries(Object.entries(METHODS).map(([name, spec]) => [name, wrap(name, spec)])) as Services;
}
