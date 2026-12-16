/** Purchase orders: one per request in v1 (FR-21), numbered PO-0001. */
import { fromDbTime, num, toDbTime } from '../port.js';
import { placeholders } from './helpers.js';

function fromRow(r) {
  return {
    id: r.id,
    requestId: r.request_id,
    poNo: r.po_no,
    vendor: r.vendor ?? null,
    totalMinor: num(r.total_minor),
    terms: r.terms ?? '',
    issuedAt: fromDbTime(r.issued_at),
    issuedBy: r.issued_by,
  };
}

export function createPurchaseOrdersRepo(db) {
  return {
    async getByRequest(requestId) {
      const rows = await db.query('SELECT * FROM purchase_orders WHERE request_id = ?', [requestId]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    async insert(po) {
      await db.exec(
        'INSERT INTO purchase_orders (id, request_id, po_no, vendor, total_minor, terms, issued_at, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [po.id, po.requestId, po.poNo, po.vendor ?? null, po.totalMinor, po.terms ?? null, toDbTime(po.issuedAt), po.issuedBy],
      );
    },

    async listIdsByRequestIds(ids) {
      if (ids.length === 0) return [];
      const rows = await db.query(`SELECT id FROM purchase_orders WHERE request_id IN (${placeholders(ids.length)})`, ids);
      return rows.map((r) => r.id);
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM purchase_orders WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
