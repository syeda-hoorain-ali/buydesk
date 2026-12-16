/**
 * Who may see and change a request (spec 11.1).
 *
 * Reading: the requester, anyone who holds or decided an approval step, and
 * Procurement, Finance and Jira admins. Everyone else gets NOT_FOUND, exactly
 * like a request that does not exist, so request numbers cannot be probed.
 */
import { validateString } from '../domain/index.js';
import { fail, notFound } from './errors.js';

/** True when the caller may read this request. */
export async function canRead(call, request) {
  if (request.requesterAccountId === call.ctx.accountId) return true;
  const roles = await call.roles();
  if (roles.privileged) return true;
  const steps = await call.repos.approvalSteps.listByRequest(request.id);
  return steps.some((s) => s.approverId === call.ctx.accountId || s.decidedBy === call.ctx.accountId);
}

/**
 * Load the request named by `input.requestNo` (or `input.issueKey`, which the
 * issue panel uses) and check the caller may read it.
 * @returns {Promise<object>} the request row
 */
export async function loadVisibleRequest(call, input) {
  const requestNo = validateString('requestNo', input.requestNo, { max: 16, required: false });
  const issueKey = validateString('issueKey', input.issueKey, { max: 32, required: false });
  if (!requestNo && !issueKey) throw fail('VALIDATION', 'requestNo: is required (for example BD-0001).');
  const request = requestNo ? await call.repos.requests.getByNo(requestNo) : await call.repos.requests.getByIssueKey(issueKey);
  const label = requestNo ? `Request ${requestNo.toUpperCase()}` : `A BuyDesk request for ${issueKey.toUpperCase()}`;
  if (!request || !(await canRead(call, request))) throw notFound(label);
  // In the issue panel, also respect Jira's own browse permission (spec 11.1).
  if (call.ctx.source === 'panel' && request.issueKey && typeof call.jira.canBrowse === 'function') {
    let browse = false;
    try {
      browse = await call.jira.canBrowse(call.ctx.accountId, request.issueKey);
    } catch {
      browse = false;
    }
    if (!browse) throw notFound(label);
  }
  return request;
}

/** Only the requester may do this (edit, submit, cancel a draft). */
export function requireRequester(call, request, action) {
  if (request.requesterAccountId !== call.ctx.accountId) {
    throw fail('FORBIDDEN', `Only the requester can ${action} ${request.requestNo}.`, { request });
  }
}

/** People only: agents over MCP may prepare but never decide (FR-12, FR-26). */
export function requirePerson(call, action, request) {
  if (call.ctx.source === 'mcp' || call.ctx.source === 'system') {
    throw fail('FORBIDDEN', `Only a person can ${action}. Open the request in Jira or ask the BuyDesk agent in Rovo.`, { request });
  }
}
