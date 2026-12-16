/**
 * Build every repository over one db port.
 *
 *   import { createRepos } from './db/index.js';
 *   const repos = createRepos(db);
 *   await repos.requests.getByNo('BD-0001');
 *
 * `newId` is injectable so tests can produce predictable ids; production uses
 * crypto.randomUUID() (no AUTO_INCREMENT in the schema).
 */
import { randomUUID } from 'node:crypto';
import { assertDbPort } from './port.js';
import { createApprovalStepsRepo } from './repos/approvalSteps.js';
import { createAuditRepo } from './repos/audit.js';
import { createBudgetsRepo } from './repos/budgets.js';
import { createCostCentersRepo } from './repos/costCenters.js';
import { createCountersRepo } from './repos/counters.js';
import { createLinesRepo } from './repos/lines.js';
import { createOutboxRepo } from './repos/outbox.js';
import { createPurchaseOrdersRepo } from './repos/purchaseOrders.js';
import { createQuotesRepo } from './repos/quotes.js';
import { createReceiptsRepo } from './repos/receipts.js';
import { createRequestsRepo } from './repos/requests.js';
import { createSettingsRepo } from './repos/settings.js';

/**
 * @param {{query:Function, exec:Function}} db
 * @param {{newId?:()=>string}} [opts]
 */
export function createRepos(db, opts = {}) {
  assertDbPort(db);
  const newId = opts.newId ?? randomUUID;
  const counters = createCountersRepo(db);
  return {
    newId,
    settings: createSettingsRepo(db),
    costCenters: createCostCentersRepo(db),
    budgets: createBudgetsRepo(db),
    requests: createRequestsRepo(db),
    lines: createLinesRepo(db),
    quotes: createQuotesRepo(db),
    approvalSteps: createApprovalStepsRepo(db),
    purchaseOrders: createPurchaseOrdersRepo(db),
    receipts: createReceiptsRepo(db),
    counters,
    audit: createAuditRepo(db, counters, newId),
    outbox: createOutboxRepo(db),
  };
}
