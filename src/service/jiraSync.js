/**
 * Jira side effects through an outbox (spec 8.3, 11.6).
 *
 * The SQL change is saved first. Then we write one outbox row per Jira call
 * (create work item, set state label, add comment) and try to deliver it at
 * once. If Jira is down, the row stays pending and `repairJiraSync` (an
 * hourly/daily scheduled job) retries it with exponential backoff. The user's
 * action therefore never fails just because Jira had a hiccup.
 */
import { BUYDESK_LABEL, stateLabel } from './ports.js';

export const MAX_ATTEMPTS = 10;

/** Backoff: 1, 2, 4 ... minutes, capped at 6 hours. */
export function nextAttemptAt(now, attempts) {
  const minutes = Math.min(2 ** Math.max(0, attempts - 1), 360);
  return new Date(now.getTime() + minutes * 60_000);
}

/**
 * Queue Jira writes for a request and try them right away.
 * @param {object} call
 * @param {string} requestId
 * @param {{kind:'createIssue'|'label'|'comment', text?:string, mentionAccountId?:string}[]} items
 * @returns {Promise<{delivered:number, pending:number}>}
 */
export async function syncJira(call, requestId, items) {
  const ids = [];
  for (const item of items) {
    const id = call.repos.newId();
    const { kind, ...payload } = item;
    await call.repos.outbox.insert({ id, requestId, kind, payload, createdAt: call.now });
    ids.push(id);
  }
  let delivered = 0;
  for (const id of ids) {
    const row = await call.repos.outbox.getById(id);
    if (await attempt(call, row)) delivered += 1;
  }
  return { delivered, pending: ids.length - delivered };
}

/**
 * Try one outbox row. Records the outcome on the row.
 * @returns {Promise<boolean>} true when delivered
 */
export async function attempt(call, row) {
  const attempts = row.attempts + 1;
  try {
    await deliver(call, row);
    await call.repos.outbox.markDone(row.id, attempts);
    return true;
  } catch (err) {
    await call.repos.outbox.markAttemptFailed(row.id, {
      attempts,
      nextAttemptAt: nextAttemptAt(call.now, attempts),
      error: err?.message ?? String(err),
      giveUp: attempts >= MAX_ATTEMPTS,
    });
    return false;
  }
}

/** Perform the Jira call for one outbox row. Throws when Jira fails. */
async function deliver(call, row) {
  const request = row.requestId ? await call.repos.requests.getById(row.requestId) : null;
  if (!request) return; // request removed (demo data deleted): nothing left to sync
  if (row.kind === 'createIssue') return createIssue(call, request);
  if (!request.issueKey) throw new Error('The Jira work item has not been created yet.');
  if (row.kind === 'label') {
    // Always use the CURRENT status so a late retry can never set an old label.
    return call.jira.setStateLabel(request.issueKey, request.status);
  }
  if (row.kind === 'comment') {
    return call.jira.addComment(request.issueKey, row.payload.text, row.payload.mentionAccountId || undefined);
  }
  throw new Error(`Unknown outbox kind ${row.kind}`);
}

/** Create the Jira work item for a request (FR-02) and remember its key. */
async function createIssue(call, request) {
  if (request.issueKey) return;
  const project = call.cfg.project;
  if (!project?.projectKey) throw new Error('No Jira project is configured yet.');
  const created = await call.jira.createIssue({
    projectKey: project.projectKey,
    workType: project.workType || 'Task',
    summary: `[${request.requestNo}] ${request.title}`.slice(0, 255),
    labels: [BUYDESK_LABEL, stateLabel(request.status)],
    description: request.description || request.title,
  });
  // Save the key with the optimistic version check; retry if a user edit raced us.
  for (let i = 0; i < 5; i += 1) {
    const fresh = await call.repos.requests.getById(request.id);
    if (!fresh || fresh.issueKey) return;
    if (await call.repos.requests.update(fresh.id, fresh.version, { issueKey: created.key }, call.now)) {
      // The status may have moved on while the issue was being created.
      if (fresh.status !== request.status) await call.jira.setStateLabel(created.key, fresh.status);
      return;
    }
  }
  throw new Error('Could not save the work item key; will retry.');
}
