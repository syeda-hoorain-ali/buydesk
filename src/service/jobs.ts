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
import type { RequestStatus } from '../domain/index';
import type { ApprovalStepRecord, PurchaseRequest } from '../db/types';
import { rollForwardApproval } from './approval';
import type { Call } from './call';
import { attempt, syncJira } from './jiraSync';
import { settleReceipts } from './order';
import { isLiveStep, roleLabel } from './steps';

/** What the daily job did; `skipped` and `reason` are set when setup is not finished. */
export interface ReminderResult {
  skipped?: true;
  reason?: 'NOT_CONFIGURED';
  reminded: number;
  rawTextPurged?: number;
}

/** One request the repair job fixed. */
export interface RepairFix {
  requestNo: string;
  action: string;
}

export interface RepairJiraSyncInput {
  /** Outbox rows to try in this run (default 25). */
  limit?: unknown;
}

export interface RepairResult {
  processed: number;
  succeeded: number;
  failed: number;
  repaired: RepairFix[];
}

const REMIND_EVERY_MS = 48 * 3_600_000;

/** Only rows untouched for this long are repaired, so we never race a call still in flight. */
export const REPAIR_GRACE_MS = 10 * 60_000;

/** Requests read per database round trip by the repair scan. */
export const REPAIR_PAGE = 200;

/**
 * Safety cap on requests checked per status per run (the job runs hourly).
 * The scan goes OLDEST change first and pages through everything up to this
 * cap, so a long-broken request is never starved by newer ones.
 */
export const REPAIR_MAX_PER_STATUS = 5000;

/**
 * Every request in `status` untouched since `before`, oldest change first,
 * read in keyset pages (index ix_requests_status_updated), calling `visit`
 * for each one.
 */
async function scanStale(
  call: Call,
  status: RequestStatus,
  before: Date,
  visit: (request: PurchaseRequest) => Promise<void>,
): Promise<void> {
  let after: { updatedAt: string; id: string } | undefined;
  let seen = 0;
  while (seen < REPAIR_MAX_PER_STATUS) {
    const page = await call.repos.requests.listStale({ status, updatedBefore: before, after, limit: REPAIR_PAGE });
    for (const request of page) await visit(request);
    seen += page.length;
    if (page.length < REPAIR_PAGE) break;
    const last = page.at(-1)!; // a full page was read, so it has a last row
    after = { updatedAt: last.updatedAt, id: last.id };
  }
}

export async function sendApprovalReminders(call: Call): Promise<ReminderResult> {
  if (!call.cfg.complete) return { skipped: true, reason: 'NOT_CONFIGURED', reminded: 0 };
  const thresholdMs = call.cfg.roles.reminderHours * 3_600_000;
  const nowMs = call.now.getTime();
  let reminded = 0;
  for (const step of await call.repos.approvalSteps.listOpen()) {
    if (!step.openedAt || nowMs - new Date(step.openedAt).getTime() < thresholdMs) continue;
    if (step.lastRemindedAt && nowMs - new Date(step.lastRemindedAt).getTime() < REMIND_EVERY_MS) continue;
    const request = await call.repos.requests.getById(step.requestId);
    if (!request || request.status !== 'PENDING_APPROVAL') continue;
    if (!(await isLiveStep(call, step))) continue; // an older round's leftover: never remind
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
 * @returns quotes cleared
 */
export async function purgeQuoteRawText(call: Call): Promise<number> {
  const months = Number.isInteger(call.cfg.roles.rawTextRetentionMonths) ? call.cfg.roles.rawTextRetentionMonths : 12;
  const cutoff = new Date(call.now.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const cleared = await call.repos.quotes.purgeRawText(cutoff);
  if (cleared > 0) {
    await call.audit({ eventType: 'RAW_TEXT_PURGED', payload: { quotes: cleared, retentionMonths: months, before: cutoff.toISOString() } });
  }
  return cleared;
}

export async function repairJiraSync(call: Call, input: RepairJiraSyncInput = {}): Promise<RepairResult> {
  // The cast is safe: listDue turns anything that is not a number into its default and caps the rest.
  const due = await call.repos.outbox.listDue(call.now, (input.limit ?? 25) as number);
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

/** Latest time (ms) a step row was written by a call (opened or decided). */
function latestWrite(step: Pick<ApprovalStepRecord, 'openedAt' | 'decidedAt'>): number {
  return Math.max(step.openedAt ? Date.parse(step.openedAt) : 0, step.decidedAt ? Date.parse(step.decidedAt) : 0);
}

/**
 * Repair checks for writes that stopped half-way (see the commit-point
 * comments in approval.ts and order.ts). Each fix rolls FORWARD from facts
 * already recorded (decisions on steps, receipt rows); nothing is undone.
 */
export async function repairHalfFinishedWrites(call: Call): Promise<RepairFix[]> {
  const before = new Date(call.now.getTime() - REPAIR_GRACE_MS);
  const fixes: RepairFix[] = [];
  await scanStale(call, 'PENDING_APPROVAL', before, async (request) => {
    // Grace also applies to the STEPS: a round written moments ago (a submit
    // or an edit in flight) is left alone even when the request row is old.
    const steps = await call.repos.approvalSteps.listByRequest(request.id);
    if (steps.some((s) => latestWrite(s) > before.getTime())) return;
    const fix = await rollForwardApproval(call, request.id);
    if (!fix) return;
    await call.audit({ request, eventType: 'REPAIRED', payload: { check: 'pending-without-open-step', ...fix } });
    if (fix.status) await syncJira(call, request.id, [{ kind: 'label' }]);
    fixes.push({ requestNo: request.requestNo, action: fix.action });
  });
  for (const status of ['ORDERED', 'PARTIALLY_RECEIVED'] as const) {
    await scanStale(call, status, before, async (request) => {
      const settled = await settleReceipts(call, request.id);
      if (!settled) return;
      await call.audit({ request, eventType: 'REPAIRED', payload: { check: 'receipts-ahead-of-request', from: settled.from, to: settled.state.status } });
      await syncJira(call, request.id, [{ kind: 'label' }]);
      fixes.push({ requestNo: request.requestNo, action: 'settled-receipts' });
    });
  }
  return fixes;
}
