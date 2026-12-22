/**
 * Ports the services depend on. Production implementations live in
 * src/forge/ports/*; tests pass fakes (test/service/fakes.js).
 *
 * jira = {
 *   createIssue({projectKey, workType, summary, labels, description}) -> Promise<{key}>
 *   setStateLabel(issueKey, state)            // state is a request status, e.g. 'PENDING_APPROVAL';
 *                                             // the port turns it into the label stateLabel(state)
 *   finishIssue(issueKey, state)              // the request ended: move the work item to a finished
 *                                             // status; does nothing when the workflow does not allow it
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

import type { RequestStatus } from '../domain/index';

/** Jira, as the services see it. Comments on each method are in the header above. */
export interface JiraPort {
  createIssue(issue: { projectKey: string; workType: string; summary: string; labels: string[]; description: string }): Promise<{ key: string }>;
  setStateLabel(issueKey: string, state: RequestStatus): Promise<unknown>;
  finishIssue(issueKey: string, state: RequestStatus): Promise<unknown>;
  addComment(issueKey: string, text: string, mentionAccountId?: string): Promise<unknown>;
  getGroups(accountId: string): Promise<string[]>;
  isAdmin(accountId: string): Promise<boolean>;
  canBrowse(accountId: string, issueKey: string): Promise<boolean>;
  issueExists(issueKey: string): Promise<boolean>;
  findIssueByRequestNo(requestNo: string): Promise<{ key: string } | null>;
  getUserNames(accountIds: string[]): Promise<Record<string, string>>;
  isAccountActive?(accountId: string): Promise<boolean>;
}

export interface LlmPort {
  /** Plain-language explanation of ranked quotes, or null on any failure. */
  explainQuotes(ranked: object): Promise<string | null>;
}

export interface Clock {
  now(): Date;
}

/**
 * The single Jira state label for a status (spec section 5):
 * 'PENDING_APPROVAL' -> 'bd-pending-approval'.
 * @param {string} state
 */
export function stateLabel(state: string): string {
  return `bd-${String(state).toLowerCase().replaceAll('_', '-')}`;
}

/** Label every BuyDesk work item carries (FR-02). */
export const BUYDESK_LABEL = 'buydesk';

/**
 * Throw early if a required port is missing, so wiring mistakes surface at
 * start-up instead of in the middle of a user's request.
 */
export function assertPorts({ jira, llm, clock }: { jira: JiraPort; llm: LlmPort; clock: Clock }): void {
  const need = {
    jira: ['createIssue', 'setStateLabel', 'finishIssue', 'addComment', 'getGroups', 'isAdmin', 'canBrowse', 'issueExists', 'findIssueByRequestNo', 'getUserNames'],
    llm: ['explainQuotes'],
    clock: ['now'],
  };
  // Look methods up by name: this check exists for untyped callers such as tests.
  const ports = { jira, llm, clock } as unknown as Record<string, Record<string, unknown> | undefined>;
  for (const [name, methods] of Object.entries(need)) {
    for (const m of methods) {
      if (typeof ports[name]?.[m] !== 'function') throw new Error(`Port ${name}.${m}() is required.`);
    }
  }
}
