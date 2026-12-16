/**
 * Entry point referenced by manifest.yml (handler: forge/index.<name>).
 * Re-exports every Rovo action handler, the UI resolver and the jobs.
 */
import { handlers } from './actions.js';
import { buildResolver } from './resolvers.js';
import { migrate, remind, repair } from './jobs.js';

// Explicit named exports so the Forge linter can see every handler the manifest points at.
export const getBudgetStatus = handlers.getBudgetStatus;
export const checkPolicy = handlers.checkPolicy;
export const draftRequest = handlers.draftRequest;
export const addRequestLine = handlers.addRequestLine;
export const addQuote = handlers.addQuote;
export const compareQuotes = handlers.compareQuotes;
export const getRequestStatus = handlers.getRequestStatus;
export const listMyApprovals = handlers.listMyApprovals;
export const submitRequest = handlers.submitRequest;
export const decideRequest = handlers.decideRequest;
export const createPurchaseOrder = handlers.createPurchaseOrder;
export const recordReceipt = handlers.recordReceipt;

export const resolver = buildResolver();
export { migrate, remind, repair };
