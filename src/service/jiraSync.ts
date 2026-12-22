/**
 * Jira side effects through an outbox (spec 8.3, 11.6).
 *
 * The SQL change is saved first (it is the source of truth). Then we write one
 * outbox row per Jira call (create work item, set state label, add comment)
 * and try to deliver at most MAX_INLINE of them at once, so a person's call
 * makes at most two Jira writes inline (spec 11.6, 55-second limit); the rest
 * wait for `repairJiraSync`, the scheduled job, which retries with exponential
 * backoff. The person's action therefore never fails because Jira had a hiccup.
 *
 * Exactly-once-ish delivery:
 *  - every attempt first CLAIMS its row with a compare-and-swap (outbox.claim),
 *    so the inline attempt and the job can never both send the same comment;
 *  - creating the work item is the one call that must not be repeated blindly:
 *    a retry first searches Jira for an item already carrying "[BD-0001]" and
 *    reuses it, and the key is stored with "UPDATE ... WHERE issue_key IS NULL".
 *
 * A 404 on a label or comment write means the work item may have been deleted
 * in Jira. If Jira confirms it is gone, the request is cancelled through the
 * state machine (event WORK_ITEM_REMOVED) as the system actor, which releases
 * its budget commitment (spec 11.6 "Work item deleted in Jira").
 */
import { TERMINAL, canTransition, transition } from '../domain/index';
import type { RequestStatus } from '../domain/index';
import type { OutboxItem, OutboxKind, OutboxPayload, PurchaseRequest } from '../db/types';
import type { Call } from './call';
import { BUYDESK_LABEL, stateLabel } from './ports';
import { skipPendingSteps } from './steps';

/** One Jira write to queue. Comments always carry `text`. */
export interface JiraSyncItem extends OutboxPayload {
  kind: OutboxKind;
}

/** The outbox fields needed to deliver a row (freshly queued rows have no more than these). */
export type DeliverableRow = Pick<OutboxItem, 'id' | 'requestId' | 'kind' | 'payload' | 'attempts'>;

/** Why a row counts as done although nothing (more) was written to Jira. */
interface DeliveryNote {
  note: string;
}

/** Give up (status 'failed', audited) after this many attempts. */
export const MAX_ATTEMPTS = 10;

/** Jira writes a person's call may attempt inline; the rest go to the job. */
export const MAX_INLINE = 2;

/** How long a claimed row belongs to its worker before another may retry it. */
export const LEASE_MS = 5 * 60_000;

/** Backoff: 1, 2, 4 ... minutes, capped at 6 hours. */
export function nextAttemptAt(now: Date, attempts: number): Date {
  const minutes = Math.min(2 ** Math.max(0, attempts - 1), 360);
  return new Date(now.getTime() + minutes * 60_000);
}

/**
 * Queue Jira writes for a request and try the first MAX_INLINE right away.
 */
export async function syncJira(call: Call, requestId: string, items: readonly JiraSyncItem[]): Promise<{ delivered: number; pending: number }> {
  const rows: DeliverableRow[] = [];
  for (const item of items) {
    const { kind, ...payload } = item;
    const row = { id: call.repos.newId(), requestId, kind, payload, createdAt: call.now, attempts: 0, status: 'pending' };
    await call.repos.outbox.insert(row);
    rows.push(row);
  }
  let delivered = 0;
  for (const row of rows.slice(0, MAX_INLINE)) {
    if (await attempt(call, row)) delivered += 1;
  }
  return { delivered, pending: rows.length - delivered };
}

/**
 * Claim and try one outbox row. Records the outcome on the row.
 * @param call
 * @param row the row as read (row.attempts is the claim token)
 * @returns true when delivered (false also when another worker holds the row)
 */
export async function attempt(call: Call, row: DeliverableRow): Promise<boolean> {
  const claimed = await call.repos.outbox.claim(row, call.now, new Date(call.now.getTime() + LEASE_MS));
  if (!claimed) return false;
  const attempts = row.attempts + 1;
  try {
    const outcome = await deliver(call, row, attempts);
    await call.repos.outbox.markDone(row.id, attempts, outcome?.note ?? null);
    return true;
  } catch (err) {
    const giveUp = attempts >= MAX_ATTEMPTS;
    const error = (err as Error | undefined)?.message ?? String(err);
    await call.repos.outbox.markAttemptFailed(row.id, { attempts, nextAttemptAt: nextAttemptAt(call.now, attempts), error, giveUp });
    if (giveUp) {
      // Spec 11.6: the repair path records what happened, including giving up.
      const request = row.requestId ? await call.repos.requests.getById(row.requestId) : null;
      await call.audit({
        request: request ?? undefined,
        requestId: row.requestId,
        asSystem: true,
        eventType: 'JIRA_SYNC_GAVE_UP',
        payload: { kind: row.kind, attempts, error: error.slice(0, 300) },
      });
    }
    return false;
  }
}

/** Jira answered 404 (the real port puts the HTTP status on the error). */
function isNotFound(thrown: unknown): boolean {
  const err = thrown as { status?: unknown; statusCode?: unknown } | null | undefined;
  return err?.status === 404 || err?.statusCode === 404;
}

/** True only when Jira positively says the work item does not exist. */
async function workItemGone(call: Call, issueKey: string): Promise<boolean> {
  try {
    return (await call.jira.issueExists(issueKey)) === false;
  } catch {
    return false; // not sure: keep retrying instead of cancelling
  }
}

/**
 * Show the request's status on the work item: the label always, and the Jira
 * status once the request has ended. Both steps are safe to repeat on a retry.
 */
async function showStatus(call: Call, issueKey: string, status: RequestStatus): Promise<void> {
  await call.jira.setStateLabel(issueKey, status);
  if (TERMINAL.includes(status)) await call.jira.finishIssue(issueKey, status);
}

/**
 * Perform the Jira call for one outbox row. Throws when Jira fails.
 */
async function deliver(call: Call, row: DeliverableRow, attempts: number): Promise<DeliveryNote | undefined> {
  const request = row.requestId ? await call.repos.requests.getById(row.requestId) : null;
  if (!request) return { note: 'request removed' }; // demo data deleted: nothing left to sync
  if (row.kind === 'createIssue') return createIssue(call, request, attempts);
  if (!request.issueKey) throw new Error('The Jira work item has not been created yet.');
  try {
    if (row.kind === 'label') {
      // Always use the CURRENT status so a late retry can never set an old label.
      await showStatus(call, request.issueKey, request.status);
    } else if (row.kind === 'comment') {
      // `text!`: every place that queues a comment gives it a text (see JiraSyncItem).
      await call.jira.addComment(request.issueKey, row.payload.text!, row.payload.mentionAccountId || undefined);
    } else {
      throw new Error(`Unknown outbox kind ${row.kind}`);
    }
  } catch (err) {
    if (isNotFound(err) && (await workItemGone(call, request.issueKey))) {
      await cancelForRemovedWorkItem(call, request);
      return { note: 'work item removed' };
    }
    throw err;
  }
  return undefined;
}

/**
 * Create the Jira work item for a request (FR-02) and remember its key.
 * On a retry (attempts > 1) an earlier attempt may have created the item and
 * then timed out, so we look for it first and reuse it.
 */
async function createIssue(call: Call, request: PurchaseRequest, attempts: number): Promise<DeliveryNote | undefined> {
  if (request.issueKey) return undefined;
  const project = call.cfg.project;
  if (!project?.projectKey) throw new Error('No Jira project is configured yet.');
  let key: string | null = null;
  let labelledStatus: RequestStatus | null = null;
  if (attempts > 1) key = (await call.jira.findIssueByRequestNo(request.requestNo))?.key ?? null;
  if (!key) {
    const created = await call.jira.createIssue({
      projectKey: project.projectKey,
      workType: project.workType || 'Task',
      summary: `[${request.requestNo}] ${request.title}`.slice(0, 255),
      labels: [BUYDESK_LABEL, stateLabel(request.status)],
      // One paragraph for people reading the work item: the item, then the reason.
      description: `${request.description || request.title}${request.justification ? ` (Justification: ${request.justification})` : ''}`,
    });
    key = created.key;
    labelledStatus = request.status;
  }
  // Store the key only if none is stored yet (no version bump, so no CONFLICT for a person's edit).
  await call.repos.requests.setIssueKeyIfMissing(request.id, key, call.now);
  const fresh = await call.repos.requests.getById(request.id);
  if (!fresh || fresh.issueKey !== key) return { note: 'another worker stored a key first' };
  // The status may have moved on while the item was being created, or the reused item has an old label.
  if (fresh.status !== labelledStatus) await showStatus(call, key, fresh.status);
  return undefined;
}

/**
 * The work item was deleted in Jira: cancel the request through the state
 * machine as the system actor (commitment released, pending steps skipped).
 * Requests already in a terminal state are left alone.
 */
export async function cancelForRemovedWorkItem(call: Call, request: Pick<PurchaseRequest, 'id'>): Promise<boolean> {
  for (let i = 0; i < 3; i += 1) {
    const fresh = await call.repos.requests.getById(request.id);
    if (!fresh || !canTransition(fresh.status, 'WORK_ITEM_REMOVED')) return false;
    const status = transition(fresh.status, 'WORK_ITEM_REMOVED');
    if (await call.repos.requests.update(fresh.id, fresh.version, { status }, call.now)) {
      await skipPendingSteps(call, fresh);
      await call.audit({
        request: fresh,
        asSystem: true,
        eventType: 'REQUEST_CANCELLED',
        payload: { from: fresh.status, event: 'WORK_ITEM_REMOVED', reason: 'work item removed', issueKey: fresh.issueKey },
      });
      return true;
    }
  }
  return false;
}
