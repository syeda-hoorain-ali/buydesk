// Seed data (spec section 3): figures must come out exactly as stated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAYA, PRIYA, OMAR, SANA, STRANGER, as, data, demoInstall, freshInstall } from './helpers.js';

test('seed produces the Design, Engineering and Marketing figures of spec section 3', async () => {
  const { services } = await demoInstall();
  const expected = {
    DESIGN: { budget: 20000, spent: 11200, committed: 4300, remaining: 4500 },
    ENG: { budget: 40000, spent: 18500, committed: 6000, remaining: 15500 },
    MKT: { budget: 15000, spent: 12800, committed: 1500, remaining: 700 },
  };
  for (const [code, figures] of Object.entries(expected)) {
    const b = data(await services.getBudgetStatus(as(SANA), { costCenter: code })); // Finance sees every cost center
    assert.deepEqual({ budget: b.budget, spent: b.spent, committed: b.committed, remaining: b.remaining }, figures, code);
    assert.equal(b.currency, 'USD');
    assert.equal(b.period, '2026-Q4');
  }
  const dash = data(await services.getDashboard(as(SANA), {}));
  assert.deepEqual(dash.costCenters.map((c) => [c.code, c.spent, c.committed]), [['DESIGN', 11200, 4300], ['ENG', 18500, 6000], ['MKT', 12800, 1500]]);
  assert.equal(dash.costCenters.find((c) => c.code === 'MKT').nearLimit, true);
});

test('seed rows BD-0001..BD-0008 have the states and totals of the spec table', async () => {
  const { services } = await demoInstall();
  const rows = data(await services.listRequests(as(PRIYA), { filters: { costCenter: 'DESIGN' } })).requests;
  const byNo = Object.fromEntries(rows.map((r) => [r.requestNo, [r.total, r.state]]));
  assert.deepEqual(byNo, {
    'BD-0001': [3600, 'CLOSED'], 'BD-0002': [2400, 'CLOSED'], 'BD-0003': [1700, 'CLOSED'], 'BD-0004': [3500, 'CLOSED'],
    'BD-0005': [1300, 'APPROVED'], 'BD-0006': [3000, 'ORDERED'], 'BD-0007': [900, 'DRAFT'], 'BD-0008': [2200, 'REJECTED'],
  });
  const bd7 = data(await services.getRequestStatus(as(MAYA, 'rovo'), { requestNo: 'BD-0007' }));
  assert.equal(bd7.request.state, 'DRAFT');
  assert.equal(bd7.request.needBy, '2026-12-30');
  assert.ok(bd7.request.issueKey, 'seed creates Jira work items when a project is configured');
});

test('seed is admin only, needs an empty install, and completes setup once the project is set', async () => {
  const env = freshInstall();
  assert.equal((await env.services.seedDemoData(as(MAYA), {})).error.code, 'FORBIDDEN');
  const loaded = data(await env.services.seedDemoData(as(PRIYA), { accounts: { requester: MAYA, designOwner: OMAR } }));
  assert.equal(loaded.setupComplete, false); // project step still missing
  assert.equal(loaded.issuesQueued, 15);
  const status = data(await env.services.getSetupStatus(as(STRANGER), {}));
  assert.deepEqual(status.missing, ['project']);
  assert.equal((await env.services.seedDemoData(as(PRIYA), {})).error.code, 'CONFLICT');
  // Once the project is saved, the repair job creates the queued work items.
  data(await env.services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'BUY', workType: 'Task' } }));
  const repaired = data(await env.services.repairJiraSync());
  assert.equal(repaired.succeeded, 15);
  assert.equal(env.jira.issues.size, 15);
});

test('removeDemoData deletes demo rows but keeps the append-only audit trail', async () => {
  const { services, db } = await demoInstall();
  const auditBefore = db.raw.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n;
  const removed = data(await services.removeDemoData(as(PRIYA), {}));
  assert.equal(removed.requestsRemoved, 15);
  assert.equal(removed.costCentersRemoved, 3);
  for (const table of ['requests', 'request_lines', 'approval_steps', 'purchase_orders', 'receipts', 'budgets', 'cost_centers']) {
    assert.equal(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
  }
  assert.ok(db.raw.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n > auditBefore);
  assert.equal((await services.removeDemoData(as(MAYA), {})).error.code, 'FORBIDDEN');
});

test('seed amounts are right in a currency without minor units (JPY)', async () => {
  const { services } = freshInstall();
  data(await services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'BUY', workType: 'Task' } }));
  data(await services.saveSettings(as(PRIYA), { step: 'currency', payload: { code: 'JPY', periodType: 'quarter' } }));
  data(await services.seedDemoData(as(PRIYA), {}));
  const b = data(await services.getBudgetStatus(as(PRIYA), { costCenter: 'DESIGN' }));
  assert.deepEqual([b.currency, b.budget, b.spent, b.committed], ['JPY', 20000, 11200, 4300]);
  const bd1 = data(await services.getRequestStatus(as(PRIYA), { requestNo: 'BD-0001' }));
  assert.equal(bd1.request.lines[0].unitPrice, 300);
});
