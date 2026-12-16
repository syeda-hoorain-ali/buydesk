// Repository tests against in-memory SQLite (node:sqlite). Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteDb } from '../../src/db/sqliteDb.js';
import { createRepos } from '../../src/db/index.js';
import { SQLITE_SCHEMA } from '../../src/db/schema.sqlite.js';
import { MYSQL_SCHEMA } from '../../src/db/schema.mysql.js';
import { createForgeDb } from '../../src/db/forgeDb.js';
import { runMigrations } from '../../src/db/migrate.js';
import { fromDbTime, toDbTime } from '../../src/db/port.js';

const NOW = new Date('2026-12-16T10:00:00.000Z');

function setup() {
  const db = createSqliteDb();
  return { db, repos: createRepos(db) };
}

function baseRequest(overrides = {}) {
  return {
    id: 'r1', requestNo: 'BD-0001', title: 'Laptops', requesterAccountId: 'maya', costCenterId: 'cc1',
    needBy: '2026-12-30', status: 'DRAFT', totalMinor: 625000, source: 'panel', createdAt: NOW, ...overrides,
  };
}

test('schemas are idempotent and list the same tables', () => {
  const db = createSqliteDb();
  for (const m of SQLITE_SCHEMA) db.raw.exec(m.sql); // second run must not throw
  const tables = (list) => list.map((m) => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(m.sql)?.[1]).filter(Boolean).sort();
  assert.deepEqual(tables(SQLITE_SCHEMA), tables(MYSQL_SCHEMA));
  assert.ok(tables(MYSQL_SCHEMA).includes('counters') && tables(MYSQL_SCHEMA).includes('outbox'));
  for (const m of MYSQL_SCHEMA) assert.match(m.sql, /IF NOT EXISTS/);
});

test('timestamps round-trip through the stored text format', () => {
  assert.equal(toDbTime(NOW), '2026-12-16 10:00:00.000');
  assert.equal(fromDbTime('2026-12-16 10:00:00.000'), NOW.toISOString());
  assert.equal(fromDbTime('2026-12-16T10:00:00'), NOW.toISOString());
  assert.equal(fromDbTime(null), null);
});

test('counters hand out sequential numbers and never go backwards', async () => {
  const { repos } = setup();
  assert.equal(await repos.counters.next('request'), 1);
  assert.equal(await repos.counters.next('request'), 2);
  await repos.counters.raiseTo('request', 8);
  assert.equal(await repos.counters.next('request'), 9);
  await repos.counters.raiseTo('request', 3);
  assert.equal(await repos.counters.peek('request'), 9);
  const parallel = await Promise.all([1, 2, 3, 4, 5].map(() => repos.counters.next('po')));
  assert.deepEqual([...parallel].sort(), [1, 2, 3, 4, 5]);
});

test('settings store JSON values and upsert', async () => {
  const { repos } = setup();
  assert.equal(await repos.settings.get('project'), null);
  await repos.settings.set('project', { projectKey: 'BUY' }, NOW);
  await repos.settings.set('project', { projectKey: 'PUR' }, NOW);
  assert.deepEqual(await repos.settings.getAll(), { project: { projectKey: 'PUR' } });
});

test('requests: optimistic version check rejects a stale writer', async () => {
  const { repos } = setup();
  await repos.requests.insert(baseRequest({ clientRequestId: 'c-1', policySnapshot: { steps: ['owner'] } }));
  const r = await repos.requests.getByNo('bd-0001');
  assert.equal(r.version, 1);
  assert.deepEqual(r.policySnapshot, { steps: ['owner'] });
  assert.equal(await repos.requests.update('r1', 1, { status: 'PENDING_APPROVAL', submittedAt: NOW }, NOW), true);
  assert.equal(await repos.requests.update('r1', 1, { title: 'stale' }, NOW), false);
  const after = await repos.requests.getById('r1');
  assert.equal(after.version, 2);
  assert.equal(after.title, 'Laptops');
  assert.equal(after.submittedAt, NOW.toISOString());
  assert.equal((await repos.requests.getByClientRequestId('c-1')).id, 'r1');
  await assert.rejects(() => repos.requests.insert(baseRequest({ id: 'r2', requestNo: 'BD-0002', clientRequestId: 'c-1' })));
  await assert.rejects(() => repos.requests.update('r1', 2, { bogus: 1 }), /Unknown field/);
});

test('requests: submitted-between and list filters', async () => {
  const { repos } = setup();
  await repos.requests.insert(baseRequest({ submittedAt: '2026-12-31T23:59:00.000Z', status: 'APPROVED' }));
  await repos.requests.insert(baseRequest({ id: 'r2', requestNo: 'BD-0002', submittedAt: '2027-01-01T00:00:00.000Z', status: 'APPROVED' }));
  const q4 = await repos.requests.listSubmittedBetween('cc1', '2026-10-01', '2026-12-31');
  assert.deepEqual(q4.map((r) => r.requestNo), ['BD-0001']);
  assert.equal((await repos.requests.list({ status: 'APPROVED' })).length, 2);
  assert.equal((await repos.requests.list({ ids: [] })).length, 0);
  assert.deepEqual(await repos.requests.countByStatus(), [{ status: 'APPROVED', count: 2, totalMinor: 1250000 }]);
});

test('audit repo is append-only and ordered by seq', async () => {
  const { repos } = setup();
  assert.equal(repos.audit.update, undefined);
  assert.equal(repos.audit.delete, undefined);
  assert.ok(Object.isFrozen(repos.audit));
  for (const type of ['A', 'B', 'C']) {
    await repos.audit.append({ requestId: 'r1', at: NOW, actorAccountId: 'maya', source: 'panel', eventType: type, writeCall: type !== 'C', payload: { type } });
  }
  const events = await repos.audit.listByRequest('r1');
  assert.deepEqual(events.map((e) => e.eventType), ['A', 'B', 'C']);
  assert.deepEqual(events[0].payload, { type: 'A' });
  assert.deepEqual((await repos.audit.listByRequest('r1', 2)).map((e) => e.eventType), ['B', 'C']);
  assert.equal(await repos.audit.countWritesSince('maya', new Date(NOW.getTime() - 60_000)), 2);
});

test('outbox: due items, retry and done', async () => {
  const { repos } = setup();
  await repos.outbox.insert({ id: 'o1', requestId: 'r1', kind: 'label', payload: { state: 'DRAFT' }, createdAt: NOW });
  assert.equal((await repos.outbox.listDue(NOW)).length, 1);
  await repos.outbox.markAttemptFailed('o1', { attempts: 1, nextAttemptAt: new Date(NOW.getTime() + 60_000), error: 'boom' });
  assert.equal((await repos.outbox.listDue(NOW)).length, 0);
  await repos.outbox.markDone('o1', 2);
  assert.equal((await repos.outbox.getById('o1')).status, 'done');
});

test('steps, lines, quotes, PO and receipts round-trip', async () => {
  const { repos } = setup();
  await repos.lines.insert({ id: 'l1', requestId: 'r1', lineNo: 1, description: 'Laptop', quantity: 5, unitPriceMinor: 125000 });
  await repos.lines.update('l1', { quantity: 6 });
  assert.equal((await repos.lines.listByRequest('r1'))[0].quantity, 6);
  await repos.quotes.insert({ id: 'q1', requestId: 'r1', vendor: 'A', totalMinor: 625000, deliveryDays: 14, addedBy: 'maya', createdAt: NOW, lines: [{ lineNo: 1 }] });
  assert.deepEqual((await repos.quotes.getById('q1')).lines, [{ lineNo: 1 }]);
  await repos.approvalSteps.insert({ id: 's1', requestId: 'r1', roundNo: 1, stepNo: 1, role: 'owner', approverId: 'omar', status: 'open', openedAt: NOW });
  assert.equal((await repos.approvalSteps.listOpenForApprover('omar')).length, 1);
  await repos.approvalSteps.update('s1', { status: 'approved', decidedAt: NOW, decidedBy: 'omar', comment: 'ok' });
  assert.deepEqual(await repos.approvalSteps.listRequestIdsForApprover('omar'), ['r1']);
  await repos.purchaseOrders.insert({ id: 'p1', requestId: 'r1', poNo: 'PO-0001', totalMinor: 625000, issuedAt: NOW, issuedBy: 'priya' });
  await repos.receipts.insert({ id: 'x1', poId: 'p1', lineId: 'l1', quantity: 3, receivedAt: NOW, receivedBy: 'sana' });
  assert.equal((await repos.receipts.listByPo('p1'))[0].quantity, 3);
});

test('forge adapter maps rows and affectedRows; migrations enqueue every statement', async () => {
  const calls = [];
  const client = {
    prepare(sql) {
      return {
        bindParams(...p) { calls.push({ sql, p }); return this; },
        async execute() { return sql.startsWith('SELECT') ? { rows: [{ a: 1 }] } : { rows: { affectedRows: 2 } }; },
      };
    },
  };
  const db = createForgeDb(client);
  assert.deepEqual(await db.query('SELECT 1', [undefined, true]), [{ a: 1 }]);
  assert.deepEqual(calls[0].p, [null, 1]);
  assert.deepEqual(await db.exec('UPDATE x', []), { affectedRows: 2 });
  const enqueued = [];
  const runner = { enqueue(n) { enqueued.push(n); return this; }, async run() { return enqueued; } };
  assert.equal((await runMigrations(runner)).length, MYSQL_SCHEMA.length);
});
