// Repository tests against in-memory SQLite (node:sqlite). Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteDb } from '../../src/db/sqliteDb.ts';
import { createRepos } from '../../src/db/index.ts';
import { SQLITE_SCHEMA } from '../../src/db/schema.sqlite.ts';
import { MYSQL_SCHEMA } from '../../src/db/schema.mysql.ts';
import { createForgeDb } from '../../src/db/forgeDb.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { fromDbTime, isDuplicateKeyError, startOfNextDay, toDbTime } from '../../src/db/port.ts';
import { assertDatetimeParam, changedRowsUpdate, createMysqlLikeDb } from './mysqlLikeDb.js';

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

test('outbox: claim (CAS), retry with backoff, expired lease, done', async () => {
  const { repos } = setup();
  const later = (ms) => new Date(NOW.getTime() + ms);
  await repos.outbox.insert({ id: 'o1', requestId: 'r1', kind: 'label', payload: { state: 'DRAFT' }, createdAt: NOW });
  const [row] = await repos.outbox.listDue(NOW);
  assert.equal(row.attempts, 0);
  // Two workers read the same row: only one claim wins.
  assert.equal(await repos.outbox.claim(row, NOW, later(300_000)), true);
  assert.equal(await repos.outbox.claim(row, NOW, later(300_000)), false);
  assert.equal((await repos.outbox.getById('o1')).status, 'sending');
  assert.equal((await repos.outbox.listDue(NOW)).length, 0); // leased
  await repos.outbox.markAttemptFailed('o1', { attempts: 1, nextAttemptAt: later(60_000), error: 'boom' });
  assert.equal((await repos.outbox.listDue(NOW)).length, 0);
  const retry = (await repos.outbox.listDue(later(60_000)))[0];
  assert.equal(retry.status, 'pending');
  assert.equal(await repos.outbox.claim(retry, later(60_000), later(400_000)), true);
  // The worker died: after the lease the row is due again and can be re-claimed.
  const expired = (await repos.outbox.listDue(later(400_000)))[0];
  assert.equal(expired.status, 'sending');
  assert.equal(await repos.outbox.claim(expired, later(400_000), later(700_000)), true);
  // The dead worker's late outcome (attempts 2) cannot overwrite the new attempt (3).
  await repos.outbox.markDone('o1', 2);
  assert.equal((await repos.outbox.getById('o1')).status, 'sending');
  await repos.outbox.markDone('o1', 3);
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

// ---------------------------------------------------------------------------
// MySQL/TiDB semantics (review fixes): changed-rows affectedRows, strict
// DATETIME literals, upserts, half-open date ranges, audit seq without a
// shared counter row, and the compare-and-swap helpers.
// ---------------------------------------------------------------------------

function mysqlSetup() {
  const db = createMysqlLikeDb();
  return { db, repos: createRepos(db) };
}

test('mysql-like fake: UPDATE counts changed rows only; DATETIME literals are strict', async () => {
  const { db } = mysqlSetup();
  await db.exec('INSERT INTO counters (name, value) VALUES (?, ?)', ['x', 1]);
  assert.equal((await db.exec('UPDATE counters SET value = ? WHERE name = ?', [1, 'x'])).affectedRows, 0); // same value
  assert.equal((await db.exec('UPDATE counters SET value = ? WHERE name = ?', [2, 'x'])).affectedRows, 1);
  assert.equal((await db.exec('UPDATE counters SET value = value + 1 WHERE name = ?', ['x'])).affectedRows, 1);
  assert.deepEqual(changedRowsUpdate('UPDATE t SET a = ?, b = NULL WHERE id = ?', [1, 'k']).params, [1, 'k', 1]);
  assert.throws(() => assertDatetimeParam('2026-12-31 99'), /Incorrect datetime/);
  assert.throws(() => assertDatetimeParam('2026-02-30 00:00:00.000'), /Incorrect datetime/);
  assert.doesNotThrow(() => assertDatetimeParam('2026-12-31 23:59:59.999'));
  assert.doesNotThrow(() => assertDatetimeParam('2026-12-31')); // a DATE, not a DATETIME
  await assert.rejects(() => db.query('SELECT * FROM requests WHERE created_at < ?', ['2026-12-31 99']));
});

test('date ranges are half-open with valid DATETIME bounds (inclusive end day)', async () => {
  const { repos } = mysqlSetup();
  assert.equal(startOfNextDay('2026-12-31'), '2027-01-01 00:00:00.000');
  assert.equal(startOfNextDay('2028-02-28'), '2028-02-29 00:00:00.000');
  await repos.requests.insert(baseRequest({ submittedAt: '2026-12-31T23:59:59.999Z', status: 'APPROVED', createdAt: new Date('2026-12-31T23:59:59.999Z') }));
  await repos.requests.insert(baseRequest({ id: 'r2', requestNo: 'BD-0002', submittedAt: '2027-01-01T00:00:00.000Z', status: 'APPROVED', createdAt: new Date('2027-01-01T00:00:00.000Z') }));
  await repos.requests.insert(baseRequest({ id: 'r3', requestNo: 'BD-0003', submittedAt: '2026-10-01T00:00:00.000Z', status: 'APPROVED', createdAt: new Date('2026-10-01T00:00:00.000Z') }));
  const q4 = await repos.requests.listSubmittedBetween('cc1', '2026-10-01', '2026-12-31');
  assert.deepEqual(q4.map((r) => r.requestNo).sort(), ['BD-0001', 'BD-0003']);
  assert.deepEqual((await repos.requests.listSubmittedBetween(null, '2027-01-01', '2027-03-31')).map((r) => r.requestNo), ['BD-0002']);
  assert.deepEqual((await repos.requests.list({ from: '2026-12-31', to: '2026-12-31' })).map((r) => r.requestNo), ['BD-0001']);
  assert.deepEqual((await repos.requests.list({ costCenterIds: [] })), []);
  assert.equal((await repos.requests.list({ costCenterIds: ['cc1'] })).length, 3);
  assert.equal((await repos.requests.list({ updatedBefore: new Date('2027-01-01T00:00:00.000Z') })).length, 2);
});

test('upserts survive re-saving identical data on MySQL (affectedRows 0 must not INSERT again)', async () => {
  const { repos } = mysqlSetup();
  const b = { id: 'b1', costCenterId: 'cc1', periodStart: '2026-10-01', periodEnd: '2026-12-31', amountMinor: 100 };
  await repos.budgets.upsert(b);
  await repos.budgets.upsert({ ...b, id: 'b2' }); // identical data: UPDATE changes 0 rows
  await repos.budgets.upsert({ ...b, id: 'b3', amountMinor: 200 });
  assert.equal((await repos.budgets.listByCostCenter('cc1')).length, 1);
  assert.equal((await repos.budgets.get('cc1', '2026-10-01')).amountMinor, 200);
  await repos.settings.set('project', { projectKey: 'BUY' }, NOW);
  await repos.settings.set('project', { projectKey: 'BUY' }, NOW); // identical value and time
  assert.deepEqual(await repos.settings.get('project'), { projectKey: 'BUY' });
  // Carry-forward lookup: newest budget on or before a period.
  assert.equal((await repos.budgets.getLatestOnOrBefore('cc1', '2027-01-01')).periodStart, '2026-10-01');
  assert.equal(await repos.budgets.getLatestOnOrBefore('cc1', '2026-07-01'), null);
  await repos.budgets.deleteByCostCenter('cc1');
  assert.equal(await repos.budgets.get('cc1', '2026-10-01'), null);
});

test('audit seq needs no shared counter row and keeps order; pages by seq', async () => {
  const { db, repos } = mysqlSetup();
  for (let i = 0; i < 5; i += 1) {
    await repos.audit.append({ requestId: 'r1', at: NOW, actorAccountId: 'maya', source: 'panel', eventType: `E${i}`, payload: {} });
  }
  assert.equal((await db.query("SELECT * FROM counters WHERE name = 'audit'", [])).length, 0);
  const all = await repos.audit.listPage(0, 1000);
  assert.deepEqual(all.map((e) => e.eventType), ['E0', 'E1', 'E2', 'E3', 'E4']);
  assert.ok(all.every((e, i) => i === 0 || e.seq > all[i - 1].seq));
  assert.ok(all.every((e) => Number.isSafeInteger(e.seq)));
  const page2 = await repos.audit.listPage(all[1].seq, 2);
  assert.deepEqual(page2.map((e) => e.eventType), ['E2', 'E3']);
  // A seq clash (another container picked the same value) is retried, not lost.
  const clash = createRepos({
    query: db.query,
    async exec(sql, params) {
      if (sql.startsWith('INSERT INTO audit_events') && !clash.failed) {
        clash.failed = true;
        throw new Error('Duplicate entry for key uq_audit_seq');
      }
      return db.exec(sql, params);
    },
  });
  await clash.audit.append({ at: NOW, actorAccountId: 'maya', source: 'panel', eventType: 'AFTER_CLASH' });
  assert.equal((await repos.audit.listPage(0, 1000)).at(-1).eventType, 'AFTER_CLASH');
  assert.equal(isDuplicateKeyError(new Error('UNIQUE constraint failed: x')), true);
  assert.equal(isDuplicateKeyError(new Error('timeout')), false);
});

test('compare-and-swap helpers: steps, reminders, issue key; line idempotency key; raw text purge', async () => {
  const { repos } = mysqlSetup();
  await repos.approvalSteps.insert({ id: 's1', requestId: 'r1', roundNo: 1, stepNo: 1, role: 'owner', approverId: 'omar', status: 'open', openedAt: NOW });
  assert.equal(await repos.approvalSteps.updateIfStatus('s1', 'open', { status: 'approved', decidedBy: 'x' }, 'someone-else'), false);
  assert.equal(await repos.approvalSteps.updateIfStatus('s1', 'open', { status: 'approved', decidedBy: 'omar' }, 'omar'), true);
  assert.equal(await repos.approvalSteps.updateIfStatus('s1', 'open', { status: 'rejected' }), false); // already decided
  await repos.approvalSteps.insert({ id: 's2', requestId: 'r1', roundNo: 1, stepNo: 2, role: 'finance', approverId: 'sana', status: 'open', openedAt: NOW });
  assert.equal(await repos.approvalSteps.claimReminder('s2', null, NOW), true);
  assert.equal(await repos.approvalSteps.claimReminder('s2', null, NOW), false); // the overlapping run loses
  const later = new Date(NOW.getTime() + 1000);
  assert.equal(await repos.approvalSteps.claimReminder('s2', NOW.toISOString(), later), true);

  await repos.requests.insert(baseRequest());
  assert.equal(await repos.requests.setIssueKeyIfMissing('r1', 'buy-1', NOW), true);
  assert.equal(await repos.requests.setIssueKeyIfMissing('r1', 'BUY-2', NOW), false);
  const r = await repos.requests.getById('r1');
  assert.equal(r.issueKey, 'BUY-1');
  assert.equal(r.version, 1); // storing the key never bumps the version
  assert.equal(await repos.requests.countByCostCenter('cc1'), 1);

  await repos.lines.insert({ id: 'l1', requestId: 'r1', lineNo: 1, description: 'A', quantity: 1, unitPriceMinor: 1, clientRequestId: 'k-1' });
  assert.equal((await repos.lines.getByClientRequestId('r1', 'k-1')).id, 'l1');
  await assert.rejects(() => repos.lines.insert({ id: 'l2', requestId: 'r1', lineNo: 2, description: 'A', quantity: 1, unitPriceMinor: 1, clientRequestId: 'k-1' }));
  await repos.lines.insert({ id: 'l3', requestId: 'r1', lineNo: 3, description: 'B', quantity: 1, unitPriceMinor: 1 });
  await repos.lines.insert({ id: 'l4', requestId: 'r1', lineNo: 4, description: 'C', quantity: 1, unitPriceMinor: 1 }); // NULL keys never clash

  await repos.quotes.insert({ id: 'q1', requestId: 'r1', vendor: 'A', totalMinor: 1, deliveryDays: 1, addedBy: 'maya', createdAt: NOW, rawText: 'pasted' });
  assert.equal(await repos.quotes.purgeRawText(later), 0); // request is not terminal
  await repos.requests.update('r1', 1, { status: 'CLOSED' }, NOW);
  assert.equal(await repos.quotes.purgeRawText(NOW), 0); // changed at NOW, not before
  assert.equal(await repos.quotes.purgeRawText(later), 1);
  assert.equal((await repos.quotes.getById('q1')).rawText, null);

  await repos.costCenters.insert({ id: 'cc9', code: 'ops', name: 'Ops', ownerAccountId: 'o' });
  await repos.costCenters.setGroups('cc9', ['ops']);
  await repos.costCenters.delete('cc9');
  assert.equal(await repos.costCenters.getByCode('OPS'), null);
  assert.equal((await repos.costCenters.listGroups()).length, 0);
});

test('cost centers: deactivate keeps the row, drops groups, hides it from list(); update reactivates', async () => {
  const { repos } = setup();
  await repos.costCenters.insert({ id: 'cc1', code: 'a', name: 'A', ownerAccountId: 'o' });
  await repos.costCenters.setGroups('cc1', ['g']);
  await repos.costCenters.deactivate('cc1');
  assert.deepEqual(await repos.costCenters.list(), []);
  assert.deepEqual((await repos.costCenters.listAll()).map((c) => [c.code, c.isActive]), [['A', false]]);
  assert.equal((await repos.costCenters.getById('cc1')).code, 'A');
  assert.equal((await repos.costCenters.listGroups()).length, 0);
  await repos.costCenters.update({ id: 'cc1', name: 'A2', ownerAccountId: 'o' });
  assert.deepEqual((await repos.costCenters.list()).map((c) => [c.name, c.isActive]), [['A2', true]]);
});

test('requests.listStale pages oldest change first with an (updated_at, id) keyset', async () => {
  const { repos } = setup();
  const times = ['2026-01-03T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-12-16T09:59:00.000Z'];
  for (const [i, at] of times.entries()) {
    await repos.requests.insert(baseRequest({ id: `r${i}`, requestNo: `BD-000${i}`, status: 'PENDING_APPROVAL', createdAt: at, updatedAt: at }));
  }
  const before = new Date('2026-12-01T00:00:00.000Z');
  const seen = [];
  let after;
  for (;;) {
    const page = await repos.requests.listStale({ status: 'PENDING_APPROVAL', updatedBefore: before, after, limit: 2 });
    seen.push(...page.map((r) => r.id));
    if (page.length < 2) break;
    after = { updatedAt: page.at(-1).updatedAt, id: page.at(-1).id };
  }
  assert.deepEqual(seen, ['r1', 'r2', 'r3', 'r0']); // r4 is too recent
});
