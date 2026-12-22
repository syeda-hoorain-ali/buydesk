/**
 * Vendor quotes attached to a request (FR-18). raw_text is untrusted pasted
 * text, capped at 20,000 characters by the service before it gets here.
 */
import { fromDbDate, fromDbTime, num, parseJson, toDbTime } from '../port';
import type { Db, DbJson, DbNumber, DbTime } from '../port';
import type { NewQuote, Quote, QuoteLines } from '../types';
import { jsonOrNull, placeholders } from './helpers';

/** The table row as the database returns it. */
interface QuoteRow {
  id: string;
  request_id: string;
  vendor: string;
  total_minor: DbNumber;
  unit_price_minor: DbNumber | null;
  lines_json: DbJson | null;
  delivery_days: DbNumber;
  terms: string | null;
  valid_until: DbTime | null;
  raw_text: string | null;
  added_by: string;
  created_at: DbTime;
}

function fromRow(r: QuoteRow): Quote {
  return {
    id: r.id,
    requestId: r.request_id,
    vendor: r.vendor,
    totalMinor: num(r.total_minor),
    unitPriceMinor: num(r.unit_price_minor),
    lines: parseJson<QuoteLines>(r.lines_json),
    deliveryDays: num(r.delivery_days),
    terms: r.terms ?? '',
    validUntil: fromDbDate(r.valid_until),
    rawText: r.raw_text ?? null,
    addedBy: r.added_by,
    createdAt: fromDbTime(r.created_at),
  };
}

export function createQuotesRepo(db: Db) {
  return {
    async listByRequest(requestId: string) {
      const rows = await db.query<QuoteRow>('SELECT * FROM quotes WHERE request_id = ? ORDER BY created_at, id', [requestId]);
      return rows.map(fromRow);
    },

    async getById(id: string) {
      const rows = await db.query<QuoteRow>('SELECT * FROM quotes WHERE id = ?', [id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async insert(q: NewQuote): Promise<void> {
      await db.exec(
        `INSERT INTO quotes (id, request_id, vendor, total_minor, unit_price_minor, lines_json, delivery_days, terms,
          valid_until, raw_text, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          q.id, q.requestId, q.vendor, q.totalMinor, q.unitPriceMinor ?? null, jsonOrNull(q.lines), q.deliveryDays,
          q.terms ?? null, q.validUntil ?? null, q.rawText ?? null, q.addedBy, toDbTime(q.createdAt),
        ],
      );
    },

    /**
     * Retention (spec 11.4): blank the pasted raw_text of quotes whose request
     * reached a terminal state (REJECTED, CLOSED, CANCELLED) and was last
     * changed before `cutoff`. The quote row itself (vendor, totals) stays.
     * @returns quotes cleared
     */
    async purgeRawText(cutoff: Date | string): Promise<number> {
      const result = await db.exec(
        `UPDATE quotes SET raw_text = NULL WHERE raw_text IS NOT NULL AND request_id IN (
           SELECT id FROM requests WHERE status IN ('REJECTED', 'CLOSED', 'CANCELLED') AND updated_at < ?)`,
        [toDbTime(cutoff)],
      );
      return result.affectedRows;
    },

    async deleteByRequestIds(ids: readonly string[]) {
      if (ids.length === 0) return;
      await db.exec(`DELETE FROM quotes WHERE request_id IN (${placeholders(ids.length)})`, ids);
    },
  };
}
