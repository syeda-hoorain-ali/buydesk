/**
 * Forge SQL adapter for the db port (production).
 *
 * Forge SQL is a hosted MySQL-compatible (TiDB) database that Atlassian runs
 * for each installation of the app. The `@forge/sql` package talks to it:
 *
 *   const result = await sql.prepare('SELECT ... WHERE id = ?').bindParams(id).execute();
 *   result.rows  // SELECT -> array of row objects
 *                // INSERT/UPDATE/DELETE -> { affectedRows, ... } (UpdateQueryResponse)
 *
 * This file wraps that API in the two-function db port described in
 * src/db/port.js, and exposes a migration helper that creates the tables.
 */
import sql, { migrationRunner } from '@forge/sql';
import { MYSQL_SCHEMA } from './schema.mysql.js';

/** Forge SQL rejects `undefined` parameters; send SQL NULL instead. */
function normaliseParams(params = []) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

/**
 * Build the db port backed by Forge SQL.
 * @param {object} [client] injectable for tests; defaults to the real `sql` client
 * @returns {{query:Function, exec:Function}}
 */
export function createForgeDb(client = sql) {
  return {
    async query(statement, params) {
      const result = await client.prepare(statement).bindParams(...normaliseParams(params)).execute();
      return Array.isArray(result.rows) ? result.rows : [];
    },
    async exec(statement, params) {
      const result = await client.prepare(statement).bindParams(...normaliseParams(params)).execute();
      return { affectedRows: Number(result.rows?.affectedRows ?? 0) };
    },
  };
}

/**
 * Run every pending schema migration through the Forge migration runner.
 * The runner remembers which names already ran, so this is cheap to repeat.
 * @param {object} [runner] injectable for tests; defaults to the real runner
 * @returns {Promise<string[]>} names of migrations that ran now
 */
export async function runMigrations(runner = migrationRunner) {
  for (const migration of MYSQL_SCHEMA) runner.enqueue(migration.name, migration.sql);
  return runner.run();
}

// Remember success for the life of this (warm) function instance so only the
// first call after a cold start pays for the migration check.
let migrated = null;

/**
 * Guard to call at the start of every invocation (spec section 5): makes
 * sure the tables exist before any query runs. Concurrent callers share one
 * in-flight promise; a failure is forgotten so the next call retries.
 * @returns {Promise<void>}
 */
export function ensureMigrated() {
  if (!migrated) {
    migrated = runMigrations().then(
      () => undefined,
      (err) => {
        migrated = null;
        throw err;
      },
    );
  }
  return migrated;
}
