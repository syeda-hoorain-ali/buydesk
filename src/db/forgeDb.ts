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
 * src/db/port.ts. Table creation lives in src/db/migrate.ts.
 */
// Named import: the package exports `sql` by name, which avoids default-import interop differences in the bundler.
import { sql } from '@forge/sql';
import type { Db, SqlParam } from './port';

/** The one method of the Forge SQL client we use, so tests can pass a small fake. */
export interface SqlClientLike {
  prepare(statement: string): { bindParams(...params: unknown[]): { execute(): Promise<{ rows: unknown }> } };
}

/** Forge SQL rejects `undefined` parameters; send SQL NULL instead. */
function normaliseParams(params: readonly SqlParam[] = []): (string | number | null)[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

/**
 * Build the db port backed by Forge SQL.
 * @param [client] injectable for tests; defaults to the real `sql` client
 */
export function createForgeDb(client: SqlClientLike = sql): Db {
  return {
    async query<Row extends object>(statement: string, params?: readonly SqlParam[]) {
      const result = await client.prepare(statement).bindParams(...normaliseParams(params)).execute();
      return Array.isArray(result.rows) ? (result.rows as Row[]) : [];
    },
    async exec(statement: string, params?: readonly SqlParam[]) {
      const result = await client.prepare(statement).bindParams(...normaliseParams(params)).execute();
      const summary = result.rows as { affectedRows?: number } | null | undefined;
      return { affectedRows: Number(summary?.affectedRows ?? 0) };
    },
  };
}
