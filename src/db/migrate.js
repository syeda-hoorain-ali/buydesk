/**
 * Schema migrations for Forge SQL.
 *
 * Forge provides a "migration runner" in @forge/sql: you enqueue named DDL
 * statements and `run()` executes only those whose name it has not recorded
 * yet (it keeps its own __migrations table). Our statements are also
 * idempotent (`CREATE TABLE IF NOT EXISTS`), so a half-finished run is safe to
 * repeat.
 *
 * `ensureMigrated()` is called at the start of every cold invocation (see
 * src/forge/runtime.js) and by the hourly scheduled trigger (spec section 5).
 */
import { migrationRunner } from '@forge/sql';
import { MYSQL_SCHEMA } from './schema.mysql.js';

/**
 * Run every pending schema migration.
 * @param {object} [runner] injectable for tests; defaults to the real runner
 * @returns {Promise<string[]>} names of the migrations that ran now
 */
export async function runMigrations(runner = migrationRunner) {
  // enqueue() ignores a name that is already queued, so repeating this is fine.
  for (const migration of MYSQL_SCHEMA) runner.enqueue(migration.name, migration.sql);
  return runner.run();
}

// Remember success for the life of this warm function instance so only the
// first call after a cold start pays for the check.
let migrated = null;

/**
 * Make sure all tables exist. Concurrent callers share one in-flight promise;
 * a failure is forgotten so the next call retries.
 * @param {object} [runner] injectable for tests
 * @returns {Promise<void>}
 */
export function ensureMigrated(runner) {
  if (!migrated) {
    migrated = runMigrations(runner).then(
      () => undefined,
      (err) => {
        migrated = null;
        throw err;
      },
    );
  }
  return migrated;
}
