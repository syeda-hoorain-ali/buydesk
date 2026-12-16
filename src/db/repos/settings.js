/**
 * Settings repository: a key/value table whose values are JSON documents
 * (project, currency, policy, roles, setup progress ...).
 */
import { isDuplicateKeyError, parseJson, toDbTime } from '../port.js';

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
     * Insert or replace one setting. "Upsert" syntax differs between MySQL and
     * SQLite, so we SELECT first, then UPDATE or INSERT. We do NOT use "UPDATE,
     * then INSERT when affectedRows is 0": MySQL counts only rows whose values
     * actually changed, so saving identical data would report 0 and the INSERT
     * would then fail on the primary key. A parallel INSERT that wins the race
     * is handled by falling back to UPDATE.
     */
    async set(key, value, now = new Date()) {
      const text = JSON.stringify(value);
      const at = toDbTime(now);
      const update = () => db.exec('UPDATE settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?', [text, at, key]);
      const existing = await db.query('SELECT setting_key FROM settings WHERE setting_key = ?', [key]);
      if (existing.length) {
        await update();
        return;
      }
      try {
        await db.exec('INSERT INTO settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)', [key, text, at]);
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        await update();
      }
    },
  };
}
