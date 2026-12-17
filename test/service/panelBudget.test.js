// Live-test regressions on the issue panel (getRequestStatus), on the
// MySQL-like test database:
//   - the Budget block shows the SAME figures as the dashboard and
//     getBudgetStatus for the cost center and period, in every state, and
//     never deducts a request that is already counted in spent/committed;
//   - the match block keeps quantities and money apart;
//   - trail steps and activity events decided through demo mode carry demoMode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ERIN, MAYA, OMAR, PRIYA, SANA, as, data, demoInstall, freshInstall } from './helpers.js';

/** Panel budget, dashboard row and getBudgetStatus for one request's cost center. */
async function figures(services, requestNo) {
  const view = data(await services.getRequestStatus(as(PRIYA), { requestNo }));
  const code = view.request.costCenter;
  const dash = data(await services.getDashboard(as(PRIYA), {})).costCenters.find((c) => c.code === code);
  const status = data(await services.getBudgetStatus(as(PRIYA), { costCenter: code }));
  return { view, budget: view.budget, dash, status };
}

/** Assert the panel's figures equal the dashboard's and getBudgetStatus's. */
function assertSameFigures({ view, budget, dash, status }, label) {
  for (const k of ['budget', 'spent', 'committed', 'remaining']) {
    assert.equal(budget[k], dash[k], `${label} (${view.request.state}): panel ${k} equals the dashboard`);
    assert.equal(budget[k], status[k], `${label} (${view.request.state}): panel ${k} equals getBudgetStatus`);
  }
  assert.equal(budget.period, status.period);
}

/** The request's effect follows its state: not counted yet, counted, or never counted. */
function assertEffect({ view, budget }, label) {
  const state = view.request.state;
  if (['DRAFT', 'CHANGES_REQUESTED'].includes(state)) {
    assert.equal(budget.effect, 'pending', label);
    assert.equal(budget.after, +(budget.remaining - view.request.total).toFixed(2), `${label}: a draft is deducted once`);
  } else if (['REJECTED', 'CANCELLED'].includes(state)) {
    assert.equal(budget.effect, 'none', label);
    assert.equal(budget.after, undefined, `${label}: no effect for ${state}`);
  } else {
    assert.equal(budget.effect, 'included', label);
    assert.equal(budget.after, budget.remaining, `${label}: ${state} is already counted, not deducted again`);
  }
}

test('panel budget equals the dashboard for every seeded request, whatever its state', async () => {
  const { services } = await demoInstall();
  const list = data(await services.listRequests(as(PRIYA), {})).requests;
  assert.ok(list.length >= 15);
  const states = new Set();
  for (const r of list) {
    const f = await figures(services, r.requestNo);
    states.add(f.view.request.state);
    assertSameFigures(f, r.requestNo);
    assertEffect(f, r.requestNo);
  }
  for (const s of ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ORDERED', 'CLOSED', 'REJECTED']) assert.ok(states.has(s), `covers ${s}`);
});

test('BD-0012: panel stays equal to the dashboard through approval, order and receipt', async () => {
  const { services } = await demoInstall();
  // Pending: the request is already committed (ENG: 4,000 + 2,000), nothing is deducted twice.
  let f = await figures(services, 'BD-0012');
  assertSameFigures(f, 'pending');
  assert.equal(f.budget.spent, 18500);
  assert.equal(f.budget.committed, 6000);
  assert.equal(f.budget.after, 15500);

  data(await services.decideRequest(as(ERIN), { requestNo: 'BD-0012', decision: 'approve', comment: 'ok', confirm: true }));
  f = await figures(services, 'BD-0012');
  assert.equal(f.view.request.state, 'APPROVED');
  assertSameFigures(f, 'approved');
  assertEffect(f, 'approved');

  data(await services.createPurchaseOrder(as(PRIYA), { requestNo: 'BD-0012', confirm: true }));
  data(await services.recordReceipt(as(SANA), { requestNo: 'BD-0012', lineNo: 1, quantity: 1 }));
  f = await figures(services, 'BD-0012');
  assertSameFigures(f, 'received');
  assertEffect(f, 'received');
  // The live-test numbers: spent 20,500 on both, committed back to 4,000, remaining 15,500.
  assert.equal(f.budget.spent, 20500);
  assert.equal(f.budget.committed, 4000);
  assert.equal(f.budget.remaining, 15500);
  assert.equal(f.budget.after, 15500);

  // Match block: quantities are unit counts, values are money.
  const m = f.view.match;
  assert.equal(m.ordered, 1);
  assert.equal(m.received, 1);
  assert.equal(m.orderedValue, 2000);
  assert.equal(m.receivedValue, 2000);
  assert.equal(m.variance, 0);
});

test('BD-0007: a draft is deducted once; after submit and approval it counts in committed exactly once', async () => {
  const { services } = await demoInstall();
  let f = await figures(services, 'BD-0007');
  assertSameFigures(f, 'draft');
  assertEffect(f, 'draft');
  const committedBefore = f.budget.committed;

  data(await services.submitRequest(as(MAYA), { requestNo: 'BD-0007', confirm: true }));
  f = await figures(services, 'BD-0007');
  assertSameFigures(f, 'submitted');
  assertEffect(f, 'submitted');
  assert.equal(f.budget.committed, committedBefore + 900);

  data(await services.decideRequest(as(OMAR), { requestNo: 'BD-0007', decision: 'approve', comment: 'fine', confirm: true }));
  f = await figures(services, 'BD-0007');
  assert.equal(f.view.request.state, 'APPROVED');
  assertSameFigures(f, 'approved');
  assertEffect(f, 'approved');
  assert.equal(f.budget.committed, committedBefore + 900);
});

test('demo mode: trail steps and activity events decided through demo mode say so', async () => {
  const env = freshInstall();
  const { services } = env;
  data(await services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'PROC', workType: 'Task' } }));
  data(await services.seedDemoData(as(PRIYA), {}));
  data(await services.saveSettings(as(PRIYA), { step: 'demoMode', payload: { enabled: true } }));
  // PRIYA requested BD-0012 (single-account seed) and approves it herself: only demo mode allows that.
  data(await services.decideRequest(as(PRIYA), { requestNo: 'BD-0012', decision: 'approve', comment: 'demo', confirm: true }));
  const view = data(await services.getRequestStatus(as(PRIYA), { requestNo: 'BD-0012' }));
  const decided = view.approvals.filter((a) => a.status === 'done' && a.decidedBy === PRIYA && a.decidedAt);
  assert.ok(decided.length > 0);
  assert.ok(decided.some((a) => a.demoMode === true), 'the self-approved step is marked demo mode');
  const decision = view.activity.find((e) => e.eventType === 'DECISION');
  assert.equal(decision.demoMode, true);
  // Ordinary events carry no flag.
  assert.ok(view.activity.some((e) => e.demoMode === undefined));
});
