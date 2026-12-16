/**
 * The "db port": the tiny interface every repository talks to.
 *
 * Why a port? Repositories (src/db/repos/*) should not care whether they run
 * against Forge SQL in production or an in-memory SQLite database in unit
 * tests. Both adapters expose the same two async functions:
 *
 *   db.query(sql, params) -> Promise<object[]>
 *       Runs a SELECT and resolves to the rows as plain objects
 *       ({ column_name: value }).
 *
 *   db.exec(sql, params)  -> Promise<{ affectedRows: number }>
 *       Runs an INSERT, UPDATE or DELETE and resolves to how many rows changed.
 *       Optimistic concurrency relies on `affectedRows` (0 means "someone else
 *       changed the row first").
 *
 * SQL rules that keep the two dialects (MySQL/TiDB and SQLite) compatible:
 *   - plain SELECT / INSERT / UPDATE / DELETE with `?` placeholders,
 *   - no vendor functions (NOW(), UUID(), AUTO_INCREMENT ...): ids and
 *     timestamps are produced in JavaScript,
 *   - money is an integer number of minor units (BIGINT),
 *   - timestamps are stored as text 'YYYY-MM-DD HH:MM:SS.mmm' (UTC) which both
 *     MySQL DATETIME(3) and SQLite accept and which sorts correctly as text,
 *   - dates are 'YYYY-MM-DD'.
 *
 * Adapters: src/db/forgeDb.js (production) and src/db/sqliteDb.js (tests only).
 */

/**
 * Throw early with a clear message if something that is not a db port is
 * passed to the repositories (makes wiring mistakes obvious in tests).
 * @param {*} db
 * @returns {{query:Function, exec:Function}} the same object
 */
export function assertDbPort(db) {
  if (!db || typeof db.query !== 'function' || typeof db.exec !== 'function') {
    throw new Error('A db port with query(sql, params) and exec(sql, params) is required.');
  }
  return db;
}

/**
 * Convert a JavaScript Date or ISO string into the stored timestamp text.
 * '2026-12-16T10:00:00.000Z' -> '2026-12-16 10:00:00.000'
 * @param {Date|string} value
 * @returns {string}
 */
export function toDbTime(value) {
  const iso = value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  return iso.slice(0, 23).replace('T', ' ');
}

/**
 * Convert a stored timestamp back to an ISO string ending in "Z".
 * Accepts what either database hands back (text with a space or a "T", with
 * or without milliseconds, or a Date object). null stays null.
 * @param {*} value
 * @returns {string|null}
 */
export function fromDbTime(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim().replace(' ', 'T');
  // Stored values are UTC; add the "Z" if the database dropped it.
  const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`;
  const parsed = new Date(withZone);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Normalise a stored DATE to 'YYYY-MM-DD' (MySQL drivers sometimes return a
 * full timestamp for DATE columns).
 * @param {*} value
 * @returns {string|null}
 */
export function fromDbDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * BIGINT columns can come back as strings from some drivers; make them numbers.
 * Money stays well inside Number.MAX_SAFE_INTEGER (9e15 minor units).
 * @param {*} value
 * @returns {number|null}
 */
export function num(value) {
  if (value === null || value === undefined) return null;
  return Number(value);
}

/**
 * Parse a JSON text column; returns `fallback` for empty or invalid JSON.
 * @param {*} value
 * @param {*} [fallback=null]
 */
export function parseJson(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value; // some drivers already parse JSON
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Start of the day AFTER `date`, as stored timestamp text. Used for half-open
 * date ranges: "on or before 2026-12-31" is written `< '2027-01-01 00:00:00.000'`.
 * (A trick such as '2026-12-31 99' sorts correctly as text in SQLite but is an
 * INVALID DATETIME literal on MySQL/TiDB, which rejects or mis-compares it.)
 * @param {string} date 'YYYY-MM-DD'
 * @returns {string} 'YYYY-MM-DD 00:00:00.000'
 */
export function startOfNextDay(date) {
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${date}`);
  d.setUTCDate(d.getUTCDate() + 1);
  return toDbTime(d);
}

/** Start of `date` as stored timestamp text: 'YYYY-MM-DD 00:00:00.000'. */
export function startOfDay(date) {
  return `${String(date).slice(0, 10)} 00:00:00.000`;
}

/**
 * True when a database error is a unique-key violation. MySQL/TiDB report
 * "Duplicate entry ..." (errno 1062, code ER_DUP_ENTRY); SQLite reports
 * "UNIQUE constraint failed" / SQLITE_CONSTRAINT.
 * @param {*} err
 */
export function isDuplicateKeyError(err) {
  const text = `${err?.code ?? ''} ${err?.errno ?? ''} ${err?.message ?? ''} ${err?.cause?.message ?? ''}`;
  return /ER_DUP_ENTRY|1062|Duplicate entry|UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY/i.test(text);
}
