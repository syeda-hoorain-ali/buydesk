/**
 * Scheduled jobs (run as the system identity, no human caller).
 *  - sendApprovalReminders: daily; comments on steps open longer than
 *    roles.reminderHours, at most once per 48 hours per step (spec 8.6).
 *  - repairJiraSync: retries Jira writes that failed (outbox), with backoff.
 */
import { attempt, syncJira } from './jiraSync.js';
import { roleLabel } from './steps.js';

const REMIND_EVERY_MS = 48 * 3_600_000;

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
    const hours = Math.floor((nowMs - new Date(step.openedAt).getTime()) / 3_600_000);
    await call.repos.approvalSteps.update(step.id, { lastRemindedAt: call.now });
    await call.audit({ request, eventType: 'REMINDER_SENT', payload: { stepNo: step.stepNo, role: step.role, approver: step.approverId, hoursWaiting: hours } });
    await syncJira(call, request.id, [{
      kind: 'comment',
      text: `Reminder: ${request.requestNo} has waited ${hours} hours for your approval (${roleLabel(step.role)}).`,
      mentionAccountId: step.approverId,
    }]);
    reminded += 1;
  }
  return { reminded };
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
  return { processed: due.length, succeeded, failed: due.length - succeeded };
}
