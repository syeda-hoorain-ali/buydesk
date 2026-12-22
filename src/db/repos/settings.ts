/**
 * Settings repository: a key/value table whose values are JSON documents
 * (project, currency, policy, roles, setup progress ...).
 */
import { isDuplicateKeyError, parseJson, toDbTime } from '../port';
import type { Db, DbJson } from '../port';

export function createSettingsRepo(db: Db) {
  return {
    /** @returns parsed value or null when the key is not set */
    async get<T = unknown>(key: string): Promise<T | null> {
      const rows = await db.query<{ setting_value: DbJson }>('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
      return rows[0] ? parseJson<T>(rows[0].setting_value) : null;
    },

    /** @returns every setting as { key: value } */
    async getAll(): Promise<Record<string, unknown>> {
      const rows = await db.query<{ setting_key: string; setting_value: DbJson }>('SELECT setting_key, setting_value FROM settings', []);
      return Object.fromEntries(rows.map((r) => [r.setting_key, parseJson<unknown>(r.setting_value)]));
    },

    /**
     * Insert or replace one setting. "Upsert" syntax differs between MySQL and
     * SQLite, so we SELECT first, then UPDATE or INSERT. We do NOT use "UPDATE,
     * then INSERT when affectedRows is 0": MySQL counts only rows whose values
     * actually changed, so saving identical data would report 0 and the INSERT
     * would then fail on the primary key. A parallel INSERT that wins the race
     * is handled by falling back to UPDATE.
     */
    async set(key: string, value: unknown, now: Date = new Date()): Promise<void> {
      const text = JSON.stringify(value);
      const at = toDbTime(now);
      const update = () => db.exec('UPDATE settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?', [text, at, key]);
      const existing = await db.query<{ setting_key: string }>('SELECT setting_key FROM settings WHERE setting_key = ?', [key]);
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
