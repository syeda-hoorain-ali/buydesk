/**
 * Outbox for Jira side effects (create work item, set state label, add
 * comment). SQL is the source of truth: a state change is committed first,
 * then the Jira write is attempted. If Jira fails, the row stays 'pending'
 * and the repair job retries it with backoff (spec 8.3 and 11.6).
 *
 * status: pending | sending | done | failed (failed = gave up after max attempts)
 *
 * Delivery is "claim, then deliver": a worker first CLAIMS a row with a
 * compare-and-swap UPDATE (status -> 'sending', attempts + 1, lease until
 * next_attempt_at). Only the worker whose UPDATE changed the row delivers it,
 * so the inline attempt and the repair job can never send the same comment
 * twice. If that worker dies mid-way, the lease runs out and the row becomes
 * due again (listDue also returns 'sending' rows whose lease has expired).
 */
import { fromDbTime, num, parseJson, toDbTime } from '../port.js';
import { placeholders } from './helpers.js';

function fromRow(r) {
  return {
    id: r.id,
    requestId: r.request_id ?? null,
    kind: r.kind,
    payload: parseJson(r.payload, {}),
    status: r.status,
    attempts: num(r.attempts),
    nextAttemptAt: fromDbTime(r.next_attempt_at),
    lastError: r.last_error ?? null,
    createdAt: fromDbTime(r.created_at),
  };
}

export function createOutboxRepo(db) {
  return {
    async insert(item) {
      await db.exec(
        'INSERT INTO outbox (id, request_id, kind, payload, status, attempts, next_attempt_at, last_error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [item.id, item.requestId ?? null, item.kind, JSON.stringify(item.payload ?? {}), 'pending', 0, toDbTime(item.createdAt), null, toDbTime(item.createdAt)],
      );
    },

    async getById(id) {
      const rows = await db.query('SELECT * FROM outbox WHERE id = ?', [id]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    /** Pending items (and expired 'sending' leases) whose time has come, oldest first. */
    async listDue(now, limit = 25) {
      const rows = await db.query(
        `SELECT * FROM outbox WHERE status IN ('pending', 'sending') AND next_attempt_at <= ? ORDER BY created_at, id LIMIT ${Math.max(1, Math.min(Number(limit) || 25, 200))}`,
        [toDbTime(now)],
      );
      return rows.map(fromRow);
    },

    /**
     * Claim a row for one delivery attempt (compare-and-swap on `attempts`).
     * @param {object} row the row as read (its attempts value is the CAS token)
     * @param {Date} now
     * @param {Date} leaseUntil when another worker may take over if we die
     * @returns {Promise<boolean>} true when this caller owns the attempt
     */
    async claim(row, now, leaseUntil) {
      const result = await db.exec(
        `UPDATE outbox SET status = 'sending', attempts = attempts + 1, next_attempt_at = ?
         WHERE id = ? AND attempts = ? AND status IN ('pending', 'sending') AND next_attempt_at <= ?`,
        [toDbTime(leaseUntil), row.id, row.attempts, toDbTime(now)],
      );
      return result.affectedRows === 1;
    },

    async listByRequest(requestId) {
      const rows = await db.query('SELECT * FROM outbox WHERE request_id = ? ORDER BY created_at, id', [requestId]);
      return rows.map(fromRow);
    },

    /**
     * Finish a claimed attempt successfully. `attempts` is the value our claim
     * wrote; matching on it means a worker whose lease expired cannot
     * overwrite the outcome of a newer attempt. `note` is kept as last_error
     * for rows that were dropped on purpose (for example "work item removed").
     */
    async markDone(id, attempts, note = null) {
      await db.exec("UPDATE outbox SET status = 'done', last_error = ? WHERE id = ? AND attempts = ?", [note, id, attempts]);
    },

    /** Record a failed (claimed) attempt and when to try again, or give up with status 'failed'. */
    async markAttemptFailed(id, { attempts, nextAttemptAt, error, giveUp }) {
      await db.exec(
        'UPDATE outbox SET status = ?, next_attempt_at = ?, last_error = ? WHERE id = ? AND attempts = ?',
        [giveUp ? 'failed' : 'pending', toDbTime(nextAttemptAt), String(error ?? '').slice(0, 1000), id, attempts],
      );
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM outbox WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
