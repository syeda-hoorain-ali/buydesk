/**
 * In-memory SQLite adapter for the db port. TESTS ONLY.
 *
 * Uses Node's built-in `node:sqlite` module (no npm package needed). Forge
 * code paths must never import this file: Forge runs against Forge SQL, see
 * src/db/forgeDb.js.
 */
import { DatabaseSync } from 'node:sqlite';
import { SQLITE_SCHEMA } from './schema.sqlite.js';

/**
 * node:sqlite only binds numbers, strings, bigints, buffers and null.
 * Turn booleans into 1/0 and undefined into null so callers do not have to.
 * @param {any[]} params
 */
function normaliseParams(params = []) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

/**
 * Create a fresh in-memory database with the full schema applied.
 * @param {{schema?: {name:string, sql:string}[]}} [opts]
 * @returns {{query:Function, exec:Function, close:Function, raw:DatabaseSync}}
 */
export function createSqliteDb(opts = {}) {
  const database = new DatabaseSync(':memory:');
  for (const migration of opts.schema ?? SQLITE_SCHEMA) database.exec(migration.sql);

  return {
    /** SELECT: resolves to an array of plain row objects. */
    async query(sql, params) {
      // Spread into a plain object: node:sqlite rows have a null prototype.
      return database.prepare(sql).all(...normaliseParams(params)).map((row) => ({ ...row }));
    },
    /** INSERT/UPDATE/DELETE: resolves to { affectedRows }. */
    async exec(sql, params) {
      const info = database.prepare(sql).run(...normaliseParams(params));
      return { affectedRows: Number(info.changes) };
    },
    /** Free the memory (optional in tests). */
    close() {
      database.close();
    },
    /** Escape hatch for test assertions only. */
    raw: database,
  };
}
