/**
 * Approval steps. Each submit (or reset) starts a new "round"; older rounds
 * stay in the table, marked superseded or skipped, so the trail keeps every
 * decision ever made (spec 11.6).
 *
 * status: waiting | open | approved | rejected | skipped | superseded
 */
import { fromDbTime, num, toDbTime } from '../port';
import type { Db, DbNumber, DbTime } from '../port';
import type { ApprovalStepChanges, ApprovalStepRecord, NewApprovalStep } from '../types';
import { buildSet, placeholders } from './helpers';

const UPDATABLE = {
  status: 'status',
  approverId: 'approver_account_id',
  openedAt: 'opened_at',
  decidedAt: 'decided_at',
  decidedBy: 'decided_by',
  comment: 'comment',
  source: 'source',
  lastRemindedAt: 'last_reminded_at',
};

const toTime = (v: Date | string | null | undefined) => (v ? toDbTime(v) : null);
const CONVERT = { openedAt: toTime, decidedAt: toTime, lastRemindedAt: toTime };

/** The table row as the database returns it. */
interface ApprovalStepRow {
  id: string;
  request_id: string;
  round_no: DbNumber;
  step_no: DbNumber;
  role: ApprovalStepRecord['role'];
  approver_account_id: string;
  status: ApprovalStepRecord['status'];
  opened_at: DbTime | null;
  decided_at: DbTime | null;
  decided_by: string | null;
  comment: string | null;
  source: ApprovalStepRecord['source'];
  last_reminded_at: DbTime | null;
}

function fromRow(r: ApprovalStepRow): ApprovalStepRecord {
  return {
    id: r.id,
    requestId: r.request_id,
    roundNo: num(r.round_no),
    stepNo: num(r.step_no),
    role: r.role,
    approverId: r.approver_account_id,
    status: r.status,
    openedAt: fromDbTime(r.opened_at),
    decidedAt: fromDbTime(r.decided_at),
    decidedBy: r.decided_by ?? null,
    comment: r.comment ?? '',
    source: r.source ?? null,
    lastRemindedAt: fromDbTime(r.last_reminded_at),
  };
}

export function createApprovalStepsRepo(db: Db) {
  return {
    /** Every step of a request, oldest round first. */
    async listByRequest(requestId: string) {
      const rows = await db.query<ApprovalStepRow>('SELECT * FROM approval_steps WHERE request_id = ? ORDER BY round_no, step_no', [requestId]);
      return rows.map(fromRow);
    },

    async insert(s: NewApprovalStep): Promise<void> {
      await db.exec(
        `INSERT INTO approval_steps (id, request_id, round_no, step_no, role, approver_account_id, status, opened_at,
          decided_at, decided_by, comment, source, last_reminded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.id, s.requestId, s.roundNo, s.stepNo, s.role, s.approverId, s.status, toTime(s.openedAt),
          toTime(s.decidedAt), s.decidedBy ?? null, s.comment || null, s.source ?? null, toTime(s.lastRemindedAt),
        ],
      );
    },

    async update(id: string, fields: ApprovalStepChanges): Promise<void> {
      const set = buildSet(UPDATABLE, fields, CONVERT);
      if (!set.sql) return;
      await db.exec(`UPDATE approval_steps SET ${set.sql} WHERE id = ?`, [...set.params, id]);
    },

    /**
     * Compare-and-swap update: change the step only if its status is still
     * `expectedStatus`. Used to record a decision exactly once even when two
     * approvers click at the same moment. When `expectedApproverId` is given
     * the assigned approver must also be unchanged (a reassignment in between
     * makes the old approver's decision fail).
     * @returns true when this call changed the step
     */
    async updateIfStatus(
      id: string,
      expectedStatus: ApprovalStepRecord['status'],
      fields: ApprovalStepChanges,
      expectedApproverId?: string,
    ): Promise<boolean> {
      const set = buildSet(UPDATABLE, fields, CONVERT);
      if (!set.sql) return false;
      const result = expectedApproverId
        ? await db.exec(`UPDATE approval_steps SET ${set.sql} WHERE id = ? AND status = ? AND approver_account_id = ?`, [...set.params, id, expectedStatus, expectedApproverId])
        : await db.exec(`UPDATE approval_steps SET ${set.sql} WHERE id = ? AND status = ?`, [...set.params, id, expectedStatus]);
      return result.affectedRows === 1;
    },

    /**
     * Claim the right to send a reminder for an open step: only succeeds when
     * last_reminded_at still has the value we read, so two overlapping job
     * runs cannot both comment.
     * @param id
     * @param previous lastRemindedAt we read (ISO or null)
     * @param now
     */
    async claimReminder(id: string, previous: string | null, now: Date): Promise<boolean> {
      const result = previous
        ? await db.exec("UPDATE approval_steps SET last_reminded_at = ? WHERE id = ? AND status = 'open' AND last_reminded_at = ?", [toDbTime(now), id, toDbTime(previous)])
        : await db.exec("UPDATE approval_steps SET last_reminded_at = ? WHERE id = ? AND status = 'open' AND last_reminded_at IS NULL", [toDbTime(now), id]);
      return result.affectedRows === 1;
    },

    /** Open steps, all of them or only a given role. Oldest first. */
    async listOpen(role?: ApprovalStepRecord['role']) {
      const rows = role
        ? await db.query<ApprovalStepRow>("SELECT * FROM approval_steps WHERE status = 'open' AND role = ? ORDER BY opened_at", [role])
        : await db.query<ApprovalStepRow>("SELECT * FROM approval_steps WHERE status = 'open' ORDER BY opened_at", []);
      return rows.map(fromRow);
    },

    /** Open steps assigned to one account. Oldest first. */
    async listOpenForApprover(approverAccountId: string) {
      const rows = await db.query<ApprovalStepRow>("SELECT * FROM approval_steps WHERE status = 'open' AND approver_account_id = ? ORDER BY opened_at", [approverAccountId]);
      return rows.map(fromRow);
    },

    /** Ids of requests where this account holds (or decided) any step. */
    async listRequestIdsForApprover(accountId: string) {
      const rows = await db.query<{ request_id: string }>('SELECT DISTINCT request_id FROM approval_steps WHERE approver_account_id = ? OR decided_by = ?', [accountId, accountId]);
      return rows.map((r) => r.request_id);
    },

    async deleteByRequestIds(ids: readonly string[]) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM approval_steps WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
