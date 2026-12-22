/**
 * Budgets: one amount per cost center and period (unique on cost center +
 * period start).
 */
import { fromDbDate, isDuplicateKeyError, num } from '../port';
import type { Db, DbNumber, DbTime } from '../port';
import type { Budget, NewBudget } from '../types';

/** The table row as the database returns it. */
interface BudgetRow {
  id: string;
  cost_center_id: string;
  period_start: DbTime;
  period_end: DbTime;
  amount_minor: DbNumber;
  is_demo: DbNumber | null;
}

function fromRow(r: BudgetRow): Budget {
  return {
    id: r.id,
    costCenterId: r.cost_center_id,
    periodStart: fromDbDate(r.period_start),
    periodEnd: fromDbDate(r.period_end),
    amountMinor: num(r.amount_minor),
    isDemo: Number(r.is_demo) === 1,
  };
}

export function createBudgetsRepo(db: Db) {
  return {
    async get(costCenterId: string, periodStart: string): Promise<Budget | null> {
      const rows = await db.query<BudgetRow>('SELECT * FROM budgets WHERE cost_center_id = ? AND period_start = ?', [costCenterId, periodStart]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async listByPeriod(periodStart: string) {
      const rows = await db.query<BudgetRow>('SELECT * FROM budgets WHERE period_start = ?', [periodStart]);
      return rows.map(fromRow);
    },

    async listByCostCenter(costCenterId: string) {
      const rows = await db.query<BudgetRow>('SELECT * FROM budgets WHERE cost_center_id = ? ORDER BY period_start', [costCenterId]);
      return rows.map(fromRow);
    },

    /**
     * The newest budget of a cost center whose period starts on or before
     * `periodStart` (used to carry a budget forward into a period that has
     * none yet). null when the cost center never had a budget.
     */
    async getLatestOnOrBefore(costCenterId: string, periodStart: string) {
      const rows = await db.query<BudgetRow>(
        'SELECT * FROM budgets WHERE cost_center_id = ? AND period_start <= ? ORDER BY period_start DESC LIMIT 1',
        [costCenterId, periodStart],
      );
      return rows[0] ? fromRow(rows[0]) : null;
    },

    /**
     * Insert, or change the amount when the period already has a budget.
     *
     * Why SELECT first instead of "UPDATE, and INSERT when 0 rows changed"?
     * On MySQL/TiDB `affectedRows` of an UPDATE counts rows whose values really
     * CHANGED, so re-saving the same amount reports 0 and the follow-up INSERT
     * would hit the unique key. We look first, and if a parallel writer inserts
     * between our SELECT and INSERT we fall back to an UPDATE.
     */
    async upsert(b: NewBudget): Promise<void> {
      const update = () => db.exec(
        'UPDATE budgets SET amount_minor = ?, period_end = ? WHERE cost_center_id = ? AND period_start = ?',
        [b.amountMinor, b.periodEnd, b.costCenterId, b.periodStart],
      );
      if (await this.get(b.costCenterId, b.periodStart)) {
        await update();
        return;
      }
      try {
        await db.exec(
          'INSERT INTO budgets (id, cost_center_id, period_start, period_end, amount_minor, is_demo) VALUES (?, ?, ?, ?, ?, ?)',
          [b.id, b.costCenterId, b.periodStart, b.periodEnd, b.amountMinor, b.isDemo ? 1 : 0],
        );
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        await update();
      }
    },

    /** Remove every budget of one cost center (only used when the cost center itself is removed). */
    async deleteByCostCenter(costCenterId: string) {
      await db.exec('DELETE FROM budgets WHERE cost_center_id = ?', [costCenterId]);
    },

    async deleteDemo() {
      const result = await db.exec('DELETE FROM budgets WHERE is_demo = 1', []);
      return result.affectedRows;
    },
  };
}
