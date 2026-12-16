/**
 * Approval steps. Each submit (or reset) starts a new "round"; older rounds
 * stay in the table, marked superseded or skipped, so the trail keeps every
 * decision ever made (spec 11.6).
 *
 * status: waiting | open | approved | rejected | skipped | superseded
 */
import { fromDbTime, num, toDbTime } from '../port.js';
import { buildSet, placeholders } from './helpers.js';

const UPDATABLE = {
  status: 'status',
  openedAt: 'opened_at',
  decidedAt: 'decided_at',
  decidedBy: 'decided_by',
  comment: 'comment',
  source: 'source',
  lastRemindedAt: 'last_reminded_at',
};

const toTime = (v) => (v ? toDbTime(v) : null);
const CONVERT = { openedAt: toTime, decidedAt: toTime, lastRemindedAt: toTime };

function fromRow(r) {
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

export function createApprovalStepsRepo(db) {
  return {
    /** Every step of a request, oldest round first. */
    async listByRequest(requestId) {
      const rows = await db.query('SELECT * FROM approval_steps WHERE request_id = ? ORDER BY round_no, step_no', [requestId]);
      return rows.map(fromRow);
    },

    async insert(s) {
      await db.exec(
        `INSERT INTO approval_steps (id, request_id, round_no, step_no, role, approver_account_id, status, opened_at,
          decided_at, decided_by, comment, source, last_reminded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.id, s.requestId, s.roundNo, s.stepNo, s.role, s.approverId, s.status, toTime(s.openedAt),
          toTime(s.decidedAt), s.decidedBy ?? null, s.comment || null, s.source ?? null, toTime(s.lastRemindedAt),
        ],
      );
    },

    async update(id, fields) {
      const set = buildSet(UPDATABLE, fields, CONVERT);
      if (!set.sql) return;
      await db.exec(`UPDATE approval_steps SET ${set.sql} WHERE id = ?`, [...set.params, id]);
    },

    /** Open steps, all of them or only a given role. Oldest first. */
    async listOpen(role) {
      const rows = role
        ? await db.query("SELECT * FROM approval_steps WHERE status = 'open' AND role = ? ORDER BY opened_at", [role])
        : await db.query("SELECT * FROM approval_steps WHERE status = 'open' ORDER BY opened_at", []);
      return rows.map(fromRow);
    },

    /** Open steps assigned to one account. Oldest first. */
    async listOpenForApprover(approverAccountId) {
      const rows = await db.query("SELECT * FROM approval_steps WHERE status = 'open' AND approver_account_id = ? ORDER BY opened_at", [approverAccountId]);
      return rows.map(fromRow);
    },

    /** Ids of requests where this account holds (or decided) any step. */
    async listRequestIdsForApprover(accountId) {
      const rows = await db.query('SELECT DISTINCT request_id FROM approval_steps WHERE approver_account_id = ? OR decided_by = ?', [accountId, accountId]);
      return rows.map((r) => r.request_id);
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM approval_steps WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
