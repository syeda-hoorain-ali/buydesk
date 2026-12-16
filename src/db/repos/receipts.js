/** Goods receipts: quantity received per request line (FR-22). */
import { fromDbTime, num, toDbTime } from '../port.js';
import { placeholders } from './helpers.js';

function fromRow(r) {
  return {
    id: r.id,
    poId: r.po_id,
    lineId: r.line_id,
    quantity: num(r.quantity),
    receivedAt: fromDbTime(r.received_at),
    receivedBy: r.received_by,
  };
}

export function createReceiptsRepo(db) {
  return {
    async listByPo(poId) {
      const rows = await db.query('SELECT * FROM receipts WHERE po_id = ? ORDER BY received_at, id', [poId]);
      return rows.map(fromRow);
    },

    async insert(r) {
      await db.exec(
        'INSERT INTO receipts (id, po_id, line_id, quantity, received_at, received_by) VALUES (?, ?, ?, ?, ?, ?)',
        [r.id, r.poId, r.lineId, r.quantity, toDbTime(r.receivedAt), r.receivedBy],
      );
    },

    /** Take back one receipt (only used right after inserting it, when a parallel receipt over-received). */
    async delete(id) {
      await db.exec('DELETE FROM receipts WHERE id = ?', [id]);
    },

    async deleteByPoIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM receipts WHERE po_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
