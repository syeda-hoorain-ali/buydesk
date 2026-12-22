/**
 * Request lines: what is being bought (description, quantity, unit price,
 * vendor, category). A request has 1 to 50 lines (FR-04).
 */
import { num } from '../port';
import type { Db, DbNumber } from '../port';
import type { NewRequestLine, RequestLine, RequestLineChanges } from '../types';
import { buildSet, placeholders } from './helpers';

const UPDATABLE = {
  description: 'description',
  quantity: 'quantity',
  unitPriceMinor: 'unit_price_minor',
  vendor: 'vendor',
  category: 'category',
};

/** The table row as the database returns it. */
interface LineRow {
  id: string;
  request_id: string;
  line_no: DbNumber;
  description: string;
  quantity: DbNumber;
  unit_price_minor: DbNumber;
  vendor: string | null;
  category: string | null;
  client_request_id: string | null;
}

function fromRow(r: LineRow): RequestLine {
  return {
    id: r.id,
    requestId: r.request_id,
    lineNo: num(r.line_no),
    description: r.description,
    quantity: num(r.quantity),
    unitPriceMinor: num(r.unit_price_minor),
    vendor: r.vendor ?? null,
    category: r.category ?? null,
    clientRequestId: r.client_request_id ?? null,
  };
}

export function createLinesRepo(db: Db) {
  return {
    async listByRequest(requestId: string) {
      const rows = await db.query<LineRow>('SELECT * FROM request_lines WHERE request_id = ? ORDER BY line_no', [requestId]);
      return rows.map(fromRow);
    },

    /**
     * The line an add-request-line call with this clientRequestId created
     * (FR-27 idempotency), or null.
     */
    async getByClientRequestId(requestId: string, clientRequestId: string) {
      const rows = await db.query<LineRow>('SELECT * FROM request_lines WHERE request_id = ? AND client_request_id = ?', [requestId, clientRequestId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    /** Insert a line. Throws on a duplicate (request, line number) or (request, clientRequestId). */
    async insert(l: NewRequestLine): Promise<void> {
      await db.exec(
        `INSERT INTO request_lines (id, request_id, line_no, description, quantity, unit_price_minor, vendor, category, client_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [l.id, l.requestId, l.lineNo, l.description, l.quantity, l.unitPriceMinor, l.vendor ?? null, l.category ?? null, l.clientRequestId ?? null],
      );
    },

    async update(id: string, fields: RequestLineChanges): Promise<void> {
      const set = buildSet(UPDATABLE, fields);
      if (!set.sql) return;
      await db.exec(`UPDATE request_lines SET ${set.sql} WHERE id = ?`, [...set.params, id]);
    },

    async delete(id: string) {
      await db.exec('DELETE FROM request_lines WHERE id = ?', [id]);
    },

    async deleteByRequestIds(ids: readonly string[]) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM request_lines WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
