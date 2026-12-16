/**
 * Entry point referenced by manifest.yml (handler: forge/index.<name>).
 * Re-exports every Rovo action handler, the UI resolver and the jobs.
 */
import { handlers, mcpHandlers } from './actions.js';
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

// MCP twins: same logic, source hard-coded to 'mcp'.
export const getBudgetStatusMcp = mcpHandlers.getBudgetStatusMcp;
export const checkPolicyMcp = mcpHandlers.checkPolicyMcp;
export const draftRequestMcp = mcpHandlers.draftRequestMcp;
export const addRequestLineMcp = mcpHandlers.addRequestLineMcp;
export const compareQuotesMcp = mcpHandlers.compareQuotesMcp;
export const getRequestStatusMcp = mcpHandlers.getRequestStatusMcp;
export const listMyApprovalsMcp = mcpHandlers.listMyApprovalsMcp;

export const resolver = buildResolver();
export { migrate, remind, repair };
