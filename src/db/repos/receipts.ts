/** Goods receipts: quantity received per request line (FR-22). */
import { fromDbTime, num, toDbTime } from '../port';
import type { Db, DbNumber, DbTime } from '../port';
import type { NewReceipt, Receipt } from '../types';
import { placeholders } from './helpers';

/** The table row as the database returns it. */
interface ReceiptRow {
  id: string;
  po_id: string;
  line_id: string;
  quantity: DbNumber;
  received_at: DbTime;
  received_by: string;
}

function fromRow(r: ReceiptRow): Receipt {
  return {
    id: r.id,
    poId: r.po_id,
    lineId: r.line_id,
    quantity: num(r.quantity),
    receivedAt: fromDbTime(r.received_at),
    receivedBy: r.received_by,
  };
}

export function createReceiptsRepo(db: Db) {
  return {
    async listByPo(poId: string) {
      const rows = await db.query<ReceiptRow>('SELECT * FROM receipts WHERE po_id = ? ORDER BY received_at, id', [poId]);
      return rows.map(fromRow);
    },

    async insert(r: NewReceipt): Promise<void> {
      await db.exec(
        'INSERT INTO receipts (id, po_id, line_id, quantity, received_at, received_by) VALUES (?, ?, ?, ?, ?, ?)',
        [r.id, r.poId, r.lineId, r.quantity, toDbTime(r.receivedAt), r.receivedBy],
      );
    },

    /** Take back one receipt (only used right after inserting it, when a parallel receipt over-received). */
    async delete(id: string) {
      await db.exec('DELETE FROM receipts WHERE id = ?', [id]);
    },

    async deleteByPoIds(ids: readonly string[]) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM receipts WHERE po_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
