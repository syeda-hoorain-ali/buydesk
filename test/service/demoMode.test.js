// Demo mode (admin setting): one person may play every role. Default stays
// strict (spec 11.2); with demo mode on, the golden journey runs with ONE
// account and every relaxed decision is audited with demo_mode: true.
// Also covers the seed's approval steps (BD-0012 must be waiting for someone).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ERIN, MAYA, NEED_BY, PRIYA, TODAY, as, auditRows, data, demoInstall, freshInstall } from './helpers.js';
import { addDays } from '../../src/domain/index.ts';

/** Install where the admin (PRIYA) plays every demo role, like the live test. */
async function singleAccountInstall() {
  const env = freshInstall();
  data(await env.services.saveSettings(as(PRIYA), { step: 'project', payload: { projectKey: 'PROC', workType: 'Task' } }));
  env.seeded = data(await env.services.seedDemoData(as(PRIYA), {}));
  return env;
}

/** Approval step rows of one request, straight from the database. */
function stepsOf(db, requestNo) {
  return db.raw.prepare('SELECT s.* FROM approval_steps s JOIN requests r ON r.id = s.request_id WHERE r.request_no = ? ORDER BY s.step_no').all(requestNo);
}

const setDemo = (services, enabled, who = PRIYA) => services.saveSettings(as(who), { step: 'demoMode', payload: { enabled } });

test('seed: submitted requests get round-1 approval steps; pending ones have exactly one open step', async () => {
  const { db, services } = await demoInstall();
  for (const no of ['BD-0001', 'BD-0005', 'BD-0006', 'BD-0012']) {
    const steps = stepsOf(db, no);
    assert.ok(steps.length > 0, `${no} has approval steps`);
    assert.ok(steps.every((s) => s.round_no === 1), `${no} steps are round 1`);
  }
  const pending = stepsOf(db, 'BD-0012');
  assert.equal(pending.filter((s) => s.status === 'open').length, 1);
  assert.equal(pending[0].approver_account_id, ERIN); // owner of the Engineering cost center
  assert.equal(stepsOf(db, 'BD-0007').length, 0); // the draft has none
  const queue = data(await services.listMyApprovals(as(ERIN), {}));
  assert.deepEqual(queue.approvals.map((a) => a.requestNo), ['BD-0012']);
});

test('seed with one account: steps are assigned to the admin, demo mode stays off but is recommended', async () => {
  const { db, services, seeded } = await singleAccountInstall();
  assert.equal(seeded.singleAccount, true);
  assert.equal(seeded.demoMode, false);
  assert.equal(seeded.demoModeRecommended, true);
  assert.match(seeded.message, /turn on demo mode/);
  const pending = stepsOf(db, 'BD-0012');
  assert.ok(pending.length > 0);
  assert.equal(pending.filter((s) => s.status === 'open').length, 1);
  assert.ok(pending.every((s) => s.approver_account_id === PRIYA));
  const view = data(await services.getRequestStatus(as(PRIYA), { requestNo: 'BD-0012' }));
  assert.ok(view.approvals.length > 0, 'the trail is not empty');
  assert.equal(view.demoMode, false);
  // Strict: the admin's own request is not in their approval queue.
  assert.equal(data(await services.listMyApprovals(as(PRIYA), {})).count, 0);
  // With demo mode on, it is.
  data(await setDemo(services, true));
  assert.deepEqual(data(await services.listMyApprovals(as(PRIYA), {})).approvals.map((a) => a.requestNo), ['BD-0012']);
});

test('demo mode is admin only, validated, audited and never set by seeding', async () => {
  const { db, services } = await singleAccountInstall();
  assert.equal(data(await services.getSettings(as(MAYA), {})).demoMode, false);
  assert.equal((await setDemo(services, true, MAYA)).error.code, 'FORBIDDEN');
  assert.equal((await services.saveSettings(as(PRIYA), { step: 'demoMode', payload: { enabled: 'yes' } })).error.code, 'VALIDATION');
  const saved = data(await setDemo(services, true));
  assert.deepEqual(saved.saved, { enabled: true });
  assert.equal(saved.complete, true);
  assert.equal(data(await services.getSettings(as(MAYA), {})).demoMode, true);
  const events = auditRows(db).filter((e) => e.event_type === 'DEMO_MODE_CHANGED');
  assert.equal(events.length, 1);
  assert.equal(JSON.parse(events[0].payload).demo_mode, true);
  data(await setDemo(services, false));
  assert.equal(data(await services.getSettings(as(MAYA), {})).demoMode, false);
});

test('getSettings reports the current budget period', async () => {
  const { services } = await singleAccountInstall();
  const s = data(await services.getSettings(as(MAYA), {}));
  assert.equal(s.period, '2026-Q4');
  assert.equal(s.periodType, 'quarter');
});

test('strict by default: one account cannot submit, approve, order or receive its own request', async () => {
  const { services } = await singleAccountInstall();
  // Submit of the seeded draft is blocked by the escalation rule, with the reasons in details.
  const submit = await services.submitRequest(as(PRIYA), { requestNo: 'BD-0007', confirm: true });
  assert.equal(submit.error.code, 'VALIDATION');
  assert.match(submit.error.message, /requester and nobody higher can take over/);
  assert.ok(submit.error.details.violations.some((v) => v.rule === 'R-ESCALATE'));
  // Decide on BD-0012 (step assigned to the admin, who is also the requester).
  const decide = await services.decideRequest(as(PRIYA), { requestNo: 'BD-0012', decision: 'approve', comment: 'ok', confirm: true });
  assert.equal(decide.error.code, 'FORBIDDEN');
  assert.match(decide.error.message, /own request/);
  // PO on BD-0005 (APPROVED) and receipt on BD-0006 (ORDERED).
  const po = await services.createPurchaseOrder(as(PRIYA), { requestNo: 'BD-0005', confirm: true });
  assert.equal(po.error.code, 'FORBIDDEN');
  const receipt = await services.recordReceipt(as(PRIYA), { requestNo: 'BD-0006', lineNo: 1, quantity: 1 });
  assert.equal(receipt.error.code, 'FORBIDDEN');
});

test('demo mode: the golden journey runs with ONE account and every relaxed decision is audited', async () => {
  const { db, services } = await singleAccountInstall();
  data(await setDemo(services, true));
  const me = as(PRIYA);
  const draft = data(await services.draftRequest(me, {
    title: 'Laptops for the design team', description: '5 laptops', quantity: 5, unitPrice: 1250, needBy: NEED_BY, costCenter: 'DESIGN',
  }));
  for (const [vendor, total] of [['Vendor A', 6250], ['Vendor B', 5900]]) {
    data(await services.addQuote(me, { requestNo: draft.requestNo, vendor, totalAmount: total, deliveryDays: 14, terms: 'Net 30', validUntil: addDays(TODAY, 30) }));
  }
  const submitted = data(await services.submitRequest(me, { requestNo: draft.requestNo, confirm: true }));
  assert.equal(submitted.status, 'PENDING_APPROVAL');
  // Over budget: owner + Finance, both the same person, both kept as separate steps.
  assert.deepEqual(submitted.approvalSteps.map((s) => [s.role, s.approverAccountId]), [['owner', PRIYA], ['finance', PRIYA]]);
  assert.equal(data(await services.listMyApprovals(me, {})).approvals.some((a) => a.requestNo === draft.requestNo), true);
  const view = data(await services.getRequestStatus(me, { requestNo: draft.requestNo }));
  assert.equal(view.viewer.isOpenStepApprover, true);
  assert.equal(view.demoMode, true);

  const first = data(await services.decideRequest(me, { requestNo: draft.requestNo, decision: 'approve', comment: 'Demo approval (owner).', confirm: true }));
  assert.equal(first.status, 'PENDING_APPROVAL');
  const second = data(await services.decideRequest(me, { requestNo: draft.requestNo, decision: 'approve', comment: 'Demo override (finance).', confirm: true }));
  assert.equal(second.status, 'APPROVED');
  const po = data(await services.createPurchaseOrder(me, { requestNo: draft.requestNo, confirm: true }));
  assert.equal(po.status, 'ORDERED');
  const received = data(await services.recordReceipt(me, { requestNo: draft.requestNo, lineNo: 1, quantity: 5 }));
  assert.equal(received.status, 'CLOSED');

  const trail = auditRows(db).filter((e) => e.request_no === draft.requestNo);
  for (const type of ['SUBMITTED', 'DECISION', 'PO_CREATED', 'RECEIPT_RECORDED']) {
    const rows = trail.filter((e) => e.event_type === type);
    assert.ok(rows.length > 0, type);
    assert.ok(rows.every((e) => JSON.parse(e.payload).demo_mode === true), `${type} carries demo_mode`);
  }
  assert.equal(trail.filter((e) => e.event_type === 'DECISION').length, 2);

  // Switching demo mode off restores the strict rules at once.
  data(await setDemo(services, false));
  const decide = await services.decideRequest(me, { requestNo: 'BD-0012', decision: 'approve', comment: 'ok', confirm: true });
  assert.equal(decide.error.code, 'FORBIDDEN');
  const order = await services.createPurchaseOrder(me, { requestNo: 'BD-0005', confirm: true });
  assert.equal(order.error.code, 'FORBIDDEN');
});

test('demo mode does not change anything for installs with separate people', async () => {
  const { services } = await demoInstall();
  data(await setDemo(services, true));
  // BD-0012 is Maya's request and its open step belongs to Erin: demo mode only
  // lets someone decide a step ASSIGNED to them, so Maya is still refused.
  const self = await services.decideRequest(as(MAYA), { requestNo: 'BD-0012', decision: 'approve', comment: 'ok', confirm: true });
  assert.equal(self.error.code, 'FORBIDDEN');
  assert.match(self.error.message, /not assigned to you/);
});
