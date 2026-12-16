/**
 * Outbox for Jira side effects (create work item, set state label, add
 * comment). SQL is the source of truth: a state change is committed first,
 * then the Jira write is attempted. If Jira fails, the row stays 'pending'
 * and the repair job retries it with backoff (spec 8.3 and 11.6).
 *
 * status: pending | done | failed (failed = gave up after max attempts)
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

    /** Pending items whose retry time has come, oldest first. */
    async listDue(now, limit = 25) {
      const rows = await db.query(
        `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at, id LIMIT ${Math.max(1, Math.min(Number(limit) || 25, 200))}`,
        [toDbTime(now)],
      );
      return rows.map(fromRow);
    },

    async listByRequest(requestId) {
      const rows = await db.query('SELECT * FROM outbox WHERE request_id = ? ORDER BY created_at, id', [requestId]);
      return rows.map(fromRow);
    },

    async markDone(id, attempts) {
      await db.exec("UPDATE outbox SET status = 'done', attempts = ?, last_error = NULL WHERE id = ?", [attempts, id]);
    },

    /** Record a failed attempt and when to try again (or give up with status 'failed'). */
    async markAttemptFailed(id, { attempts, nextAttemptAt, error, giveUp }) {
      await db.exec(
        'UPDATE outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
        [giveUp ? 'failed' : 'pending', attempts, toDbTime(nextAttemptAt), String(error ?? '').slice(0, 1000), id],
      );
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM outbox WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
