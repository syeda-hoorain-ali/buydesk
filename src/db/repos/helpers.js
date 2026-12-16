/**
 * Small helpers shared by the repositories. Nothing here knows about a
 * specific table.
 */

/**
 * "?, ?, ?" for an IN (...) list of `count` values.
 * @param {number} count
 * @returns {string}
 */
export function placeholders(count) {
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
 * @param {Object<string,string>} columnMap allowed fields
 * @param {object} fields values to write
 * @param {Object<string,Function>} [convert] optional per-field converters (e.g. JSON.stringify)
 * @returns {{sql:string, params:any[]}}
 */
export function buildSet(columnMap, fields, convert = {}) {
  const parts = [];
  const params = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const column = columnMap[key];
    if (!column) throw new Error(`Unknown field for update: ${key}`);
    parts.push(`${column} = ?`);
    params.push(convert[key] ? convert[key](value) : value);
  }
  return { sql: parts.join(', '), params };
}

/** JSON.stringify that keeps null as SQL NULL. */
export function jsonOrNull(value) {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/** Booleans are stored as 0/1 in both dialects. */
export function bit(value) {
  return value ? 1 : 0;
}
