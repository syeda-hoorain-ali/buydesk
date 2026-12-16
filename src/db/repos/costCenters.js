/**
 * Cost centers and their Jira group mapping (used to default a requester's
 * cost center from the groups they belong to, FR-03).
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
  };
}

export function createCostCentersRepo(db) {
  return {
    async list() {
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
        'INSERT INTO cost_centers (id, code, name, owner_account_id, finance_account_id, is_demo) VALUES (?, ?, ?, ?, ?, ?)',
        [cc.id, cc.code.toUpperCase(), cc.name, cc.ownerAccountId, cc.financeAccountId ?? null, cc.isDemo ? 1 : 0],
      );
    },

    async update(cc) {
      await db.exec(
        'UPDATE cost_centers SET name = ?, owner_account_id = ?, finance_account_id = ? WHERE id = ?',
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
     * Remove one cost center and its group mapping. The service only calls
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
