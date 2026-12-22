/**
 * Build every repository over one db port.
 *
 *   import { createRepos } from './db/index';
 *   const repos = createRepos(db);
 *   await repos.requests.getByNo('BD-0001');
 *
 * `newId` is injectable so tests can produce predictable ids; production uses
 * crypto.randomUUID() (no AUTO_INCREMENT in the schema).
 */
import { randomUUID } from 'node:crypto';
import { assertDbPort } from './port';
import type { Db } from './port';
import { createApprovalStepsRepo } from './repos/approvalSteps';
import { createAuditRepo } from './repos/audit';
import { createBudgetsRepo } from './repos/budgets';
import { createCostCentersRepo } from './repos/costCenters';
import { createCountersRepo } from './repos/counters';
import { createLinesRepo } from './repos/lines';
import { createOutboxRepo } from './repos/outbox';
import { createPurchaseOrdersRepo } from './repos/purchaseOrders';
import { createQuotesRepo } from './repos/quotes';
import { createReceiptsRepo } from './repos/receipts';
import { createRequestsRepo } from './repos/requests';
import { createSettingsRepo } from './repos/settings';

/**
 * @param db
 * @param [opts]
 */
export function createRepos(db: Db, opts: { newId?: () => string } = {}) {
  assertDbPort(db);
  const newId: () => string = opts.newId ?? randomUUID;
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
    audit: createAuditRepo(db, newId),
    outbox: createOutboxRepo(db),
  };
}

/** All repositories, as handed to the services. */
export type Repos = ReturnType<typeof createRepos>;
