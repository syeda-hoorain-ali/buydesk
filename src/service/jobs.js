/**
 * Scheduled jobs (run as the system identity, no human caller).
 *  - sendApprovalReminders (daily):
 *      1. comments on steps open longer than roles.reminderHours, at most once
 *         per 48 hours per step (spec 8.6). Each reminder is CLAIMED with a
 *         compare-and-swap on last_reminded_at first, so two overlapping runs
 *         can never both comment;
 *      2. raw_text retention (spec 11.4): blanks pasted quote text of
 *         requests that reached a terminal state more than
 *         roles.rawTextRetentionMonths (default 12) months ago.
 *  - repairJiraSync (hourly):
 *      1. retries Jira writes that failed (outbox), with backoff;
 *      2. repair checks for half-finished writes (a crash between two SQL
 *         statements): PENDING_APPROVAL requests without an open step, and
 *         ordered requests whose row lags behind their receipts.
 */
import { rollForwardApproval } from './approval.js';
import { attempt, syncJira } from './jiraSync.js';
import { settleReceipts } from './order.js';
import { roleLabel } from './steps.js';

const REMIND_EVERY_MS = 48 * 3_600_000;

/** Only rows untouched for this long are repaired, so we never race a call still in flight. */
export const REPAIR_GRACE_MS = 10 * 60_000;

/** At most this many requests are checked per repair run (the job runs hourly). */
const REPAIR_BATCH = 200;

export async function sendApprovalReminders(call) {
  if (!call.cfg.complete) return { skipped: true, reason: 'NOT_CONFIGURED', reminded: 0 };
  const thresholdMs = call.cfg.roles.reminderHours * 3_600_000;
  const nowMs = call.now.getTime();
  let reminded = 0;
  for (const step of await call.repos.approvalSteps.listOpen()) {
    if (!step.openedAt || nowMs - new Date(step.openedAt).getTime() < thresholdMs) continue;
    if (step.lastRemindedAt && nowMs - new Date(step.lastRemindedAt).getTime() < REMIND_EVERY_MS) continue;
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || request.status !== 'PENDING_APPROVAL') continue;
    // Claim first: only the run whose UPDATE changed last_reminded_at comments.
    if (!(await call.repos.approvalSteps.claimReminder(step.id, step.lastRemindedAt, call.now))) continue;
    const hours = Math.floor((nowMs - new Date(step.openedAt).getTime()) / 3_600_000);
    await call.audit({ request, eventType: 'REMINDER_SENT', payload: { stepNo: step.stepNo, role: step.role, approver: step.approverId, hoursWaiting: hours } });
    await syncJira(call, request.id, [{
      kind: 'comment',
      text: `Reminder: ${request.requestNo} has waited ${hours} hours for your approval (${roleLabel(step.role)}).`,
      mentionAccountId: step.approverId,
    }]);
    reminded += 1;
  }
  const purged = await purgeQuoteRawText(call);
  return { reminded, rawTextPurged: purged };
}

/**
 * Retention of pasted quote text (spec 11.4). Calendar months back from now,
 * measured from the request's last change (when it became terminal).
 * @returns {Promise<number>} quotes cleared
 */
export async function purgeQuoteRawText(call) {
  const months = Number.isInteger(call.cfg.roles.rawTextRetentionMonths) ? call.cfg.roles.rawTextRetentionMonths : 12;
  const cutoff = new Date(call.now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const cleared = await call.repos.quotes.purgeRawText(cutoff);
  if (cleared > 0) {
    await call.audit({ eventType: 'RAW_TEXT_PURGED', payload: { quotes: cleared, retentionMonths: months, before: cutoff.toISOString() } });
  }
  return cleared;
}

export async function repairJiraSync(call, input = {}) {
  const due = await call.repos.outbox.listDue(call.now, input.limit ?? 25);
  let succeeded = 0;
  for (const row of due) {
    if (await attempt(call, row)) {
      succeeded += 1;
      if (row.requestId) {
        await call.audit({ requestId: row.requestId, eventType: 'JIRA_SYNC_REPAIRED', payload: { kind: row.kind, attempts: row.attempts + 1 } });
      }
    }
  }
  const repaired = await repairHalfFinishedWrites(call);
  return { processed: due.length, succeeded, failed: due.length - succeeded, repaired };
}

/**
 * Repair checks for writes that stopped half-way (see the commit-point
 * comments in approval.js and order.js). Each fix rolls FORWARD from facts
 * already recorded (decisions on steps, receipt rows); nothing is undone.
 * @returns {Promise<{requestNo:string, action:string}[]>}
 */
export async function repairHalfFinishedWrites(call) {
  const before = new Date(call.now.getTime() - REPAIR_GRACE_MS);
  const fixes = [];
  for (const request of await call.repos.requests.list({ status: 'PENDING_APPROVAL', updatedBefore: before, limit: REPAIR_BATCH })) {
    const fix = await rollForwardApproval(call, request.id);
    if (!fix) continue;
    await call.audit({ request, eventType: 'REPAIRED', payload: { check: 'pending-without-open-step', ...fix } });
    if (fix.status) await syncJira(call, request.id, [{ kind: 'label' }]);
    fixes.push({ requestNo: request.requestNo, action: fix.action });
  }
  for (const status of ['ORDERED', 'PARTIALLY_RECEIVED']) {
    for (const request of await call.repos.requests.list({ status, updatedBefore: before, limit: REPAIR_BATCH })) {
      const settled = await settleReceipts(call, request.id);
      if (!settled) continue;
      await call.audit({ request, eventType: 'REPAIRED', payload: { check: 'receipts-ahead-of-request', from: settled.from, to: settled.state.status } });
      await syncJira(call, request.id, [{ kind: 'label' }]);
      fixes.push({ requestNo: request.requestNo, action: 'settled-receipts' });
    }
  }
  return fixes;
}
