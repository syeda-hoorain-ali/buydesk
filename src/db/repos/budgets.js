/**
 * Budgets: one amount per cost center and period (unique on cost center +
 * period start).
 */
import { fromDbDate, num } from '../port.js';

function fromRow(r) {
  return {
    id: r.id,
    costCenterId: r.cost_center_id,
    periodStart: fromDbDate(r.period_start),
    periodEnd: fromDbDate(r.period_end),
    amountMinor: num(r.amount_minor),
    isDemo: Number(r.is_demo) === 1,
  };
}

export function createBudgetsRepo(db) {
  return {
    async get(costCenterId, periodStart) {
      const rows = await db.query('SELECT * FROM budgets WHERE cost_center_id = ? AND period_start = ?', [costCenterId, periodStart]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    async listByPeriod(periodStart) {
      const rows = await db.query('SELECT * FROM budgets WHERE period_start = ?', [periodStart]);
      return rows.map(fromRow);
    },

    async listByCostCenter(costCenterId) {
      const rows = await db.query('SELECT * FROM budgets WHERE cost_center_id = ? ORDER BY period_start', [costCenterId]);
      return rows.map(fromRow);
    },

    /** Insert, or change the amount when the period already has a budget. */
    async upsert(b) {
      const updated = await db.exec(
        'UPDATE budgets SET amount_minor = ?, period_end = ? WHERE cost_center_id = ? AND period_start = ?',
        [b.amountMinor, b.periodEnd, b.costCenterId, b.periodStart],
      );
      if (updated.affectedRows === 0) {
        await db.exec(
          'INSERT INTO budgets (id, cost_center_id, period_start, period_end, amount_minor, is_demo) VALUES (?, ?, ?, ?, ?, ?)',
          [b.id, b.costCenterId, b.periodStart, b.periodEnd, b.amountMinor, b.isDemo ? 1 : 0],
        );
      }
    },

    async deleteDemo() {
      const result = await db.exec('DELETE FROM budgets WHERE is_demo = 1', []);
      return result.affectedRows;
    },
  };
}
