/**
 * Request lines: what is being bought (description, quantity, unit price,
 * vendor, category). A request has 1 to 50 lines (FR-04).
 */
import { num } from '../port.js';
import { buildSet, placeholders } from './helpers.js';

const UPDATABLE = {
  description: 'description',
  quantity: 'quantity',
  unitPriceMinor: 'unit_price_minor',
  vendor: 'vendor',
  category: 'category',
};

function fromRow(r) {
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

export function createLinesRepo(db) {
  return {
    async listByRequest(requestId) {
      const rows = await db.query('SELECT * FROM request_lines WHERE request_id = ? ORDER BY line_no', [requestId]);
      return rows.map(fromRow);
    },

    /**
     * The line an add-request-line call with this clientRequestId created
     * (FR-27 idempotency), or null.
     */
    async getByClientRequestId(requestId, clientRequestId) {
      const rows = await db.query('SELECT * FROM request_lines WHERE request_id = ? AND client_request_id = ?', [requestId, clientRequestId]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    /** Insert a line. Throws on a duplicate (request, line number) or (request, clientRequestId). */
    async insert(l) {
      await db.exec(
        `INSERT INTO request_lines (id, request_id, line_no, description, quantity, unit_price_minor, vendor, category, client_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [l.id, l.requestId, l.lineNo, l.description, l.quantity, l.unitPriceMinor, l.vendor ?? null, l.category ?? null, l.clientRequestId ?? null],
      );
    },

    async update(id, fields) {
      const set = buildSet(UPDATABLE, fields);
      if (!set.sql) return;
      await db.exec(`UPDATE request_lines SET ${set.sql} WHERE id = ?`, [...set.params, id]);
    },

    async delete(id) {
      await db.exec('DELETE FROM request_lines WHERE id = ?', [id]);
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM request_lines WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
