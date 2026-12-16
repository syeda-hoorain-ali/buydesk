/**
 * CSV writing with CSV-injection protection.
 *
 * Spreadsheet apps treat a cell that starts with = + - @ (or a tab / carriage
 * return) as a FORMULA, so a malicious vendor name like `=HYPERLINK(...)`
 * could run when Finance opens the export. We prefix such cells with a single
 * quote so they are shown as text, and we quote cells containing commas,
 * quotes or line breaks as RFC 4180 requires.
 */

const FORMULA_START = /^[=+\-@\t\r]/;

/** Escape one cell. null/undefined become an empty cell. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

/**
 * Build a CSV document.
 * @param {string[]} header
 * @param {any[][]} rows
 * @returns {string} lines separated by CRLF
 */
export function toCsv(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}
