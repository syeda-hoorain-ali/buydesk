/**
 * Counters repository: hands out sequential numbers such as request numbers
 * (BD-0001), PO numbers (PO-0001) and the audit sequence.
 *
 * Forge SQL multi-statement transactions are unverified, so the increment is a
 * "compare and swap": read the value, then `UPDATE ... SET value = new WHERE
 * value = old`. If another invocation got there first the UPDATE changes 0
 * rows and we simply try again. Two callers can never receive the same number.
 */
import { num } from '../port.js';

const MAX_ATTEMPTS = 20;

export function createCountersRepo(db) {
  return {
    /**
     * Increment counter `name` and return the new value (first call returns 1).
     * @param {string} name e.g. 'request', 'po', 'audit'
     * @returns {Promise<number>}
     */
    async next(name) {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const rows = await db.query('SELECT value FROM counters WHERE name = ?', [name]);
        if (rows.length === 0) {
          try {
            await db.exec('INSERT INTO counters (name, value) VALUES (?, ?)', [name, 1]);
            return 1;
          } catch {
            continue; // someone else inserted it first: loop and increment instead
          }
        }
        const current = num(rows[0].value);
        const result = await db.exec('UPDATE counters SET value = ? WHERE name = ? AND value = ?', [current + 1, name, current]);
        if (result.affectedRows === 1) return current + 1;
      }
      throw new Error(`Could not increment counter ${name}: too much contention.`);
    },

    /** Current value without changing it (0 when the counter does not exist yet). */
    async peek(name) {
      const rows = await db.query('SELECT value FROM counters WHERE name = ?', [name]);
      return rows.length ? num(rows[0].value) : 0;
    },

    /**
     * Raise a counter to at least `value` (used by the demo seed, which writes
     * BD-0001.. directly). Never lowers it, so numbers are never reused.
     */
    async raiseTo(name, value) {
      const current = await this.peek(name);
      if (current >= value) return current;
      if (current === 0) {
        const rows = await db.query('SELECT value FROM counters WHERE name = ?', [name]);
        if (rows.length === 0) {
          await db.exec('INSERT INTO counters (name, value) VALUES (?, ?)', [name, value]);
          return value;
        }
      }
      await db.exec('UPDATE counters SET value = ? WHERE name = ? AND value < ?', [value, name, value]);
      return value;
    },
  };
}
