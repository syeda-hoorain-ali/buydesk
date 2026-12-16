/**
 * Ports the services depend on. Production implementations live in
 * src/forge/ports/*; tests pass fakes (test/service/fakes.js).
 *
 * jira = {
 *   createIssue({projectKey, workType, summary, labels, description}) -> Promise<{key}>
 *   setStateLabel(issueKey, state)            // state is a request status, e.g. 'PENDING_APPROVAL';
 *                                             // the port turns it into the label stateLabel(state)
 *   addComment(issueKey, text, mentionAccountId?)
 *   getGroups(accountId) -> Promise<string[]>
 *   isAdmin(accountId) -> Promise<boolean>
 *   canBrowse(accountId, issueKey) -> Promise<boolean>
 *   issueExists(issueKey) -> Promise<boolean>            // false only when Jira answers 404
 *   findIssueByRequestNo(requestNo) -> Promise<{key}|null> // JQL: labels = buydesk AND summary ~ "[BD-0001]"
 *   getUserNames(accountIds[]) -> Promise<{[accountId]: displayName}>  // batched; unknown ids missing
 *   isAccountActive?(accountId) -> Promise<boolean>     // OPTIONAL: false marks "approver unavailable"
 * }
 * Errors thrown by the Jira port carry `status` (HTTP status) when Jira
 * answered; a 404 on a label or comment write is checked with issueExists and,
 * if the work item is gone, the request is cancelled (WORK_ITEM_REMOVED).
 * llm   = { explainQuotes(rankedJson) -> Promise<string|null> }   // null on any failure
 * clock = { now() -> Date }
 *
 * The services treat every Jira read as fail-closed (an error means "no").
 */

/**
 * The single Jira state label for a status (spec section 5):
 * 'PENDING_APPROVAL' -> 'bd-pending-approval'.
 * @param {string} state
 */
export function stateLabel(state) {
  return `bd-${String(state).toLowerCase().replaceAll('_', '-')}`;
}

/** Label every BuyDesk work item carries (FR-02). */
export const BUYDESK_LABEL = 'buydesk';

/**
 * Throw early if a required port is missing, so wiring mistakes surface at
 * start-up instead of in the middle of a user's request.
 */
export function assertPorts({ jira, llm, clock }) {
  const need = {
    jira: ['createIssue', 'setStateLabel', 'addComment', 'getGroups', 'isAdmin', 'canBrowse', 'issueExists', 'findIssueByRequestNo', 'getUserNames'],
    llm: ['explainQuotes'],
    clock: ['now'],
  };
  const ports = { jira, llm, clock };
  for (const [name, methods] of Object.entries(need)) {
    for (const m of methods) {
      if (typeof ports[name]?.[m] !== 'function') throw new Error(`Port ${name}.${m}() is required.`);
    }
  }
}
