/**
 * Audit trail repository. APPEND-ONLY by design (spec section 5): this object
 * only offers `append` and read methods. There is deliberately no update or
 * delete function, and no UPDATE/DELETE statement against audit_events exists
 * anywhere in the application code.
 *
 * `seq` is a strictly increasing number from the counters table, so events
 * that happen in the same millisecond still have a stable order.
 * `write_call` = 1 marks the one primary event of a successful write call;
 * the rate limiter counts those rows (no extra state table needed).
 */
import { fromDbTime, num, parseJson, toDbTime } from '../port.js';

function fromRow(r) {
  return {
    id: r.id,
    seq: num(r.seq),
    requestId: r.request_id ?? null,
    requestNo: r.request_no ?? null,
    at: fromDbTime(r.occurred_at),
    actorAccountId: r.actor_account_id,
    source: r.source,
    clientLabel: r.client_label ?? null,
    eventType: r.event_type,
    writeCall: Number(r.write_call) === 1,
    payload: parseJson(r.payload, {}),
  };
}

const clampLimit = (limit, max) => Math.max(1, Math.min(Number(limit) || max, max));

/**
 * @param {object} db db port
 * @param {{next:Function}} counters counters repo (for seq)
 * @param {()=>string} newId id generator
 */
export function createAuditRepo(db, counters, newId) {
  return Object.freeze({
    /**
     * Append one event.
     * @param {{requestId?:string, requestNo?:string, at:Date|string, actorAccountId:string, source:string,
     *          clientLabel?:string, eventType:string, writeCall?:boolean, payload?:object}} e
     */
    async append(e) {
      const seq = await counters.next('audit');
      const id = newId();
      await db.exec(
        `INSERT INTO audit_events (id, seq, request_id, request_no, occurred_at, actor_account_id, source, client_label,
          event_type, write_call, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, seq, e.requestId ?? null, e.requestNo ?? null, toDbTime(e.at), e.actorAccountId, e.source,
          e.clientLabel ?? null, e.eventType, e.writeCall ? 1 : 0, JSON.stringify(e.payload ?? {}),
        ],
      );
      return { id, seq };
    },

    /** Events of one request, oldest first; keeps the newest `limit`. */
    async listByRequest(requestId, limit = 500) {
      const rows = await db.query(`SELECT * FROM audit_events WHERE request_id = ? ORDER BY seq DESC LIMIT ${clampLimit(limit, 5000)}`, [requestId]);
      return rows.map(fromRow).reverse();
    },

    /** Every event, oldest first, for the CSV export. */
    async listAll(limit = 50000) {
      const rows = await db.query(`SELECT * FROM audit_events ORDER BY seq LIMIT ${clampLimit(limit, 50000)}`, []);
      return rows.map(fromRow);
    },

    /** Successful write calls by one account since a moment (rate limiting). */
    async countWritesSince(actorAccountId, since) {
      const rows = await db.query(
        'SELECT COUNT(*) AS n FROM audit_events WHERE actor_account_id = ? AND write_call = 1 AND occurred_at >= ?',
        [actorAccountId, toDbTime(since)],
      );
      return num(rows[0].n);
    },
  });
}
