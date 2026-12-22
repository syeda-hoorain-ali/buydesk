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
 * src/forge/runtime.ts) and by the hourly scheduled trigger (spec section 5).
 */
import { migrationRunner } from '@forge/sql';
import { MYSQL_SCHEMA } from './schema.mysql';

/** The part of Forge's migration runner we use, so tests can pass a small fake. */
export interface MigrationRunnerLike {
  enqueue(name: string, statement: string): unknown;
  run(): Promise<string[]>;
}

/**
 * Run every pending schema migration.
 * @param [runner] injectable for tests; defaults to the real runner
 * @returns names of the migrations that ran now
 */
export async function runMigrations(runner: MigrationRunnerLike = migrationRunner): Promise<string[]> {
  // enqueue() ignores a name that is already queued, so repeating this is fine.
  for (const migration of MYSQL_SCHEMA) runner.enqueue(migration.name, migration.sql);
  return runner.run();
}

/** Raised when the schema is not ready yet but progress is being made. */
export class MigrationPendingError extends Error {
  code: 'MIGRATING';

  constructor(message = 'BuyDesk is preparing its database. This can take a few minutes; please reload shortly.') {
    super(message);
    this.name = 'MigrationPendingError';
    this.code = 'MIGRATING';
  }
}

/** Is this the Forge SQL "too many schema changes right now" error (HTTP 429)? */
export function isRateLimit(error: unknown): boolean {
  const err = error as { code?: unknown; cause?: { code?: unknown; responseDetails?: { status?: unknown } } } | null | undefined;
  const text = `${err?.code ?? ''} ${err?.cause?.code ?? ''} ${err?.cause?.responseDetails?.status ?? ''}`;
  return /RATE_LIMIT|429/.test(text);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Remember success for the life of this warm function instance so only the
// first call after a cold start pays for the check.
let migrated: Promise<void> | null = null;
// After a rate-limit failure, do not hammer the database: fail fast for a while.
let backoffUntil = 0;

/**
 * Make sure all tables exist.
 *
 * Forge limits how many schema changes (DDL) one installation may run per
 * minute, and the runner remembers what it finished. So a rate-limit error is
 * not a failure: we wait a little and continue, and if time runs out we raise
 * MigrationPendingError (a friendly "try again shortly") instead of a crash.
 *
 * @param [runner] injectable for tests
 * @param [opts]
 */
export function ensureMigrated(
  runner?: MigrationRunnerLike,
  opts: { budgetMs?: number; waitMs?: number; now?: () => number } = {},
): Promise<void> {
  const { budgetMs = 30_000, waitMs = 12_000, now = Date.now } = opts;
  if (!migrated) {
    if (now() < backoffUntil) return Promise.reject(new MigrationPendingError());
    migrated = (async () => {
      const startedAt = now();
      for (;;) {
        try {
          await runMigrations(runner);
          return;
        } catch (err) {
          if (!isRateLimit(err)) throw err;
          if (now() - startedAt + waitMs >= budgetMs) {
            backoffUntil = now() + 45_000;
            throw new MigrationPendingError();
          }
          await sleep(waitMs);
        }
      }
    })().catch((err) => {
      migrated = null;
      throw err;
    });
  }
  return migrated;
}

/** Test helper: forget cached state. */
export function resetMigrationState() {
  migrated = null;
  backoffUntil = 0;
}
