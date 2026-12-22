/**
 * TEST HELPER (not a test file): an in-memory SQLite db port that behaves like
 * MySQL/TiDB (Forge SQL) in the two ways that have bitten us:
 *
 * 1. `affectedRows` of an UPDATE counts rows whose values really CHANGED
 *    (MySQL's default "changed rows"), not rows that matched the WHERE.
 *    Re-saving identical data therefore reports 0.
 * 2. DATETIME parameters are strict: a value that starts like a date-time
 *    ('YYYY-MM-DD ...') must be a valid 'YYYY-MM-DD HH:MM:SS[.fff]' literal.
 *    A sort trick such as '2026-12-31 99' throws, as TiDB rejects it.
 *
 * How (1) works: an `UPDATE t SET a = ?, b = x WHERE cond` is rewritten to
 *   UPDATE t SET a = ?, b = x WHERE (cond) AND NOT (a IS ? AND b IS x)
 * with the SET parameters repeated at the end, so rows that already hold the
 * new values are not touched and not counted. Assignments such as
 * `version = version + 1` are never "already equal", exactly as on MySQL.
 */
import { createSqliteDb } from '../../src/db/sqliteDb.ts';

const DATETIME_LIKE = /^\d{4}-\d{2}-\d{2}[ T]/;
const STRICT_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?$/;

/** Throw like TiDB would for an invalid DATETIME literal. */
export function assertDatetimeParam(value) {
  if (typeof value !== 'string' || !DATETIME_LIKE.test(value)) return;
  const m = STRICT_DATETIME.exec(value);
  const bad = () => new Error(`Incorrect datetime value: '${value}'`);
  if (!m) throw bad();
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) throw bad();
}

/** Split "a = ?, b = c + 1" on top-level commas (no parentheses in our SQL, but be safe). */
function splitAssignments(setSql) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of setSql) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

const countMarks = (sql) => (sql.match(/\?/g) ?? []).length;

/**
 * Rewrite an UPDATE so only rows that change are updated (and counted).
 * @returns {{sql:string, params:any[]}}
 */
export function changedRowsUpdate(sql, params) {
  const m = /^\s*UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i.exec(sql);
  if (!m) return { sql, params };
  const [, table, setSql, whereSql] = m;
  const setParamCount = countMarks(setSql);
  const setParams = params.slice(0, setParamCount);
  const whereParams = params.slice(setParamCount);
  const same = splitAssignments(setSql).map((a) => {
    const eq = a.indexOf('=');
    return `${a.slice(0, eq).trim()} IS ${a.slice(eq + 1).trim()}`;
  });
  return {
    sql: `UPDATE ${table} SET ${setSql} WHERE (${whereSql}) AND NOT (${same.join(' AND ')})`,
    params: [...setParams, ...whereParams, ...setParams],
  };
}

/**
 * Create the MySQL-like db port (same shape as createSqliteDb: query, exec, raw).
 * @param {object} [opts] passed to createSqliteDb
 */
export function createMysqlLikeDb(opts) {
  const inner = createSqliteDb(opts);
  return {
    ...inner,
    async query(sql, params = []) {
      params.forEach(assertDatetimeParam);
      return inner.query(sql, params);
    },
    async exec(sql, params = []) {
      params.forEach(assertDatetimeParam);
      const rewritten = changedRowsUpdate(sql, params);
      return inner.exec(rewritten.sql, rewritten.params);
    },
  };
}
