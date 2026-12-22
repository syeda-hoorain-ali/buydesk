/**
 * SQLite schema used ONLY by unit tests (node:sqlite in memory).
 *
 * It mirrors src/db/schema.mysql.ts table for table and column for column so
 * the repositories run the same SQL against both. Differences are purely
 * dialect: SQLite has no inline non-unique KEY, so indexes are separate
 * `CREATE INDEX IF NOT EXISTS` statements, and types are loose (TEXT/INTEGER).
 * Every statement is idempotent.
 */
export const SQLITE_SCHEMA = [
  {
    name: 'v001_create_settings',
    sql: `CREATE TABLE IF NOT EXISTS settings (
      setting_key TEXT NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    name: 'v001_create_cost_centers',
    sql: `CREATE TABLE IF NOT EXISTS cost_centers (
      id TEXT NOT NULL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      owner_account_id TEXT NOT NULL,
      finance_account_id TEXT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    )`,
  },
  {
    name: 'v001_create_cost_center_groups',
    sql: `CREATE TABLE IF NOT EXISTS cost_center_groups (
      cost_center_id TEXT NOT NULL,
      jira_group_name TEXT NOT NULL,
      PRIMARY KEY (cost_center_id, jira_group_name)
    )`,
  },
  {
    name: 'v001_create_budgets',
    sql: `CREATE TABLE IF NOT EXISTS budgets (
      id TEXT NOT NULL PRIMARY KEY,
      cost_center_id TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0,
      UNIQUE (cost_center_id, period_start)
    )`,
  },
  {
    name: 'v001_create_requests',
    sql: `CREATE TABLE IF NOT EXISTS requests (
      id TEXT NOT NULL PRIMARY KEY,
      request_no TEXT NOT NULL UNIQUE,
      issue_key TEXT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NULL,
      justification TEXT NULL,
      requester_account_id TEXT NOT NULL,
      cost_center_id TEXT NOT NULL,
      need_by TEXT NULL,
      status TEXT NOT NULL,
      total_minor INTEGER NOT NULL DEFAULT 0,
      received_minor INTEGER NOT NULL DEFAULT 0,
      approved_total_minor INTEGER NULL,
      policy_snapshot TEXT NULL,
      match_result TEXT NULL,
      selected_quote_id TEXT NULL,
      source TEXT NOT NULL,
      client_label TEXT NULL,
      client_request_id TEXT NULL UNIQUE,
      version INTEGER NOT NULL DEFAULT 1,
      submitted_at TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0
    )`,
  },
  { name: 'v001_ix_requests_cc_status', sql: 'CREATE INDEX IF NOT EXISTS ix_requests_cc_status ON requests (cost_center_id, status)' },
  { name: 'v001_ix_requests_requester', sql: 'CREATE INDEX IF NOT EXISTS ix_requests_requester ON requests (requester_account_id)' },
  {
    name: 'v001_create_request_lines',
    sql: `CREATE TABLE IF NOT EXISTS request_lines (
      id TEXT NOT NULL PRIMARY KEY,
      request_id TEXT NOT NULL,
      line_no INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price_minor INTEGER NOT NULL,
      vendor TEXT NULL,
      category TEXT NULL,
      client_request_id TEXT NULL,
      UNIQUE (request_id, line_no)
    )`,
  },
  {
    name: 'v001_create_quotes',
    sql: `CREATE TABLE IF NOT EXISTS quotes (
      id TEXT NOT NULL PRIMARY KEY,
      request_id TEXT NOT NULL,
      vendor TEXT NOT NULL,
      total_minor INTEGER NOT NULL,
      unit_price_minor INTEGER NULL,
      lines_json TEXT NULL,
      delivery_days INTEGER NOT NULL,
      terms TEXT NULL,
      valid_until TEXT NULL,
      raw_text TEXT NULL,
      added_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
  },
  { name: 'v001_ix_quotes_request', sql: 'CREATE INDEX IF NOT EXISTS ix_quotes_request ON quotes (request_id)' },
  {
    name: 'v001_create_approval_steps',
    sql: `CREATE TABLE IF NOT EXISTS approval_steps (
      id TEXT NOT NULL PRIMARY KEY,
      request_id TEXT NOT NULL,
      round_no INTEGER NOT NULL,
      step_no INTEGER NOT NULL,
      role TEXT NOT NULL,
      approver_account_id TEXT NOT NULL,
      status TEXT NOT NULL,
      opened_at TEXT NULL,
      decided_at TEXT NULL,
      decided_by TEXT NULL,
      comment TEXT NULL,
      source TEXT NULL,
      last_reminded_at TEXT NULL
    )`,
  },
  { name: 'v001_ix_steps_request', sql: 'CREATE INDEX IF NOT EXISTS ix_steps_request ON approval_steps (request_id)' },
  { name: 'v001_ix_steps_approver_status', sql: 'CREATE INDEX IF NOT EXISTS ix_steps_approver_status ON approval_steps (approver_account_id, status)' },
  {
    name: 'v001_create_purchase_orders',
    sql: `CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT NOT NULL PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      po_no TEXT NOT NULL UNIQUE,
      vendor TEXT NULL,
      total_minor INTEGER NOT NULL,
      terms TEXT NULL,
      issued_at TEXT NOT NULL,
      issued_by TEXT NOT NULL
    )`,
  },
  {
    name: 'v001_create_receipts',
    sql: `CREATE TABLE IF NOT EXISTS receipts (
      id TEXT NOT NULL PRIMARY KEY,
      po_id TEXT NOT NULL,
      line_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      received_at TEXT NOT NULL,
      received_by TEXT NOT NULL
    )`,
  },
  { name: 'v001_ix_receipts_po', sql: 'CREATE INDEX IF NOT EXISTS ix_receipts_po ON receipts (po_id)' },
  {
    name: 'v001_create_audit_events',
    sql: `CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT NOT NULL PRIMARY KEY,
      seq INTEGER NOT NULL UNIQUE,
      request_id TEXT NULL,
      request_no TEXT NULL,
      occurred_at TEXT NOT NULL,
      actor_account_id TEXT NOT NULL,
      source TEXT NOT NULL,
      client_label TEXT NULL,
      event_type TEXT NOT NULL,
      write_call INTEGER NOT NULL DEFAULT 0,
      payload TEXT NULL
    )`,
  },
  { name: 'v001_ix_audit_request', sql: 'CREATE INDEX IF NOT EXISTS ix_audit_request ON audit_events (request_id)' },
  { name: 'v001_ix_audit_actor_time', sql: 'CREATE INDEX IF NOT EXISTS ix_audit_actor_time ON audit_events (actor_account_id, occurred_at)' },
  {
    name: 'v001_create_counters',
    sql: `CREATE TABLE IF NOT EXISTS counters (
      name TEXT NOT NULL PRIMARY KEY,
      value INTEGER NOT NULL
    )`,
  },
  {
    name: 'v001_create_outbox',
    sql: `CREATE TABLE IF NOT EXISTS outbox (
      id TEXT NOT NULL PRIMARY KEY,
      request_id TEXT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      last_error TEXT NULL,
      created_at TEXT NOT NULL
    )`,
  },
  { name: 'v001_ix_outbox_status_next', sql: 'CREATE INDEX IF NOT EXISTS ix_outbox_status_next ON outbox (status, next_attempt_at)' },
  // v002 (MySQL adds the column with ALTER TABLE; here it is already in the CREATE above,
  // because SQLite has no "ADD COLUMN IF NOT EXISTS" and test databases are always fresh).
  { name: 'v002_uq_lines_client_request_id', sql: 'CREATE UNIQUE INDEX IF NOT EXISTS uq_lines_client_request_id ON request_lines (request_id, client_request_id)' },
  { name: 'v002_ix_requests_status_updated', sql: 'CREATE INDEX IF NOT EXISTS ix_requests_status_updated ON requests (status, updated_at)' },
  // v003: cost_centers.is_active (soft removal). Like v002 the column is already
  // in the CREATE above for SQLite; MySQL adds it with ALTER TABLE.
];
