/**
 * Small helpers shared by the repositories. Nothing here knows about a
 * specific table.
 */
import type { SqlParam } from '../port';

/**
 * "?, ?, ?" for an IN (...) list of `count` values.
 * @param count
 */
export function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * Build the "SET a = ?, b = ?" part of an UPDATE from a camelCase object.
 *
 * Only keys listed in `columnMap` (camelCase -> column_name) are allowed, so a
 * caller can never inject an arbitrary column name into SQL. Keys whose value
 * is `undefined` are skipped (they mean "leave unchanged"); `null` is written
 * as SQL NULL.
 *
 * @param columnMap allowed fields
 * @param fields values to write
 * @param [convert] optional per-field converters (e.g. JSON.stringify)
 */
export function buildSet<F extends object>(
  columnMap: Readonly<Record<string, string>>,
  fields: F,
  convert: { [K in keyof F]?: (value: F[K]) => SqlParam } = {},
): { sql: string; params: SqlParam[] } {
  // Object.entries loses the link between a key and its value type, so look converters up by plain string.
  const converters = convert as Record<string, ((value: unknown) => SqlParam) | undefined>;
  const parts: string[] = [];
  const params: SqlParam[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const column = columnMap[key];
    if (!column) throw new Error(`Unknown field for update: ${key}`);
    parts.push(`${column} = ?`);
    const converter = converters[key];
    params.push(converter ? converter(value) : (value as SqlParam));
  }
  return { sql: parts.join(', '), params };
}

/** JSON.stringify that keeps null as SQL NULL. */
export function jsonOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/** Booleans are stored as 0/1 in both dialects. */
export function bit(value: unknown): 0 | 1 {
  return value ? 1 : 0;
}
