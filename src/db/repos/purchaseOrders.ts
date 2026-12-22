/** Purchase orders: one per request in v1 (FR-21), numbered PO-0001. */
import { fromDbTime, num, toDbTime } from '../port';
import type { Db, DbNumber, DbTime } from '../port';
import type { NewPurchaseOrder, PurchaseOrder } from '../types';
import { placeholders } from './helpers';

/** The table row as the database returns it. */
interface PurchaseOrderRow {
  id: string;
  request_id: string;
  po_no: string;
  vendor: string | null;
  total_minor: DbNumber;
  terms: string | null;
  issued_at: DbTime;
  issued_by: string;
}

function fromRow(r: PurchaseOrderRow): PurchaseOrder {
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

export function createPurchaseOrdersRepo(db: Db) {
  return {
    async getByRequest(requestId: string) {
      const rows = await db.query<PurchaseOrderRow>('SELECT * FROM purchase_orders WHERE request_id = ?', [requestId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async insert(po: NewPurchaseOrder): Promise<void> {
      await db.exec(
        'INSERT INTO purchase_orders (id, request_id, po_no, vendor, total_minor, terms, issued_at, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [po.id, po.requestId, po.poNo, po.vendor ?? null, po.totalMinor, po.terms ?? null, toDbTime(po.issuedAt), po.issuedBy],
      );
    },

    async listIdsByRequestIds(ids: readonly string[]) {
      if (ids.length === 0) return [];
      const rows = await db.query<{ id: string }>(`SELECT id FROM purchase_orders WHERE request_id IN (${placeholders(ids.length)})`, ids);
      return rows.map((r) => r.id);
    },

    async deleteByRequestIds(ids: readonly string[]) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM purchase_orders WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
