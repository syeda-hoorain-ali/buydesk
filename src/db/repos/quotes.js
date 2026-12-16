/**
 * Vendor quotes attached to a request (FR-18). raw_text is untrusted pasted
 * text, capped at 20,000 characters by the service before it gets here.
 */
import { fromDbDate, fromDbTime, num, parseJson, toDbTime } from '../port.js';
import { jsonOrNull, placeholders } from './helpers.js';

function fromRow(r) {
  return {
    id: r.id,
    requestId: r.request_id,
    vendor: r.vendor,
    totalMinor: num(r.total_minor),
    unitPriceMinor: num(r.unit_price_minor),
    lines: parseJson(r.lines_json),
    deliveryDays: num(r.delivery_days),
    terms: r.terms ?? '',
    validUntil: fromDbDate(r.valid_until),
    rawText: r.raw_text ?? null,
    addedBy: r.added_by,
    createdAt: fromDbTime(r.created_at),
  };
}

export function createQuotesRepo(db) {
  return {
    async listByRequest(requestId) {
      const rows = await db.query('SELECT * FROM quotes WHERE request_id = ? ORDER BY created_at, id', [requestId]);
      return rows.map(fromRow);
    },

    async getById(id) {
      const rows = await db.query('SELECT * FROM quotes WHERE id = ?', [id]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    async insert(q) {
      await db.exec(
        `INSERT INTO quotes (id, request_id, vendor, total_minor, unit_price_minor, lines_json, delivery_days, terms,
          valid_until, raw_text, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          q.id, q.requestId, q.vendor, q.totalMinor, q.unitPriceMinor ?? null, jsonOrNull(q.lines), q.deliveryDays,
          q.terms ?? null, q.validUntil ?? null, q.rawText ?? null, q.addedBy, toDbTime(q.createdAt),
        ],
      );
    },

    async deleteByRequestIds(ids) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM quotes WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
