/**
 * Forge SQL (MySQL / TiDB dialect) schema.
 *
 * One ordered list of `{ name, sql }` migrations. Every statement is
 * idempotent (`CREATE TABLE IF NOT EXISTS`), so running the list twice is safe.
 * The Forge migration runner (see src/db/forgeDb.js `runMigrations`) records
 * each `name` once it has run; NEVER rename or edit a published entry, add a
 * new entry at the end instead.
 *
 * Notes for readers new to MySQL:
 *  - Ids are VARCHAR(36) UUIDs generated in JavaScript (no AUTO_INCREMENT).
 *  - Money is BIGINT minor units (cents), never DECIMAL or FLOAT.
 *  - Timestamps are DATETIME(3): UTC, millisecond precision.
 *  - JSON is stored as TEXT and parsed in the repositories.
 *  - Column names avoid MySQL reserved words (for example `lines`, `key`).
 *
 * The SQLite twin of this file is src/db/schema.sqlite.js; keep them in step.
 */
export const MYSQL_SCHEMA = [
  {
    name: 'v001_create_settings',
    sql: `CREATE TABLE IF NOT EXISTS settings (
      setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at DATETIME(3) NOT NULL
    )`,
  },
  {
    name: 'v001_create_cost_centers',
    sql: `CREATE TABLE IF NOT EXISTS cost_centers (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      code VARCHAR(32) NOT NULL,
      name VARCHAR(120) NOT NULL,
      owner_account_id VARCHAR(128) NOT NULL,
      finance_account_id VARCHAR(128) NULL,
      is_demo TINYINT NOT NULL DEFAULT 0,
      UNIQUE KEY uq_cost_centers_code (code)
    )`,
  },
  {
    name: 'v001_create_cost_center_groups',
    sql: `CREATE TABLE IF NOT EXISTS cost_center_groups (
      cost_center_id VARCHAR(36) NOT NULL,
      jira_group_name VARCHAR(255) NOT NULL,
      PRIMARY KEY (cost_center_id, jira_group_name)
    )`,
  },
  {
    name: 'v001_create_budgets',
    sql: `CREATE TABLE IF NOT EXISTS budgets (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      cost_center_id VARCHAR(36) NOT NULL,
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      amount_minor BIGINT NOT NULL,
      is_demo TINYINT NOT NULL DEFAULT 0,
      UNIQUE KEY uq_budgets_cc_period (cost_center_id, period_start)
    )`,
  },
  {
    name: 'v001_create_requests',
    sql: `CREATE TABLE IF NOT EXISTS requests (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_no VARCHAR(16) NOT NULL,
      issue_key VARCHAR(32) NULL,
      title VARCHAR(255) NOT NULL,
      description TEXT NULL,
      justification TEXT NULL,
      requester_account_id VARCHAR(128) NOT NULL,
      cost_center_id VARCHAR(36) NOT NULL,
      need_by DATE NULL,
      status VARCHAR(32) NOT NULL,
      total_minor BIGINT NOT NULL DEFAULT 0,
      received_minor BIGINT NOT NULL DEFAULT 0,
      approved_total_minor BIGINT NULL,
      policy_snapshot TEXT NULL,
      match_result TEXT NULL,
      selected_quote_id VARCHAR(36) NULL,
      source VARCHAR(16) NOT NULL,
      client_label VARCHAR(120) NULL,
      client_request_id VARCHAR(128) NULL,
      version INT NOT NULL DEFAULT 1,
      submitted_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      is_demo TINYINT NOT NULL DEFAULT 0,
      UNIQUE KEY uq_requests_no (request_no),
      UNIQUE KEY uq_requests_issue (issue_key),
      UNIQUE KEY uq_requests_client (client_request_id),
      KEY ix_requests_cc_status (cost_center_id, status),
      KEY ix_requests_requester (requester_account_id)
    )`,
  },
  {
    name: 'v001_create_request_lines',
    sql: `CREATE TABLE IF NOT EXISTS request_lines (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_id VARCHAR(36) NOT NULL,
      line_no INT NOT NULL,
      description VARCHAR(2000) NOT NULL,
      quantity INT NOT NULL,
      unit_price_minor BIGINT NOT NULL,
      vendor VARCHAR(255) NULL,
      category VARCHAR(64) NULL,
      UNIQUE KEY uq_lines_request_line (request_id, line_no)
    )`,
  },
  {
    name: 'v001_create_quotes',
    sql: `CREATE TABLE IF NOT EXISTS quotes (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_id VARCHAR(36) NOT NULL,
      vendor VARCHAR(255) NOT NULL,
      total_minor BIGINT NOT NULL,
      unit_price_minor BIGINT NULL,
      lines_json TEXT NULL,
      delivery_days INT NOT NULL,
      terms VARCHAR(1000) NULL,
      valid_until DATE NULL,
      raw_text TEXT NULL,
      added_by VARCHAR(128) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      KEY ix_quotes_request (request_id)
    )`,
  },
  {
    name: 'v001_create_approval_steps',
    sql: `CREATE TABLE IF NOT EXISTS approval_steps (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_id VARCHAR(36) NOT NULL,
      round_no INT NOT NULL,
      step_no INT NOT NULL,
      role VARCHAR(16) NOT NULL,
      approver_account_id VARCHAR(128) NOT NULL,
      status VARCHAR(16) NOT NULL,
      opened_at DATETIME(3) NULL,
      decided_at DATETIME(3) NULL,
      decided_by VARCHAR(128) NULL,
      comment VARCHAR(1000) NULL,
      source VARCHAR(16) NULL,
      last_reminded_at DATETIME(3) NULL,
      KEY ix_steps_request (request_id),
      KEY ix_steps_approver_status (approver_account_id, status)
    )`,
  },
  {
    name: 'v001_create_purchase_orders',
    sql: `CREATE TABLE IF NOT EXISTS purchase_orders (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_id VARCHAR(36) NOT NULL,
      po_no VARCHAR(16) NOT NULL,
      vendor VARCHAR(255) NULL,
      total_minor BIGINT NOT NULL,
      terms VARCHAR(1000) NULL,
      issued_at DATETIME(3) NOT NULL,
      issued_by VARCHAR(128) NOT NULL,
      UNIQUE KEY uq_po_request (request_id),
      UNIQUE KEY uq_po_no (po_no)
    )`,
  },
  {
    name: 'v001_create_receipts',
    sql: `CREATE TABLE IF NOT EXISTS receipts (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      po_id VARCHAR(36) NOT NULL,
      line_id VARCHAR(36) NOT NULL,
      quantity INT NOT NULL,
      received_at DATETIME(3) NOT NULL,
      received_by VARCHAR(128) NOT NULL,
      KEY ix_receipts_po (po_id)
    )`,
  },
  {
    name: 'v001_create_audit_events',
    sql: `CREATE TABLE IF NOT EXISTS audit_events (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      seq BIGINT NOT NULL,
      request_id VARCHAR(36) NULL,
      request_no VARCHAR(16) NULL,
      occurred_at DATETIME(3) NOT NULL,
      actor_account_id VARCHAR(128) NOT NULL,
      source VARCHAR(16) NOT NULL,
      client_label VARCHAR(120) NULL,
      event_type VARCHAR(48) NOT NULL,
      write_call TINYINT NOT NULL DEFAULT 0,
      payload TEXT NULL,
      UNIQUE KEY uq_audit_seq (seq),
      KEY ix_audit_request (request_id),
      KEY ix_audit_actor_time (actor_account_id, occurred_at)
    )`,
  },
  {
    name: 'v001_create_counters',
    sql: `CREATE TABLE IF NOT EXISTS counters (
      name VARCHAR(32) NOT NULL PRIMARY KEY,
      value BIGINT NOT NULL
    )`,
  },
  {
    name: 'v001_create_outbox',
    sql: `CREATE TABLE IF NOT EXISTS outbox (
      id VARCHAR(36) NOT NULL PRIMARY KEY,
      request_id VARCHAR(36) NULL,
      kind VARCHAR(16) NOT NULL,
      payload TEXT NOT NULL,
      status VARCHAR(16) NOT NULL,
      attempts INT NOT NULL DEFAULT 0,
      next_attempt_at DATETIME(3) NOT NULL,
      last_error VARCHAR(1000) NULL,
      created_at DATETIME(3) NOT NULL,
      KEY ix_outbox_status_next (status, next_attempt_at)
    )`,
  },
  // v002: optional idempotency key per line (FR-27: add-request-line retries).
  // TiDB (Forge SQL) supports IF NOT EXISTS on ADD COLUMN and CREATE INDEX, so
  // both statements are safe to run again.
  {
    name: 'v002_lines_client_request_id',
    sql: 'ALTER TABLE request_lines ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(128) NULL',
  },
  {
    name: 'v002_uq_lines_client_request_id',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS uq_lines_client_request_id ON request_lines (request_id, client_request_id)',
  },
  { name: 'v002_ix_requests_status_updated', sql: 'CREATE INDEX IF NOT EXISTS ix_requests_status_updated ON requests (status, updated_at)' },
  // v003: soft removal of cost centers. A cost center removed on the admin
  // page is DEACTIVATED (is_active = 0) instead of deleted, so a request that
  // was created at the same moment can never point at a missing row. Existing
  // rows get the default 1 (active).
  {
    name: 'v003_cost_centers_is_active',
    sql: 'ALTER TABLE cost_centers ADD COLUMN IF NOT EXISTS is_active TINYINT NOT NULL DEFAULT 1',
  },
];
