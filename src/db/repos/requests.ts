/**
 * Requests repository: the purchase request header row.
 *
 * Optimistic concurrency: every update says which `version` it read. The
 * UPDATE only matches when the stored version is still the same, and bumps it
 * by one. `update()` returns false when nothing matched, which the service
 * turns into a CONFLICT error ("someone changed this request, re-read it").
 */
import { fromDbDate, fromDbTime, num, parseJson, startOfDay, startOfNextDay, toDbTime } from '../port';
import type { Db, DbJson, DbNumber, DbTime, SqlParam } from '../port';
import type { NewPurchaseRequest, PolicySnapshot, PurchaseRequest, PurchaseRequestChanges, StoredMatchResult } from '../types';
import { buildSet, jsonOrNull, placeholders } from './helpers';

/** Filters of `list`. from/to are 'YYYY-MM-DD', both inclusive. */
export interface RequestFilters {
  status?: string;
  costCenterId?: string;
  costCenterIds?: readonly string[];
  requesterAccountId?: string;
  source?: string;
  from?: string;
  to?: string;
  ids?: readonly string[];
  updatedBefore?: Date | string;
  limit?: number;
}

/** camelCase field -> column, for the fields an update may change. */
const UPDATABLE = {
  issueKey: 'issue_key',
  title: 'title',
  description: 'description',
  justification: 'justification',
  costCenterId: 'cost_center_id',
  needBy: 'need_by',
  status: 'status',
  totalMinor: 'total_minor',
  receivedMinor: 'received_minor',
  approvedTotalMinor: 'approved_total_minor',
  policySnapshot: 'policy_snapshot',
  matchResult: 'match_result',
  selectedQuoteId: 'selected_quote_id',
  submittedAt: 'submitted_at',
};

const CONVERT = {
  policySnapshot: jsonOrNull,
  matchResult: jsonOrNull,
  submittedAt: (v: Date | string | null | undefined) => (v ? toDbTime(v) : null),
};

/** The table row as the database returns it. */
interface RequestRow {
  id: string;
  request_no: string;
  issue_key: string | null;
  title: string;
  description: string | null;
  justification: string | null;
  requester_account_id: string;
  cost_center_id: string;
  need_by: DbTime | null;
  status: PurchaseRequest['status'];
  total_minor: DbNumber;
  received_minor: DbNumber | null;
  approved_total_minor: DbNumber | null;
  policy_snapshot: DbJson | null;
  match_result: DbJson | null;
  selected_quote_id: string | null;
  source: PurchaseRequest['source'];
  client_label: string | null;
  client_request_id: string | null;
  version: DbNumber;
  submitted_at: DbTime | null;
  created_at: DbTime;
  updated_at: DbTime;
  is_demo: DbNumber | null;
}

export function fromRow(r: RequestRow): PurchaseRequest {
  return {
    id: r.id,
    requestNo: r.request_no,
    issueKey: r.issue_key ?? null,
    title: r.title,
    description: r.description ?? '',
    justification: r.justification ?? '',
    requesterAccountId: r.requester_account_id,
    costCenterId: r.cost_center_id,
    needBy: fromDbDate(r.need_by),
    status: r.status,
    totalMinor: num(r.total_minor),
    receivedMinor: num(r.received_minor) ?? 0,
    approvedTotalMinor: num(r.approved_total_minor),
    policySnapshot: parseJson<Partial<PolicySnapshot>>(r.policy_snapshot),
    matchResult: parseJson<StoredMatchResult>(r.match_result),
    selectedQuoteId: r.selected_quote_id ?? null,
    source: r.source,
    clientLabel: r.client_label ?? null,
    clientRequestId: r.client_request_id ?? null,
    version: num(r.version),
    submittedAt: fromDbTime(r.submitted_at),
    createdAt: fromDbTime(r.created_at),
    updatedAt: fromDbTime(r.updated_at),
    isDemo: Number(r.is_demo) === 1,
  };
}

export function createRequestsRepo(db: Db) {
  const one = async (where: string, params: readonly SqlParam[]): Promise<PurchaseRequest | null> => {
    const rows = await db.query<RequestRow>(`SELECT * FROM requests WHERE ${where}`, params);
    return rows[0] ? fromRow(rows[0]) : null;
  };

  return {
    getById: (id: string) => one('id = ?', [id]),
    getByNo: (requestNo: string) => one('request_no = ?', [String(requestNo).trim().toUpperCase()]),
    getByIssueKey: (issueKey: string) => one('issue_key = ?', [String(issueKey).trim().toUpperCase()]),
    getByClientRequestId: (clientRequestId: string) => one('client_request_id = ?', [clientRequestId]),

    /** Insert a new request (version starts at 1). Throws on duplicate unique keys. */
    async insert(r: NewPurchaseRequest): Promise<void> {
      await db.exec(
        `INSERT INTO requests (id, request_no, issue_key, title, description, justification, requester_account_id,
          cost_center_id, need_by, status, total_minor, received_minor, approved_total_minor, policy_snapshot,
          match_result, selected_quote_id, source, client_label, client_request_id, version, submitted_at,
          created_at, updated_at, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.id, r.requestNo, r.issueKey ?? null, r.title, r.description ?? null, r.justification ?? null,
          r.requesterAccountId, r.costCenterId, r.needBy ?? null, r.status, r.totalMinor, r.receivedMinor ?? 0,
          r.approvedTotalMinor ?? null, jsonOrNull(r.policySnapshot), jsonOrNull(r.matchResult),
          r.selectedQuoteId ?? null, r.source, r.clientLabel ?? null, r.clientRequestId ?? null, 1,
          r.submittedAt ? toDbTime(r.submittedAt) : null, toDbTime(r.createdAt), toDbTime(r.createdAt), r.isDemo ? 1 : 0,
        ],
      );
    },

    /**
     * Update fields if the stored version still equals `expectedVersion`.
     * @returns true when the row was updated
     */
    async update(id: string, expectedVersion: number, fields: PurchaseRequestChanges, now: Date = new Date()): Promise<boolean> {
      const set = buildSet(UPDATABLE, fields, CONVERT);
      const assignments = [set.sql, 'version = version + 1', 'updated_at = ?'].filter(Boolean).join(', ');
      const result = await db.exec(
        `UPDATE requests SET ${assignments} WHERE id = ? AND version = ?`,
        [...set.params, toDbTime(now), id, expectedVersion],
      );
      return result.affectedRows === 1;
    },

    /**
     * Requests of one cost center (or all when costCenterId is null) whose
     * submit date falls in [fromDate, toDate], both days inclusive. Used by the
     * budget maths: a request counts against the period of its submit date
     * (spec 5). The SQL range is half-open, `>= fromDate 00:00` and
     * `< (toDate + 1 day) 00:00`, so every bound is a valid DATETIME on MySQL.
     */
    async listSubmittedBetween(costCenterId: string | null, fromDate: string, toDate: string) {
      const range = [startOfDay(fromDate), startOfNextDay(toDate)];
      const rows = costCenterId
        ? await db.query<RequestRow>('SELECT * FROM requests WHERE cost_center_id = ? AND submitted_at >= ? AND submitted_at < ?', [costCenterId, ...range])
        : await db.query<RequestRow>('SELECT * FROM requests WHERE submitted_at >= ? AND submitted_at < ?', range);
      return rows.map(fromRow);
    },

    /**
     * Store the Jira work item key, but only if no key is stored yet. No
     * version bump: saving the key must never make a person's edit fail with
     * CONFLICT, and "only when still NULL" already stops two writers from
     * overwriting each other.
     * @returns true when this call stored the key
     */
    async setIssueKeyIfMissing(id: string, issueKey: string, now: Date = new Date()): Promise<boolean> {
      const result = await db.exec(
        'UPDATE requests SET issue_key = ?, updated_at = ? WHERE id = ? AND issue_key IS NULL',
        [String(issueKey).toUpperCase(), toDbTime(now), id],
      );
      return result.affectedRows === 1;
    },

    /** How many requests use a cost center (a used cost center cannot be removed). */
    async countByCostCenter(costCenterId: string): Promise<number> {
      const rows = await db.query<{ n: DbNumber }>('SELECT COUNT(*) AS n FROM requests WHERE cost_center_id = ?', [costCenterId]);
      return num(rows[0]!.n); // COUNT(*) always returns one row
    },

    /**
     * Filtered list for the requests table (FR-32). Every filter is optional.
     * @param f   from/to are 'YYYY-MM-DD', both inclusive
     */
    async list(f: RequestFilters = {}): Promise<PurchaseRequest[]> {
      const where: string[] = [];
      const params: SqlParam[] = [];
      const add = (clause: string, ...values: SqlParam[]) => {
        where.push(clause);
        params.push(...values);
      };
      if (f.status) add('status = ?', f.status);
      if (f.costCenterId) add('cost_center_id = ?', f.costCenterId);
      if (f.requesterAccountId) add('requester_account_id = ?', f.requesterAccountId);
      if (f.source) add('source = ?', f.source);
      if (f.costCenterIds) {
        if (f.costCenterIds.length === 0) return [];
        add(`cost_center_id IN (${placeholders(f.costCenterIds.length)})`, ...f.costCenterIds);
      }
      // Half-open range: valid DATETIME literals on MySQL as well as SQLite.
      if (f.from) add('created_at >= ?', startOfDay(f.from));
      if (f.to) add('created_at < ?', startOfNextDay(f.to));
      if (f.updatedBefore) add('updated_at < ?', toDbTime(f.updatedBefore));
      if (f.ids) {
        if (f.ids.length === 0) return [];
        add(`id IN (${placeholders(f.ids.length)})`, ...f.ids);
      }
      const limit = Math.min(Math.max(Number(f.limit) || 200, 1), 1000);
      const sql = `SELECT * FROM requests${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, request_no DESC LIMIT ${limit}`;
      const rows = await db.query<RequestRow>(sql, params);
      return rows.map(fromRow);
    },

    /**
     * One page of requests in `status` not touched since `updatedBefore`,
     * OLDEST change first (repair job). Keyset paging on (updated_at, id):
     * pass the last row of the previous page as `after`, so every request is
     * reached however many healthy ones come before it. Uses the index
     * ix_requests_status_updated (status, updated_at).
     * @param f
     */
    async listStale(f: { status: string; updatedBefore: Date | string; after?: { updatedAt: string; id: string }; limit?: number }) {
      const limit = Math.min(Math.max(Number(f.limit) || 200, 1), 1000);
      const params: SqlParam[] = [f.status, toDbTime(f.updatedBefore)];
      let keyset = '';
      if (f.after) {
        const at = toDbTime(f.after.updatedAt);
        keyset = ' AND (updated_at > ? OR (updated_at = ? AND id > ?))';
        params.push(at, at, f.after.id);
      }
      const rows = await db.query<RequestRow>(
        `SELECT * FROM requests WHERE status = ? AND updated_at < ?${keyset} ORDER BY updated_at, id LIMIT ${limit}`,
        params,
      );
      return rows.map(fromRow);
    },

    /** Number of requests per status (dashboard). */
    async countByStatus() {
      const rows = await db.query<{ status: PurchaseRequest['status']; n: DbNumber; total: DbNumber | null }>('SELECT status, COUNT(*) AS n, SUM(total_minor) AS total FROM requests GROUP BY status', []);
      return rows.map((r) => ({ status: r.status, count: num(r.n), totalMinor: num(r.total) ?? 0 }));
    },

    /** Count of all requests (the demo seed only loads into an empty install). */
    async count(): Promise<number> {
      const rows = await db.query<{ n: DbNumber }>('SELECT COUNT(*) AS n FROM requests', []);
      return num(rows[0]!.n); // COUNT(*) always returns one row
    },

    /** Same requester, same total, created since `since` (rule R7, duplicate warning). */
    async listSimilar(requesterAccountId: string, totalMinor: number, since: Date | string, excludeId?: string | null) {
      const rows = await db.query<RequestRow>(
        'SELECT * FROM requests WHERE requester_account_id = ? AND total_minor = ? AND created_at >= ? AND id <> ?',
        [requesterAccountId, totalMinor, toDbTime(since), excludeId ?? ''],
      );
      return rows.map(fromRow);
    },

    async listDemoIds() {
      const rows = await db.query<{ id: string }>('SELECT id FROM requests WHERE is_demo = 1', []);
      return rows.map((r) => r.id);
    },

    async deleteByIds(ids: readonly string[]): Promise<number> {
      if (ids.length === 0) return 0;
      const result = await db.exec(`DELETE FROM requests WHERE id IN (${placeholders(ids.length)})`, ids);
      return result.affectedRows;
    },
  };
}
