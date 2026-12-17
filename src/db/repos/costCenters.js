/**
 * Cost centers and their Jira group mapping (used to default a requester's
 * cost center from the groups they belong to, FR-03).
 *
 * Removal is SOFT: `deactivate` sets is_active = 0 and drops the group
 * mapping, but keeps the row, so every request that points at the cost
 * center (even one created in the same instant as the removal) still finds
 * it. `list()` returns active cost centers only (what people can pick);
 * `listAll()` also returns deactivated ones (to label old requests).
 * Saving a deactivated code again (`update`) reactivates it.
 */
import { placeholders } from './helpers.js';

function fromRow(r) {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    ownerAccountId: r.owner_account_id,
    financeAccountId: r.finance_account_id ?? null,
    isDemo: Number(r.is_demo) === 1,
    // Rows created before the v003 migration have no value yet: treat as active.
    isActive: r.is_active === undefined || r.is_active === null ? true : Number(r.is_active) === 1,
  };
}

export function createCostCentersRepo(db) {
  return {
    /** Active cost centers only (the ones requests can be filed against). */
    async list() {
      const rows = await db.query('SELECT * FROM cost_centers WHERE is_active = 1 ORDER BY code', []);
      return rows.map(fromRow);
    },

    /** Every cost center, deactivated ones included (labels for old requests, role lookups). */
    async listAll() {
      const rows = await db.query('SELECT * FROM cost_centers ORDER BY code', []);
      return rows.map(fromRow);
    },

    async getById(id) {
      const rows = await db.query('SELECT * FROM cost_centers WHERE id = ?', [id]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    async getByCode(code) {
      const rows = await db.query('SELECT * FROM cost_centers WHERE code = ?', [String(code).toUpperCase()]);
      return rows.length ? fromRow(rows[0]) : null;
    },

    /** Codes are stored upper case so lookups are case-insensitive. */
    async insert(cc) {
      await db.exec(
        'INSERT INTO cost_centers (id, code, name, owner_account_id, finance_account_id, is_demo, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        [cc.id, cc.code.toUpperCase(), cc.name, cc.ownerAccountId, cc.financeAccountId ?? null, cc.isDemo ? 1 : 0],
      );
    },

    /** Update the details; also reactivates a cost center that was removed earlier. */
    async update(cc) {
      await db.exec(
        'UPDATE cost_centers SET name = ?, owner_account_id = ?, finance_account_id = ?, is_active = 1 WHERE id = ?',
        [cc.name, cc.ownerAccountId, cc.financeAccountId ?? null, cc.id],
      );
    },

    /** @returns {Promise<{costCenterId:string, groupName:string}[]>} */
    async listGroups() {
      const rows = await db.query('SELECT cost_center_id, jira_group_name FROM cost_center_groups', []);
      return rows.map((r) => ({ costCenterId: r.cost_center_id, groupName: r.jira_group_name }));
    },

    /** Replace the group list of one cost center. */
    async setGroups(costCenterId, groups) {
      await db.exec('DELETE FROM cost_center_groups WHERE cost_center_id = ?', [costCenterId]);
      for (const group of new Set(groups)) {
        await db.exec('INSERT INTO cost_center_groups (cost_center_id, jira_group_name) VALUES (?, ?)', [costCenterId, group]);
      }
    },

    /**
     * Soft removal (admin page): drop the group mapping (so nobody defaults
     * to it any more) and mark the row inactive (so it is no longer offered).
     * The row itself stays, so no request can ever lose its cost center.
     */
    async deactivate(id) {
      await db.exec('DELETE FROM cost_center_groups WHERE cost_center_id = ?', [id]);
      await db.exec('UPDATE cost_centers SET is_active = 0 WHERE id = ?', [id]);
    },

    /**
     * Hard removal of one cost center and its group mapping. The service only calls
     * this when no request references the cost center.
     */
    async delete(id) {
      await db.exec('DELETE FROM cost_center_groups WHERE cost_center_id = ?', [id]);
      await db.exec('DELETE FROM cost_centers WHERE id = ?', [id]);
    },

    /** Remove the demo cost centers and their group mappings (seed removal). */
    async deleteDemo() {
      const rows = await db.query('SELECT id FROM cost_centers WHERE is_demo = 1', []);
      const ids = rows.map((r) => r.id);
      if (ids.length === 0) return 0;
      await db.exec(`DELETE FROM cost_center_groups WHERE cost_center_id IN (${placeholders(ids.length)})`, ids);
      const result = await db.exec('DELETE FROM cost_centers WHERE is_demo = 1', []);
      return result.affectedRows;
    },
  };
}
