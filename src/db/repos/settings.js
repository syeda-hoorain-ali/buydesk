/**
 * Settings repository: a key/value table whose values are JSON documents
 * (project, currency, policy, roles, setup progress ...).
 */
import { parseJson, toDbTime } from '../port.js';

export function createSettingsRepo(db) {
  return {
    /** @returns {Promise<*>} parsed value or null when the key is not set */
    async get(key) {
      const rows = await db.query('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
      return rows.length ? parseJson(rows[0].setting_value) : null;
    },

    /** @returns {Promise<Object<string,*>>} every setting as { key: value } */
    async getAll() {
      const rows = await db.query('SELECT setting_key, setting_value FROM settings', []);
      return Object.fromEntries(rows.map((r) => [r.setting_key, parseJson(r.setting_value)]));
    },

    /**
     * Insert or replace one setting. Done as UPDATE-then-INSERT because
     * "upsert" syntax differs between MySQL and SQLite.
     */
    async set(key, value, now = new Date()) {
      const text = JSON.stringify(value);
      const at = toDbTime(now);
      const updated = await db.exec('UPDATE settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?', [text, at, key]);
      if (updated.affectedRows === 0) {
        await db.exec('INSERT INTO settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)', [key, text, at]);
      }
    },
  };
}
