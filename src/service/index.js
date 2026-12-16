/**
 * BuyDesk service layer: `createServices({ db, jira, llm, clock })`.
 *
 * Every method has the signature `(ctx, input) -> Promise<envelope>` where
 *   ctx   = { accountId, source: 'rovo'|'mcp'|'panel'|'system', clientLabel? }
 *   input = the method's plain-object input (decimal money, YYYY-MM-DD dates)
 * and the envelope is { ok:true, data } or { ok:false, error:{code, message} }.
 * Expected failures never throw (docs/ARCHITECTURE.md); a thrown error means
 * a real bug or outage, which the Forge glue logs and reports as INTERNAL.
 *
 * The wrapper below adds the cross-cutting rules once, for every method:
 *   - ctx validation (accountId is the only identity ever used),
 *   - the NOT_CONFIGURED gate (FR-29: nothing is written until setup is done),
 *   - rate limiting of write calls (30 per account per 10 minutes),
 *   - an audit event for every refused write attempt (spec 11.5, AC-05).
 */
import { createRepos } from '../db/index.js';
import * as approval from './approval.js';
import { SYSTEM_CTX, createCall } from './call.js';
import { ADMIN_PAGE_HINT } from './config.js';
import * as draft from './draft.js';
import { fail, ok, toFailure } from './errors.js';
import * as jobs from './jobs.js';
import * as order from './order.js';
import { assertPorts } from './ports.js';
import * as quotes from './quotes.js';
import * as read from './read.js';
import * as seed from './seed.js';
import * as setup from './setup.js';

/** Rate limit (spec 7 and 11.6). */
export const RATE_LIMIT = Object.freeze({ maxWrites: 30, windowMs: 10 * 60_000 });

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
  compareQuotes: { fn: quotes.compareQuotes, write: false, gated: true },
  selectQuote: { fn: quotes.selectQuote, write: true, gated: true },
  // decide (people only; refused for source 'mcp')
  submitRequest: { fn: approval.submitRequest, write: true, gated: true },
  decideRequest: { fn: approval.decideRequest, write: true, gated: true },
  createPurchaseOrder: { fn: order.createPurchaseOrder, write: true, gated: true },
  recordReceipt: { fn: order.recordReceipt, write: true, gated: true },
  acceptVariance: { fn: order.acceptVariance, write: true, gated: true },
  // jobs (ctx optional: they run as the system identity)
  sendApprovalReminders: { fn: jobs.sendApprovalReminders, write: false, gated: false, job: true },
  repairJiraSync: { fn: jobs.repairJiraSync, write: false, gated: false, job: true },
};

export const METHOD_NAMES = Object.freeze(Object.keys(METHODS));

/** Codes for which a refused write is NOT audited: nothing happened worth recording. */
const NOT_AUDITED = ['NOT_CONFIGURED', 'CONFIRMATION_REQUIRED'];

/** Refuse writes beyond RATE_LIMIT, counted from audit rows (no extra state). */
async function enforceRateLimit(call) {
  if (call.ctx.source === 'system') return;
  const since = new Date(call.now.getTime() - RATE_LIMIT.windowMs);
  const count = await call.repos.audit.countWritesSince(call.ctx.accountId, since);
  if (count >= RATE_LIMIT.maxWrites) {
    throw fail('RATE_LIMITED', 'Too many changes in a short time (30 in 10 minutes). Please wait a few minutes and try again.');
  }
}

/** Record a refused write attempt (best effort: never hide the real answer). */
async function auditRefusal(call, method, err) {
  try {
    await call.audit({
      request: err.request,
      eventType: 'REFUSED',
      // Refused calls count toward the rate limit too, except the rate-limit refusals themselves.
      writeCall: err.code !== 'RATE_LIMITED',
      payload: { method, code: err.code, message: err.message },
    });
  } catch (auditErr) {
    console.error('Could not audit a refused call', auditErr);
  }
}

/**
 * Build the services.
 * @param {object} deps
 * @param {{query:Function, exec:Function}} deps.db db port (src/db/port.js)
 * @param {object} deps.jira Jira port   @param {object} deps.llm LLM port
 * @param {{now:()=>Date}} [deps.clock]  @param {string} [deps.appId] for the MCP endpoint URL
 * @param {boolean} [deps.rovoEnabled]   @param {()=>string} [deps.newId] id generator (tests)
 */
export function createServices({ db, jira, llm, clock = { now: () => new Date() }, appId, rovoEnabled, newId } = {}) {
  assertPorts({ jira, llm, clock });
  const repos = createRepos(db, { newId });
  const deps = { repos, jira, llm, clock, appId, rovoEnabled };

  const wrap = (name, { fn, write, gated, job }) => async (ctx, input) => {
    let call;
    try {
      call = await createCall(deps, job && !ctx ? SYSTEM_CTX : ctx);
      if (gated && !call.cfg.complete) throw fail('NOT_CONFIGURED', `BuyDesk is not set up yet. ${ADMIN_PAGE_HINT}`);
      if (write) await enforceRateLimit(call);
      const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      return ok(await fn(call, args));
    } catch (err) {
      const failure = toFailure(err);
      if (!failure) throw err;
      if (write && call && !NOT_AUDITED.includes(err.code)) await auditRefusal(call, name, err);
      return failure;
    }
  };

  return Object.fromEntries(Object.entries(METHODS).map(([name, spec]) => [name, wrap(name, spec)]));
}
