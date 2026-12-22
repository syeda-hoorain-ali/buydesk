/**
 * Audit trail repository. APPEND-ONLY by design (spec section 5): this object
 * only offers `append` and read methods. There is deliberately no update or
 * delete function, and no UPDATE/DELETE statement against audit_events exists
 * anywhere in the application code.
 *
 * `seq` orders the trail. It is derived from the event time WITHOUT a shared
 * counter row (a counter would be a hot spot every write call fights over):
 *   seq = eventTimeMs * 1000 + a small per-process sequence (0..999)
 * and is never lower than the previous seq handed out by this process, so
 * events of one invocation keep their order even inside one millisecond.
 * Two invocations could, very rarely, pick the same value; the UNIQUE key on
 * seq then rejects the insert and we retry with the next value. The result
 * stays below 2^53 (ms ~1.8e12 * 1000), so JavaScript numbers hold it exactly.
 * `write_call` = 1 marks the one primary event of a successful write call;
 * the rate limiter counts those rows (no extra state table needed).
 */
import { fromDbTime, isDuplicateKeyError, num, parseJson, toDbTime } from '../port';
import type { Db, DbJson, DbNumber, DbTime } from '../port';
import type { AuditEvent, AuditPayload, NewAuditEvent } from '../types';

/** The table row as the database returns it. */
interface AuditRow {
  id: string;
  seq: DbNumber;
  request_id: string | null;
  request_no: string | null;
  occurred_at: DbTime;
  actor_account_id: string;
  source: AuditEvent['source'];
  client_label: string | null;
  event_type: string;
  write_call: DbNumber | null;
  payload: DbJson | null;
}

function fromRow(r: AuditRow): AuditEvent {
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
    payload: parseJson<AuditPayload>(r.payload, {}),
  };
}

const clampLimit = (limit: number, max: number) => Math.max(1, Math.min(Number(limit) || max, max));

/** Highest seq handed out by this process (module-level: shared by every repo instance). */
let lastSeq = 0;

/**
 * Next seq for an event at `at`: time-based, strictly increasing per process.
 * A random start inside the millisecond makes clashes between two
 * invocations (two containers) unlikely; the caller retries on a clash.
 */
function nextSeq(at: Date | string): number {
  const base = new Date(at).getTime() * 1000 + Math.floor(Math.random() * 500);
  lastSeq = Math.max(lastSeq + 1, base);
  return lastSeq;
}

const MAX_SEQ_ATTEMPTS = 5;

/**
 * @param db db port
 * @param newId id generator
 */
export function createAuditRepo(db: Db, newId: () => string) {
  return Object.freeze({
    /**
     * Append one event.
     * @param e
     */
    async append(e: NewAuditEvent): Promise<{ id: string; seq: number }> {
      const id = newId();
      for (let attempt = 1; ; attempt += 1) {
        const seq = nextSeq(e.at);
        try {
          await db.exec(
            `INSERT INTO audit_events (id, seq, request_id, request_no, occurred_at, actor_account_id, source, client_label,
              event_type, write_call, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id, seq, e.requestId ?? null, e.requestNo ?? null, toDbTime(e.at), e.actorAccountId, e.source,
              e.clientLabel ?? null, e.eventType, e.writeCall ? 1 : 0, JSON.stringify(e.payload ?? {}),
            ],
          );
          return { id, seq };
        } catch (err) {
          // Only a seq clash is retried (the id is a fresh UUID, so it cannot clash).
          if (!isDuplicateKeyError(err) || attempt >= MAX_SEQ_ATTEMPTS) throw err;
        }
      }
    },

    /** Events of one request, oldest first; keeps the newest `limit`. */
    async listByRequest(requestId: string, limit = 500) {
      const rows = await db.query<AuditRow>(`SELECT * FROM audit_events WHERE request_id = ? ORDER BY seq DESC LIMIT ${clampLimit(limit, 5000)}`, [requestId]);
      return rows.map(fromRow).reverse();
    },

    /**
     * One page of the whole trail, oldest first, for the CSV export: events
     * with seq greater than `afterSeq` (keyset paging, so each page is a cheap
     * index range scan however deep we are).
     */
    async listPage(afterSeq = 0, limit = 1000) {
      const rows = await db.query<AuditRow>(`SELECT * FROM audit_events WHERE seq > ? ORDER BY seq LIMIT ${clampLimit(limit, 1000)}`, [Number(afterSeq) || 0]);
      return rows.map(fromRow);
    },

    /** Successful write calls by one account since a moment (rate limiting). */
    async countWritesSince(actorAccountId: string, since: Date | string): Promise<number> {
      const rows = await db.query<{ n: DbNumber }>(
        'SELECT COUNT(*) AS n FROM audit_events WHERE actor_account_id = ? AND write_call = 1 AND occurred_at >= ?',
        [actorAccountId, toDbTime(since)],
      );
      return num(rows[0]!.n); // COUNT(*) always returns one row
    },
  });
}
